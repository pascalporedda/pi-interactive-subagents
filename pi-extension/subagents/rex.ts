import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadPaneLimits } from "./placement.ts";
import { allocateRexPane } from "./rex-pool.ts";
import type { TerminalBackend } from "./terminal.ts";

const execute = promisify(execFile);

async function rex(...args: string[]): Promise<string> {
  try {
    const { stdout } = await execute("rex", ["--autostart=false", "--timeout=3s", ...args], {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT") throw new Error("Rex CLI missing. Start Pi in Rex with rex on PATH.");
    // execFile errors include argv, which may contain a private steering message.
    throw new Error(`Rex ${args[0]} failed: ${failure.stderr?.trim() || failure.code || "timeout"}`);
  }
}

function id(value: unknown, type: "session" | "window" | "block"): string {
  if (typeof value !== "string" || !new RegExp(`^${type}:[a-zA-Z0-9-]+$`).test(value)) {
    throw new Error(`Expected a full Rex ${type} ID`);
  }
  return value;
}

function list(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every((item) => item && typeof item === "object")) {
    throw new Error("Invalid Rex listing");
  }
  return value;
}

export function parseWindows(raw: string, root: string) {
  const data = JSON.parse(raw);
  const session = id(data.session_id, "session");
  const tabs = list(data.windows).map((window) => ({
    id: id(window.window_id, "window"),
    label: String(window.label ?? ""),
    panes: list(window.layers).flatMap((layer) => list(layer.blocks).map((block) => id(block.block_id, "block"))),
  }));
  if (!tabs.some((tab) => tab.panes.includes(root))) throw new Error("Rex root pane is no longer available");
  return { session, tabs };
}

export function createRexBackend(artifactDir: string, run = rex): TerminalBackend {
  if (!process.env.REX_BLOCK) throw new Error("Missing REX_BLOCK. Start Pi inside a Rex terminal.");
  const rootPane = id(process.env.PI_SUBAGENT_ROOT_PANE || process.env.REX_BLOCK, "block");
  const poolDir = process.env.PI_SUBAGENT_POOL_DIR || artifactDir;
  let session: string | undefined;
  const closeSurface = async (pane: string) => {
    await run("block", "close", id(pane, "block"));
  };
  function create({ cwd }: { cwd: string }, scriptPath?: string) {
    const existing = new Set<string>();
    return allocateRexPane({
      dir: poolDir,
      root: rootPane,
      limit: loadPaneLimits().maxPanesPerWindow,
      async inspect() {
        const snapshot = parseWindows(await run("window", "ls", "-s", rootPane, "--json"), rootPane);
        for (const tab of snapshot.tabs) for (const pane of tab.panes) existing.add(pane);
        session = snapshot.session;
        return snapshot;
      },
      async open(sessionId, windowName, tab) {
        // Split the first pair side by side, then split each column below.
        const count = tab?.panes.length ?? 0;
        const command = tab
          ? ["split", "-b", tab.panes[(count - 1) % 2], count === 1 ? "--split=right" : "--split=below"]
          : ["window", "new", windowName];
        // Rex starts the script with the pane. Keep the final screen until the watcher reads it.
        const launch = scriptPath ? ["--interactive", "--keep-open", "--", "bash", scriptPath] : [];
        const response = JSON.parse(
          await run(...command, "-s", sessionId, "-c", cwd, "--focus=false", "--json", ...launch),
        );
        const pane = id(response.block_ids?.[0], "block");
        if (existing.has(pane)) throw new Error("Rex did not return a new pane");
        try {
          const windowId = tab?.id ?? id(response.window_id, "window");
          return { pane, windowId, windowName, placement: "overflow", launched: !!scriptPath };
        } catch (error) {
          await closeSurface(pane).catch(() => {});
          throw error;
        }
      },
      close: closeSurface,
    });
  }
  return {
    kind: "rex",
    rootPane,
    poolDir,
    createSubagentSurface: create,
    launchSubagentSurface: (scriptPath, options) => create(options, scriptPath),
    async sendCommand(pane, text) {
      await run("send", "-b", id(pane, "block"), "--", text);
      await run("send-key", "-b", pane, "enter");
    },
    async readScreen(pane, lines) {
      const output = await run("capture", "-b", id(pane, "block"), "--unwrap", "--trim");
      return output.trimEnd().split("\n").slice(-lines).join("\n");
    },
    async paneState(pane) {
      try {
        const process = JSON.parse(await run("block", "call", "-b", id(pane, "block"), "process", "{}"));
        if (process.last_exit === null) return "present";
        if (Number.isInteger(process.last_exit?.exit_code)) return "dead";
        return "unknown";
      } catch {
        // A failed process query can mean either a closed pane or a transient CLI failure.
      }
      try {
        const data = JSON.parse(await run("block", "ls", "-s", session ?? rootPane, "--json"));
        const blocks = list(data.blocks).map((block) => id(block.block_id, "block"));
        return blocks.includes(pane) ? "unknown" : "absent";
      } catch {
        return "unknown";
      }
    },
    closeSurface,
  };
}
