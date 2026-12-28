// Exercise the actual Pi CLI without sending requests to an external provider.
import { it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:http";

import subagents from "../../pi-extension/subagents/index.ts";

const available = spawnSync("rex", ["whoami", "--autostart=false", "--json"]).status === 0;
const rex = (...args: string[]) => JSON.parse(execFileSync("rex", [...args, "--json"], { encoding: "utf8" }));

const hasPi = spawnSync("pi", ["--version"]).status === 0;
const hasTmux = spawnSync("tmux", ["-V"]).status === 0;

for (const kind of ["rex", "tmux"] as const) {
  it(
    `launches, answers a question and resumes a Pi session by name in ${kind}`,
    {
      skip: hasPi && (kind === "rex" ? available : hasTmux) ? false : `requires ${kind} and Pi`,
      timeout: 45000,
    },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "pi-lifecycle-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const saved = { ...process.env };
      t.after(() => {
        process.env = saved;
      });
      let checkCleanup: () => void;
      if (kind === "rex") {
        const {
          session_id: session,
          initial_windows: [first],
        } = rex("new", `pi-lifecycle-${process.pid}`);
        t.after(() => {
          execFileSync("rex", ["kill", session]);
        });
        process.env.REX_BLOCK = first.block_ids[0];
        process.env.PI_SUBAGENT_BACKEND = "rex";
        checkCleanup = () => assert.equal(rex("window", "ls", "-s", session).windows.length, 1);
      } else {
        const socket = `pi-lifecycle-${process.pid}`;
        const tmux = (...args: string[]) =>
          execFileSync("tmux", ["-L", socket, "-f", "/dev/null", ...args], { encoding: "utf8" }).trim();
        tmux("new-session", "-d", "-x", "200", "-y", "60", "-c", dir);
        t.after(() => {
          tmux("kill-server");
        });
        process.env.TMUX = tmux("display-message", "-p", "#{socket_path},#{pid},0");
        process.env.TMUX_PANE = tmux("display-message", "-p", "#{pane_id}");
        process.env.PI_SUBAGENT_BACKEND = "auto";
        checkCleanup = () => assert.equal(tmux("list-panes", "-a", "-F", "#{pane_id}"), process.env.TMUX_PANE);
      }
      process.env.PI_CODING_AGENT_DIR = dir;
      delete process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS;
      delete process.env.PI_SUBAGENT_ROOT_PANE;
      delete process.env.PI_SUBAGENT_POOL_DIR;
      let requests = 0;
      const server = createServer((req, res) => {
        req.resume();
        const chunk = { id: "local", object: "chat.completion.chunk", model: "test", created: 1 };
        const ask = ++requests === 1;
        const delta = ask
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "ask_question",
                    arguments: JSON.stringify({ question: "Which color?" }),
                  },
                },
              ],
            }
          : { role: "assistant", content: `LOCAL_RESULT_${requests}` };
        const finish_reason = ask ? "tool_calls" : "stop";
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        res.end(
          `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason }] })}\n\ndata: [DONE]\n\n`,
        );
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(() => {
        server.close();
      });
      const addr = server.address();
      assert.ok(addr && typeof addr !== "string");
      mkdirSync(join(dir, "agents"));
      writeFileSync(
        join(dir, "agents", "rex-test.md"),
        "---\nname: rex-test\nmodel: localtest/test\ntools: read\nauto-exit: true\n---\nReturn a test message.",
      );
      writeFileSync(
        join(dir, "models.json"),
        JSON.stringify({
          providers: {
            localtest: {
              api: "openai-completions",
              apiKey: "test",
              baseUrl: `http://127.0.0.1:${addr.port}/v1`,
              models: [{ id: "test" }],
            },
          },
        }),
      );
      const tools = new Map();
      const messages: string[] = [];
      const questions: string[] = [];
      let shutdown = () => {};
      subagents({
        on(event: string, handler: () => void) {
          if (event === "session_shutdown") shutdown = handler;
          if (event === "session_start") handler();
        },
        registerTool(tool: { name: string }) {
          tools.set(tool.name, tool);
        },
        registerCommand() {},
        registerMessageRenderer() {},
        sendMessage(msg: { customType: string; content: string }) {
          if (msg.customType === "subagent_question") questions.push(msg.content);
          if (msg.customType === "subagent_result") messages.push(msg.content);
        },
      } as any);
      t.after(() => shutdown());
      const ctx = {
        cwd: dir,
        sessionManager: {
          getSessionFile: () => join(dir, "parent.jsonl"),
          getSessionId: () => "parent",
          getSessionDir: () => dir,
        },
      };
      for (const [i, name] of ["subagent", "subagent_message"].entries()) {
        const params = i
          ? { name: "worker", message: "continue" }
          : { name: "worker", agent: "rex-test", task: "start" };
        const result = await tools.get(name).execute("id", params, undefined, undefined, ctx);
        assert.equal(result.details.status, "started", JSON.stringify(result));
        if (i === 0) {
          for (let n = 0; n < 50 && !questions.length; n++) await sleep(200);
          assert.equal(questions.length, 1, JSON.stringify({ messages, requests }));
          assert.match(questions[0], /Which color/);
          const reply = await tools
            .get("subagent_message")
            .execute("reply", { name: "worker", message: "blue" }, undefined, undefined, ctx);
          assert.equal(reply.details.status, "steered");
        }
        for (let n = 0; n < 65 && messages.length <= i; n++) await sleep(200);
        assert.ok(messages[i], `Timed out waiting for ${name} after ${requests} model requests`);
        assert.match(messages[i], new RegExp(`LOCAL_RESULT_${i + 3}`));
        checkCleanup();
      }
    },
  );
}
