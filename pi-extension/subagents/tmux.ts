/**
 * tmux surface layer — the only terminal multiplexer this extension supports.
 *
 * Everything the extension does to a pane goes through the small API in this
 * file: create/split a pane, type a command into it, read its screen, close
 * it, and poll for exit. Keeping the tmux calls isolated here means index.ts
 * stays testable without a multiplexer running.
 *
 * Panes are identified by tmux pane ids (e.g. `%12`). Placement (beside the
 * root orchestrator vs. background overflow windows) is decided by
 * placement.ts; creation never changes the user's focus.
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  decidePlacement,
  isRootOrchestrator,
  loadPaneLimits,
  nextOverflowWindowName,
} from "./placement.ts";

const execFileAsync = promisify(execFile);

// ── Availability ──

const commandAvailability = new Map<string, boolean>();

function hasCommand(command: string): boolean {
  if (commandAvailability.has(command)) {
    return commandAvailability.get(command)!;
  }

  let available = false;
  try {
    execFileSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" });
    available = true;
  } catch {
    available = false;
  }

  commandAvailability.set(command, available);
  return available;
}

/**
 * True when running inside tmux with the tmux binary on PATH.
 * `TMUX` is set by tmux in every process it spawns (shell or pane).
 */
export function isTmuxAvailable(): boolean {
  return !!process.env.TMUX && hasCommand("tmux");
}

export function isMuxAvailable(): boolean {
  return isTmuxAvailable();
}

export function muxSetupHint(): string {
  return "Start pi inside tmux (`tmux new -A -s pi 'pi'`).";
}

function requireTmux(): void {
  if (!isTmuxAvailable()) {
    throw new Error(`tmux is required for subagents. ${muxSetupHint()}`);
  }
}

// ── Shell helpers ──

