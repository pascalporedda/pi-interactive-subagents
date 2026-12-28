import { it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createBackend } from "../../pi-extension/subagents/terminal.ts";
import { createRexBackend } from "../../pi-extension/subagents/rex.ts";
import { pollForExit, prepareExitTrailer } from "../../pi-extension/subagents/completion.ts";
import { writeLaunchScript } from "../../pi-extension/subagents/launch.ts";

const available = spawnSync("rex", ["whoami", "--autostart=false", "--json"]).status === 0;
const rex = (...args: string[]) => JSON.parse(execFileSync("rex", [...args, "--json"], { encoding: "utf8" }));

it(
  "groups Rex agents, preserves focus, steers and cleans up",
  {
    skip: available ? false : "requires a running Rex server and rex on PATH",
    timeout: 45000,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi rex 'test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const {
      session_id: session,
      initial_windows: [first],
    } = rex("new", `pi-test-${process.pid}`);
    t.after(() => {
      execFileSync("rex", ["kill", session]);
    });
    const root = first.block_ids[0];
    const saved = { ...process.env };
    t.after(() => {
      process.env = saved;
    });
    delete process.env.TMUX;
    delete process.env.PI_SUBAGENT_ROOT_PANE;
    delete process.env.PI_SUBAGENT_POOL_DIR;
    process.env.REX_BLOCK = root;
    process.env.PI_SUBAGENT_BACKEND = "auto";
    process.env.PI_SUBAGENT_MAX_PANES_PER_WINDOW = "4";
    const backend = createBackend(dir);
    assert.equal(backend.kind, "rex");
    const create = () => backend.createSubagentSurface({ cwd: dir });
    const panes = await Promise.all(Array.from({ length: 5 }, create));
    const groups = Map.groupBy(panes, (p) => p.windowId);
    assert.deepEqual([...groups.values()].map((g) => g.length).sort(), [1, 4]);
    const windows = () => rex("window", "ls", "-s", session);
    assert.equal(windows().active_window_id, first.window_id);
    assert.equal(windows().windows[0].focused_block_id, root);
    const full = [...groups.values()].find((g) => g.length === 4)!;
    execFileSync("rex", ["window", "rename", "-s", session, full[0].windowId, "renamed"]);
    await backend.closeSurface(full[0].pane);
    const signal = AbortSignal.timeout(10000);
    const gone = await pollForExit(full[0].pane, signal, { interval: 25 }, backend);
    assert.equal(gone.reason, "pane-gone");

    process.env.PI_SUBAGENT_ROOT_PANE = root;
    process.env.PI_SUBAGENT_POOL_DIR = dir;
    process.env.REX_BLOCK = full[1].pane;
    const nested = createRexBackend(join(dir, "child"));
    const scriptPath = join(dir, "test launch.sh");
    const trailer = prepareExitTrailer(scriptPath);
    writeLaunchScript(`read -r answer; test "$answer" = 'hello world'${trailer.trailer}`, { scriptPath });
    const child = await nested.launchSubagentSurface(scriptPath, { cwd: dir, shellReadyDelayMs: 60000 });
    assert.equal(child.launched, true);
    assert.equal(child.windowId, full[0].windowId);
    assert.equal(child.windowName, "renamed");
    assert.equal(await nested.paneState(child.pane), "present");
    await sleep(400);
    await nested.sendCommand(child.pane, "hello world");
    const done = await pollForExit(child.pane, AbortSignal.timeout(8000), { interval: 100, ...trailer }, nested);
    assert.equal(done.exitCode, 0);
    assert.match(await nested.readScreen(child.pane, 50), new RegExp(trailer.doneNonce));
    for (const { pane } of [...panes, child]) {
      if (pane !== full[0].pane) await backend.closeSurface(pane);
    }
    assert.equal(windows().windows.length, 1);

    writeLaunchScript("echo direct-rex-failure; exit 7", { scriptPath });
    const failed = await backend.launchSubagentSurface(scriptPath, { cwd: dir, shellReadyDelayMs: 60000 });
    const failure = await pollForExit(failed.pane, AbortSignal.timeout(8000), { interval: 100 }, backend);
    assert.equal(failure.reason, "pane-dead");
    assert.match(failure.errorMessage ?? "", /direct-rex-failure/);
    await backend.closeSurface(failed.pane);
    assert.equal(windows().windows.length, 1);

    // The user's own split is not available to the allocator, even with free slots.
    process.env.REX_BLOCK = root;
    const checkFocus = (stage: string) => assert.equal(windows().active_window_id, first.window_id, stage);
    checkFocus("cleanup");
    const agent = await create();
    checkFocus("agent");
    const user = rex("split", "-s", session, "-b", agent.pane, "--focus=false").block_ids[0];
    checkFocus("user");
    const another = await create();
    checkFocus("another");
    assert.notEqual(agent.windowId, another.windowId);
    delete process.env.PI_SUBAGENT_ROOT_PANE;
    process.env.REX_BLOCK = user;
    const secondRoot = createRexBackend(dir);
    const other = await secondRoot.createSubagentSurface({ cwd: dir });
    assert.notEqual(other.windowId, another.windowId);
    process.env.REX_BLOCK = root;
    checkFocus("other");
    for (const { pane } of [agent, another, other]) {
      await backend.closeSurface(pane);
      checkFocus("close " + pane);
    }
    assert.equal(await backend.paneState(user), "present");
    assert.equal(windows().active_window_id, first.window_id);
  },
);

it(
  "prefers tmux inside Rex and honors an explicit Rex override",
  {
    skip: available && spawnSync("tmux", ["-V"]).status === 0 ? false : "requires Rex and tmux",
  },
  async (t) => {
    const saved = { ...process.env };
    t.after(() => {
      process.env = saved;
    });
    const dir = mkdtempSync(join(tmpdir(), "pi-nested-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const socket = `pi-nested-${process.pid}`;
    const tmux = (...args: string[]) =>
      execFileSync("tmux", ["-L", socket, "-f", "/dev/null", ...args], { encoding: "utf8" }).trim();
    const session = JSON.parse(
      execFileSync("rex", ["new", "--json", "--", "tmux", "-L", socket, "-f", "/dev/null", "new-session"], {
        encoding: "utf8",
      }),
    );
    t.after(() => {
      spawnSync("tmux", ["-L", socket, "kill-server"]);
      spawnSync("rex", ["kill", session.session_id]);
    });
    for (let n = 0; n < 30 && spawnSync("tmux", ["-L", socket, "has-session"]).status !== 0; n++) await sleep(100);
    process.env.TMUX = tmux("display-message", "-p", "#{socket_path},#{pid},0");
    process.env.TMUX_PANE = tmux("display-message", "-p", "#{pane_id}");
    process.env.REX_BLOCK = tmux("show-environment", "-g", "REX_BLOCK").split("=")[1];
    assert.equal(process.env.REX_BLOCK, session.initial_windows[0].block_ids[0]);
    delete process.env.PI_SUBAGENT_ROOT_PANE;
    delete process.env.PI_SUBAGENT_POOL_DIR;
    for (const setting of ["auto", "rex"]) {
      process.env.PI_SUBAGENT_BACKEND = setting;
      const backend = createBackend(dir);
      assert.equal(backend.kind, setting === "auto" ? "tmux" : "rex");
      const { pane } = await backend.createSubagentSurface({ cwd: dir });
      assert.match(pane, setting === "auto" ? /^%/ : /^block:/);
      await backend.closeSurface(pane);
    }
  },
);
