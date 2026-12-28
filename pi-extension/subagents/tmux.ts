/**
 * tmux surface layer.
 *
 * Everything the extension does to a pane goes through the small API in this
 * file: create/split a pane, type a command into it, read its screen, close
 * it. Keeping the tmux calls isolated here means index.ts
 * stays testable without a multiplexer running.
 *
 * Panes are identified by tmux pane ids (e.g. `%12`). Placement (beside the
 * root orchestrator vs. background overflow windows) is decided by
 * placement.ts; creation never changes the user's focus.
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { basename } from "node:path";
import { scriptCommand } from "./launch.ts";
import type { SurfaceInfo, PaneState } from "./terminal.ts";
import {
  decidePlacement,
  isRootOrchestrator,
  loadPaneLimits,
  nextOverflowWindowName,
} from "./placement.ts";

const execFileAsync = promisify(execFile);

// ── Availability ──

let tmuxBinary: string | null | undefined;

/** Absolute path of the tmux binary, or null when it is not on PATH. */
function tmuxPath(): string | null {
  if (tmuxBinary === undefined) {
    try {
      tmuxBinary =
        execFileSync("sh", ["-c", "command -v tmux"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim() || null;
    } catch {
      tmuxBinary = null;
    }
  }
  return tmuxBinary;
}

/**
 * True when running inside tmux with the tmux binary on PATH.
 * `TMUX` is set by tmux in every process it spawns (shell or pane).
 */
export function isTmuxAvailable(): boolean {
  return !!process.env.TMUX && tmuxPath() !== null;
}

export function isMuxAvailable(): boolean {
  return isTmuxAvailable();
}

export function muxSetupHint(): string {
  return "Start pi inside tmux (`tmux new -A -s pi 'pi'`).";
}

/** Returns the tmux binary path. */
function requireTmux(): string {
  const path = process.env.TMUX ? tmuxPath() : null;
  if (!path) {
    throw new Error(`tmux is required for subagents. ${muxSetupHint()}`);
  }
  return path;
}

// ── Pane layout & placement ──

/** Layout for the root orchestrator's own window (equal columns, Ctrl+b Alt+1). */
export const PARENT_WINDOW_LAYOUT = "even-horizontal";
/** Layout for background overflow windows (grid). */
export const OVERFLOW_WINDOW_LAYOUT = "tiled";

/** Pane user option tagging every subagent pane created by this extension. */
const PANE_TAG = "@pi_subagent";
/** Window user option on overflow windows; value = root orchestrator pane id. */
const POOL_TAG = "@pi_subagent_pool";

function tmux(args: string[]): string {
  return execFileSync("tmux", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const rebalanceTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Re-balance the panes of one window so repeated splits don't leave them
 * lopsided (tmux halves the target pane on every split and dumps freed space
 * onto a neighbor on close). Debounced per window so a burst of spawns or
 * exits collapses into a single layout call, and non-fatal: a cosmetic resize
 * must never break spawning or watching.
 */
function rebalanceWindow(windowId: string, layout: string): void {
  const existing = rebalanceTimers.get(windowId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    rebalanceTimers.delete(windowId);
    try {
      // -t <window> does not change focus.
      tmux(["select-layout", "-t", windowId, layout]);
    } catch {
      // Window may be gone; balancing is best-effort.
    }
  }, 120);
  timer.unref?.();
  rebalanceTimers.set(windowId, timer);
}

function layoutForWindow(windowId: string): string {
  try {
    const pool = tmux(["display-message", "-p", "-t", windowId, `#{${POOL_TAG}}`]);
    return pool ? OVERFLOW_WINDOW_LAYOUT : PARENT_WINDOW_LAYOUT;
  } catch {
    return PARENT_WINDOW_LAYOUT;
  }
}

/** Explicit existence check. `display-message -t <dead pane>` exits 0 with empty output on tmux 3.8, so list all panes instead. */
export function paneState(pane: string): PaneState {
  try {
    const row = tmux(["list-panes", "-a", "-F", "#{pane_id} #{pane_dead}"])
      .split("\n")
      .find((line) => line.startsWith(`${pane} `));
    if (!row) return "absent";
    return row.endsWith(" 1") ? "dead" : "present";
  } catch {
    return "unknown";
  }
}

export function paneExists(pane: string): boolean {
  const state = paneState(pane);
  return state === "present" || state === "dead";
}

/** `display-message -p [-t target] <format>`; throws on tmux errors. */
export type TmuxDisplay = (target: string | undefined, format: string) => string;

const tmuxDisplay: TmuxDisplay = (target, format) =>
  tmux(target ? ["display-message", "-p", "-t", target, format] : ["display-message", "-p", format]);

/**
 * Resolve the overflow pool key (root pane) plus the window/session to place
 * into. PI_SUBAGENT_ROOT_PANE stays the pool key even when that pane is dead,
 * so nested agents keep sharing (and reusing) their original root's windows;
 * window/session then come from this process's own pane or the current client.
 */
export function resolveRoot(
  env: NodeJS.ProcessEnv,
  display: TmuxDisplay = tmuxDisplay,
): { rootPane: string; windowId: string; sessionId: string } {
  const lookup = (pane: string | undefined) => {
    try {
      const [id, windowId, sessionId] = display(pane, "#{pane_id}\t#{window_id}\t#{session_id}").split("\t");
      // A dead pane id yields empty output with exit 0.
      if (id && (!pane || id === pane) && windowId && sessionId) return { pane: id, windowId, sessionId };
    } catch {}
    return null;
  };
  const root = env.PI_SUBAGENT_ROOT_PANE;
  const here = (root ? lookup(root) : null) ?? (env.TMUX_PANE ? lookup(env.TMUX_PANE) : null) ?? lookup(undefined);
  if (!here) throw new Error("Could not resolve the current tmux pane");
  return { rootPane: root || here.pane, windowId: here.windowId, sessionId: here.sessionId };
}

function tagPane(pane: string): void {
  try {
    tmux(["set-option", "-p", "-t", pane, PANE_TAG, "1"]);
  } catch {}
}

/**
 * Runs as the new pane's first process: turns on pane retention before
 * anything that can fail, then becomes the real command. Retention is set
 * from inside the pane because a pane that exits right after creation is
 * gone before a second tmux call from outside can reach it.
 */
const RETAIN_THEN_EXEC = '"$1" set-option -p -t "$TMUX_PANE" remain-on-exit on; shift; exec "$@"';

/**
 * Command that runs `scriptPath` as the pane's own process, or null when the
 * session needs the typed launch. Only sessions that start a plain zsh
 * qualify: `-ilc` loads the login and interactive startup files without a
 * prompt to type at.
 */
function directLaunchCommand(tmuxBin: string, sessionId: string, scriptPath: string): string[] | null {
  const option = (name: string) => tmux(["show-options", "-Av", "-t", sessionId, name]);
  const shell = option("default-shell");
  if (basename(shell) !== "zsh" || option("default-command") !== "") return null;
  return [
    "sh", "-c", RETAIN_THEN_EXEC, "pi-subagent", tmuxBin,
    shell, "-ilc", 'exec bash "$1"', "pi-subagent", scriptPath,
  ];
}

function splitInto(target: string, horizontal: boolean, cwd: string, command: string[]): string {
  const args = ["split-window", "-d"];
  if (horizontal) args.push("-h");
  args.push("-t", target, "-c", cwd, "-P", "-F", "#{pane_id}", ...command);
  const pane = tmux(args);
  if (!pane.startsWith("%")) throw new Error(`Unexpected tmux split-window output: ${pane}`);
  return pane;
}

function windowName(windowId: string): string {
  try {
    return tmux(["display-message", "-p", "-t", windowId, "#{window_name}"]);
  } catch {
    return windowId;
  }
}

function newOverflowWindow(
  sessionId: string,
  rootPane: string,
  cwd: string,
  command: string[],
): Omit<SurfaceInfo, "launched"> {
  const names = tmux(["list-windows", "-t", sessionId, "-F", "#{window_name}"]).split("\n");
  const name = nextOverflowWindowName(names);
  // -d: never steal focus. -n disables automatic-rename for this window.
  const out = tmux([
    "new-window", "-d", "-t", `${sessionId}:`, "-n", name, "-c", cwd,
    "-P", "-F", "#{pane_id}\t#{window_id}", ...command,
  ]);
  const [pane, windowId] = out.split("\t");
  if (!pane?.startsWith("%") || !windowId) throw new Error(`Unexpected tmux new-window output: ${out}`);
  try {
    tmux(["set-option", "-w", "-t", windowId, POOL_TAG, rootPane]);
    // pi sets the terminal title; keep our name stable.
    tmux(["set-option", "-w", "-t", windowId, "allow-rename", "off"]);
  } catch {}
  return { pane, windowId, windowName: name, placement: "overflow" };
}

/**
 * Create a pane for a subagent following the placement policy in
 * placement.ts. All state (which panes are subagents, which windows form a
 * root's overflow pool) lives in tmux user options, because the decision is
 * made by different processes (root orchestrator and nested subagents).
 *
 * Within one process this function is fully synchronous (execFileSync), so
 * concurrent spawns are serialized by the JS event loop — no interleaving is
 * possible. Across processes two spawns may race and overshoot a limit by one
 * pane; that is acceptable (layouts still fit, and split failures fall back).
 *
 * With `scriptPath`, a zsh session starts that script as the pane's own
 * process and retains the pane after exit; see `SurfaceInfo.launched`.
 */
export function createSubagentSurface(
  options: { cwd?: string; env?: NodeJS.ProcessEnv; scriptPath?: string } = {},
): SurfaceInfo {
  const tmuxBin = requireTmux();
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const limits = loadPaneLimits(env);
  const { rootPane, windowId: rootWindow, sessionId } = resolveRoot(env);
  const command = options.scriptPath ? directLaunchCommand(tmuxBin, sessionId, options.scriptPath) : null;
  const paneCommand = command ?? [];

  const paneRows = tmux(["list-panes", "-s", "-t", sessionId, "-F", `#{window_id}\t#{${PANE_TAG}}`]).split("\n");
  const subagentPanes = new Map<string, number>();
  for (const row of paneRows) {
    const [win, tag] = row.split("\t");
    if (tag === "1") subagentPanes.set(win, (subagentPanes.get(win) ?? 0) + 1);
  }
  const overflowWindows = tmux(["list-windows", "-t", sessionId, "-F", `#{window_id}\t#{${POOL_TAG}}`])
    .split("\n")
    .map((row) => row.split("\t"))
    .filter(([, pool]) => pool === rootPane)
    .map(([win]) => ({ windowId: win, panes: subagentPanes.get(win) ?? 0 }));

  let decision = decidePlacement({
    ...limits,
    isRoot: isRootOrchestrator(env),
    parentWindowSubagentPanes: subagentPanes.get(rootWindow) ?? 0,
    overflowWindows,
  });

  let placed: Omit<SurfaceInfo, "launched"> | null = null;
  if (decision.kind === "parent") {
    try {
      const pane = splitInto(rootPane, true, cwd, paneCommand);
      placed = { pane, windowId: rootWindow, windowName: windowName(rootWindow), placement: "parent" };
    } catch {
      // e.g. "no space for a new pane" — fall back to the overflow pool.
      decision = decidePlacement({ ...limits, isRoot: false, parentWindowSubagentPanes: 0, overflowWindows });
    }
  }
  if (!placed && decision.kind === "overflow") {
    try {
      const pane = splitInto(decision.windowId, false, cwd, paneCommand);
      placed = { pane, windowId: decision.windowId, windowName: windowName(decision.windowId), placement: "overflow" };
    } catch {
      // Window full or gone — open a fresh overflow window instead.
    }
  }
  if (!placed) placed = newOverflowWindow(sessionId, rootPane, cwd, paneCommand);

  tagPane(placed.pane);
  rebalanceWindow(placed.windowId, placed.placement === "parent" ? PARENT_WINDOW_LAYOUT : OVERFLOW_WINDOW_LAYOUT);
  return { ...placed, launched: command !== null };
}

/**
 * Create a subagent pane running `scriptPath`. Sessions that qualify for the
 * direct launch start it with the pane; the rest get a shell pane and the
 * invocation typed in once the shell had `shellReadyDelayMs` to reach a prompt.
 */
export async function launchSubagentSurface(
  scriptPath: string,
  options: { cwd: string; shellReadyDelayMs: number },
): Promise<SurfaceInfo> {
  const info = createSubagentSurface({ cwd: options.cwd, scriptPath });
  if (info.launched) return info;
  try {
    await new Promise<void>((resolve) => setTimeout(resolve, options.shellReadyDelayMs));
    sendCommand(info.pane, scriptCommand(scriptPath));
  } catch (err) {
    try {
      closeSurface(info.pane, info.windowId);
    } catch {}
    throw err;
  }
  return info;
}

/**
 * Create a new pane for a subagent (placement policy applied).
 * Returns the new pane id (e.g. `%12`).
 */
export function createSurface(name: string): string {
  void name; // tmux panes are not named; the pi process inside shows its own title.
  return createSubagentSurface().pane;
}

/**
 * Create a new split in the given direction from an optional source pane.
 * Low-level primitive (no placement policy). Returns the new pane id.
 */
export function createSurfaceSplit(
  name: string,
  direction: "left" | "right" | "up" | "down",
  fromSurface?: string,
): string {
  void name;
  requireTmux();

  const args = ["split-window", "-d"];
  if (direction === "left" || direction === "right") {
    args.push("-h");
  } else {
    args.push("-v");
  }
  if (direction === "left" || direction === "up") {
    args.push("-b");
  }
  if (fromSurface) {
    args.push("-t", fromSurface);
  }
  args.push("-P", "-F", "#{pane_id}\t#{window_id}");

  const [pane, windowId] = tmux(args).split("\t");
  if (!pane.startsWith("%")) {
    throw new Error(`Unexpected tmux split-window output: ${pane}`);
  }

  rebalanceWindow(windowId, layoutForWindow(windowId));
  return pane;
}

/**
 * Send a command string to a pane and execute it.
 * Typed literally (`-l`) so special characters are not interpreted as keys,
 * then submitted with Enter.
 */
export function sendCommand(surface: string, command: string): void {
  requireTmux();
  execFileSync("tmux", ["send-keys", "-t", surface, "-l", command], { encoding: "utf8" });
  execFileSync("tmux", ["send-keys", "-t", surface, "Enter"], { encoding: "utf8" });
}

/**
 * Read the screen contents of a pane (sync).
 */
export function readScreen(surface: string, lines = 50): string {
  requireTmux();
  return execFileSync(
    "tmux",
    ["capture-pane", "-p", "-J", "-t", surface, "-S", `-${Math.max(1, lines)}`],
    {
      encoding: "utf8",
    },
  );
}

/**
 * Read the screen contents of a pane (async).
 */
export async function readScreenAsync(surface: string, lines = 50): Promise<string> {
  requireTmux();
  const { stdout } = await execFileAsync(
    "tmux",
    ["capture-pane", "-p", "-J", "-t", surface, "-S", `-${Math.max(1, lines)}`],
    { encoding: "utf8" },
  );
  return stdout;
}

/**
 * Close a pane. Tolerates an already-gone pane (no throw). Re-balances the
 * window the pane was in; pass `windowId` so that still happens when the pane
 * is already gone and can no longer be asked for its window.
 */
export function closeSurface(surface: string, windowId?: string): void {
  requireTmux();
  let win = windowId ?? "";
  if (!win) {
    try {
      win = tmux(["display-message", "-p", "-t", surface, "#{window_id}"]);
    } catch {}
  }
  const layout = win ? layoutForWindow(win) : PARENT_WINDOW_LAYOUT;
  try {
    tmux(["kill-pane", "-t", surface]);
  } catch (err) {
    if (paneExists(surface)) throw err;
  }
  // If it was the last pane, tmux closed the window too; rebalance is best-effort.
  if (win) rebalanceWindow(win, layout);
}