export function shellEscape(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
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

export interface SurfaceInfo {
  /** tmux pane id, e.g. `%12`. */
  pane: string;
  windowId: string;
  windowName: string;
  /** "parent" = split beside the root orchestrator; "overflow" = background pool window. */
  placement: "parent" | "overflow";
}

/** Short human description of where a subagent landed. */
export function describeSurface(info: SurfaceInfo): string {
  return info.placement === "parent"
    ? `in pane ${info.pane} beside the orchestrator`
    : `in window ${info.windowName} (pane ${info.pane})`;
}

/** "unknown" = tmux could not be queried (server hiccup); callers must not treat it as gone. */
export type PaneState = "present" | "absent" | "unknown";

/** Explicit existence check. `display-message -t <dead pane>` exits 0 with empty output on tmux 3.8, so list all panes instead. */
export function paneState(pane: string): PaneState {
  try {
    return tmux(["list-panes", "-a", "-F", "#{pane_id}"]).split("\n").includes(pane) ? "present" : "absent";
  } catch {
    return "unknown";
  }
}

export function paneExists(pane: string): boolean {
  return paneState(pane) === "present";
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

function splitInto(target: string, horizontal: boolean, cwd: string): string {
  const args = ["split-window", "-d"];
  if (horizontal) args.push("-h");
  args.push("-t", target, "-c", cwd, "-P", "-F", "#{pane_id}");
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

function newOverflowWindow(sessionId: string, rootPane: string, cwd: string): SurfaceInfo {
  const names = tmux(["list-windows", "-t", sessionId, "-F", "#{window_name}"]).split("\n");
  const name = nextOverflowWindowName(names);
  // -d: never steal focus. -n disables automatic-rename for this window.
  const out = tmux([
    "new-window", "-d", "-t", `${sessionId}:`, "-n", name, "-c", cwd,
    "-P", "-F", "#{pane_id}\t#{window_id}",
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
 */
export function createSubagentSurface(
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): SurfaceInfo {
  requireTmux();
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const limits = loadPaneLimits(env);
  const { rootPane, windowId: rootWindow, sessionId } = resolveRoot(env);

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

  let info: SurfaceInfo | null = null;
  if (decision.kind === "parent") {
    try {
      const pane = splitInto(rootPane, true, cwd);
      info = { pane, windowId: rootWindow, windowName: windowName(rootWindow), placement: "parent" };
    } catch {
      // e.g. "no space for a new pane" — fall back to the overflow pool.
      decision = decidePlacement({ ...limits, isRoot: false, parentWindowSubagentPanes: 0, overflowWindows });
    }
  }
  if (!info && decision.kind === "overflow") {
    try {
      const pane = splitInto(decision.windowId, false, cwd);
      info = { pane, windowId: decision.windowId, windowName: windowName(decision.windowId), placement: "overflow" };
    } catch {
      // Window full or gone — open a fresh overflow window instead.
    }
  }
  if (!info) info = newOverflowWindow(sessionId, rootPane, cwd);

  tagPane(info.pane);
  rebalanceWindow(info.windowId, info.placement === "parent" ? PARENT_WINDOW_LAYOUT : OVERFLOW_WINDOW_LAYOUT);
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

// ── Exit trailer (done file + unique screen marker) ──

/** Random per-launch nonce; starts with a letter so the marker never matches the legacy digits-only format. */
export function generateDoneNonce(): string {
  return "n" + Math.random().toString(36).slice(2, 10);
}

/** Per-launch done file: `<script>.sh` → `<script>.done`. */
export function doneFileForScript(scriptPath: string): string {
  return scriptPath.replace(/\.sh$/, "") + ".done";
}

/** Fresh nonce + done file + shell trailer for one launch of `scriptPath`. */
export function prepareExitTrailer(scriptPath: string): { doneNonce: string; doneFile: string; trailer: string } {
  const doneNonce = generateDoneNonce();
  const doneFile = doneFileForScript(scriptPath);
  return { doneNonce, doneFile, trailer: buildExitTrailer(doneNonce, doneFile) };
}

const MARKER_PREFIX = "__SUBAGENT_" + "DONE_";

/**
 * Shell appended after the agent command: records the exit code in the done
 * file, then prints the human-visible marker `<prefix><nonce>_<code>__`. The
 * marker is assembled at runtime from separately quoted pieces so neither the
 * script nor anything typed into the pane contains the final contiguous
 * marker. The nonce stays in the parent (never exported to the child).
 */
export function buildExitTrailer(nonce: string, doneFile: string): string {
  const head = MARKER_PREFIX.slice(0, 11);
  const tail = MARKER_PREFIX.slice(11);
  return (
    `; __pi_rc=$?; printf '%s\\n' "$__pi_rc" > ${shellEscape(doneFile + ".tmp")} && ` +
    `mv -f ${shellEscape(doneFile + ".tmp")} ${shellEscape(doneFile)}; ` +
    `echo '${head}''${tail}${nonce}_'"$__pi_rc"'__'`
  );
}

/** Marker for one launch; without a nonce, matches any launch's marker. */
export function doneMarkerRegex(nonce = "\\w+?"): RegExp {
  return new RegExp(MARKER_PREFIX + nonce + "_(\\d+)__");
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
 * Send a long command to a pane by writing it to a script file first.
 * This avoids terminal line-wrapping issues that break commands exceeding the
 * pane's column width when sent character-by-character via sendCommand.
 *
 * By default the script is written to a temp directory, but callers can pass a
 * stable path (for example under session artifacts) so the exact invocation is
 * preserved for debugging.
 *
 * Returns the script path.
 */
export function sendLongCommand(
  surface: string,
  command: string,
  options?: { scriptPath?: string; scriptPreamble?: string },
): string {
  const scriptPath =
    options?.scriptPath ??
    join(
      tmpdir(),
      "pi-subagent-scripts",
      `cmd-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.sh`,
    );
  mkdirSync(dirname(scriptPath), { recursive: true });

  const scriptParts = ["#!/bin/bash"];
  if (options?.scriptPreamble) {
    scriptParts.push(options.scriptPreamble.trimEnd());
  }
  scriptParts.push(command);

  writeFileSync(scriptPath, scriptParts.join("\n") + "\n", {
    mode: 0o755,
  });
  sendCommand(surface, ` bash ${shellEscape(scriptPath)}`);
  return scriptPath;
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
 * window the pane was closed from (window id captured before kill-pane).
 */
export function closeSurface(surface: string): void {
  requireTmux();
  let windowId = "";
  try {
    windowId = tmux(["display-message", "-p", "-t", surface, "#{window_id}"]);
  } catch {}
  const layout = windowId ? layoutForWindow(windowId) : PARENT_WINDOW_LAYOUT;
  try {
    tmux(["kill-pane", "-t", surface]);
  } catch (err) {
    if (paneExists(surface)) throw err;
    return; // already gone
  }
  // If it was the last pane, tmux closed the window too; rebalance is best-effort.
  if (windowId) rebalanceWindow(windowId, layout);
}

// ── Exit polling ──

export interface PollResult {
  /** How the subagent exited. "pane-gone" = the pane vanished without any completion signal. */
  reason: "done" | "sentinel" | "error" | "pane-gone" | "tmux-unreachable";
  /** Shell exit code (from done file / marker). 0 for file-based exits; 1 for pane-gone. */
  exitCode: number;
  /** Error message if reason is "error", "pane-gone" or "tmux-unreachable". */
  errorMessage?: string;
}

/**
 * Interpret an `.exit` sidecar payload (written by the error path in
 * subagent-done.ts). Clean completions write no sidecar and are detected via
 * the done file / terminal marker instead.
 *
 * Note: ask_question does NOT write a `.exit` sidecar — it keeps the session
 * open and signals the parent via a separate `.ask` file (see deliverPendingQuestion).
 */
function interpretExitSidecar(data: any): PollResult {
  if (data?.type === "error") {
    const errorMessage =
      typeof data.errorMessage === "string" && data.errorMessage.trim() !== ""
        ? data.errorMessage
        : "Subagent exited with stopReason=error (no errorMessage in sidecar).";
    return { reason: "error", exitCode: 1, errorMessage };
  }
  return { reason: "done", exitCode: 0 };
}

export interface PollDeps {
  readScreen: (surface: string, lines: number) => Promise<string>;
  paneState: (surface: string) => PaneState;
}

function checkExitSidecar(sessionFile?: string): PollResult | null {
  if (!sessionFile) return null;
  try {
    const exitFile = `${sessionFile}.exit`;
    if (existsSync(exitFile)) {
      const data = JSON.parse(readFileSync(exitFile, "utf-8"));
      rmSync(exitFile, { force: true });
      return interpretExitSidecar(data);
    }
  } catch {}
  return null;
}

function checkDoneFile(doneFile?: string): PollResult | null {
  if (!doneFile) return null;
  try {
    if (existsSync(doneFile)) {
      const raw = readFileSync(doneFile, "utf-8").trim();
      // Empty = trailer still writing (or a partial file); try again next tick.
      if (raw === "") return null;
      const code = Number.parseInt(raw, 10);
      rmSync(doneFile, { force: true });
      return { reason: "sentinel", exitCode: Number.isFinite(code) ? code : 1 };
    }
  } catch {}
  return null;
}

/** Consecutive "unknown" pane checks before pollForExit gives up (~30 s at 1 s interval). */
export const TMUX_UNREACHABLE_CHECKS = 30;

export const __pollForExitTest__ = { interpretExitSidecar };

/**
 * Poll until the subagent exits. Checks, in order: `.exit` sidecar → done file
 * → Claude sentinel → pane existence → screen marker fallback. A pane missing
 * on two consecutive checks (with no completion file appearing) yields
 * reason "pane-gone", so a killed pane can never cause an infinite loop.
 * Checks where tmux itself errors count as neither; if tmux stays unreachable
 * for TMUX_UNREACHABLE_CHECKS checks in a row the result is "tmux-unreachable".
 */
export async function pollForExit(
  surface: string,
  signal: AbortSignal,
  options: {
    interval: number;
    sessionFile?: string;
    sentinelFile?: string;
    /** Per-launch done file written by the exit trailer. Removed once consumed. */
    doneFile?: string;
    /** Per-launch nonce for the screen marker fallback. Without it the screen is not scanned. */
    doneNonce?: string;
    onTick?: (elapsed: number) => void;
  },
  deps: PollDeps = { readScreen: readScreenAsync, paneState },
): Promise<PollResult> {
  const start = Date.now();
  const markerRe = options.doneNonce ? doneMarkerRegex(options.doneNonce) : null;
  let missingChecks = 0;
  let unknownChecks = 0;

  for (;;) {
    if (signal.aborted) {
      throw new Error("Aborted while waiting for subagent to finish");
    }

    const fileResult = checkExitSidecar(options.sessionFile) ?? checkDoneFile(options.doneFile);
    if (fileResult) return fileResult;

    // Check Claude sentinel file (written by plugin Stop hook)
    if (options.sentinelFile) {
      try {
        if (existsSync(options.sentinelFile)) {
          return { reason: "sentinel", exitCode: 0 };
        }
      } catch {}
    }

    const state = deps.paneState(surface);
    if (state === "unknown") {
      // tmux hiccup: neither a miss nor a sighting.
      if (++unknownChecks >= TMUX_UNREACHABLE_CHECKS) {
        return {
          reason: "tmux-unreachable",
          exitCode: 1,
          errorMessage: `tmux was unreachable for ${unknownChecks} consecutive checks while watching pane ${surface}; giving up on this subagent.`,
        };
      }
    } else if (state === "present") {
      unknownChecks = 0;
      missingChecks = 0;
      // Slow path: screen marker (covers a done file that could not be written).
      if (markerRe) {
        try {
          const screen = await deps.readScreen(surface, 5);
          const match = screen.match(markerRe);
          if (match) {
            // The caller (watchSubagent) removes any done file left behind.
            return { reason: "sentinel", exitCode: parseInt(match[1], 10) };
          }
        } catch {}
      }
    } else {
      unknownChecks = 0;
      if (++missingChecks >= 2) {
        const late = checkExitSidecar(options.sessionFile) ?? checkDoneFile(options.doneFile);
        if (late) return late;
        return {
          reason: "pane-gone",
          exitCode: 1,
          errorMessage: `Subagent pane ${surface} disappeared before the subagent signalled completion (killed or closed).`,
        };
      }
    }

    const elapsed = Math.floor((Date.now() - start) / 1000);
    options.onTick?.(elapsed);

    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new Error("Aborted"));
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, options.interval);
      function onAbort() {
        clearTimeout(timer);
        reject(new Error("Aborted"));
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}
