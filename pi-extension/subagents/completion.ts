import { existsSync, readFileSync, rmSync } from "node:fs";
import { shellEscape } from "./launch.ts";
import type { PaneState } from "./terminal.ts";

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

// ── Exit polling ──

export interface PollResult {
  /** How the subagent exited. "pane-gone" = the pane vanished without any completion signal. */
  reason: "done" | "sentinel" | "error" | "pane-dead" | "pane-gone" | "tmux-unreachable" | "rex-unreachable";
  /** Shell exit code (from done file / marker). 0 for file-based exits; 1 for pane-gone. */
  exitCode: number;
  /** Error for a failed command, closed pane or unreachable backend. */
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
  kind?: "tmux" | "rex";
  paneState: (surface: string) => PaneState | Promise<PaneState>;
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
export const UNREACHABLE_CHECKS = 30;

/** Screen lines read from a retained dead pane, and how many of them the failure report keeps. */
const DEAD_PANE_SCREEN_LINES = 50;
const DEAD_PANE_REPORT_LINES = 20;

export const __pollForExitTest__ = { interpretExitSidecar };

/**
 * Poll until the subagent exits. Checks, in order: `.exit` sidecar → done file
 * → Claude sentinel → pane existence → screen marker fallback. A pane missing
 * on two consecutive checks (with no completion file appearing) yields
 * reason "pane-gone", so a killed pane can never cause an infinite loop.
 * Checks where the backend errors count as neither. If it stays unreachable
 * for UNREACHABLE_CHECKS checks in a row the result identifies the unavailable backend.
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
  deps: PollDeps,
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

    const state = await deps.paneState(surface);
    if (state === "unknown") {
      // Backend hiccup: neither a miss nor a sighting.
      if (++unknownChecks >= UNREACHABLE_CHECKS) {
        return {
          reason: deps.kind === "rex" ? "rex-unreachable" : "tmux-unreachable",
          exitCode: 1,
          errorMessage: `${deps.kind ?? "tmux"} was unreachable for ${unknownChecks} consecutive checks while watching pane ${surface}; giving up on this subagent.`,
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
    } else if (state === "dead") {
      // The process has exited, so whatever completion file exists now is final.
      const late = checkExitSidecar(options.sessionFile) ?? checkDoneFile(options.doneFile);
      if (late) return late;
      let screen = "";
      try {
        screen = await deps.readScreen(surface, DEAD_PANE_SCREEN_LINES);
      } catch {}
      const match = markerRe ? screen.match(markerRe) : null;
      if (match) return { reason: "sentinel", exitCode: parseInt(match[1], 10) };
      // tmux prints its exit notice on the pane's bottom row, a screenful of blank lines below the output.
      const output = screen
        .split("\n")
        .filter((line) => line.trim() !== "")
        .slice(-DEAD_PANE_REPORT_LINES)
        .join("\n");
      return {
        reason: "pane-dead",
        exitCode: 1,
        errorMessage:
          `Subagent pane ${surface} exited before the subagent signalled completion.` +
          (output ? `\n\nLast pane output:\n${output}` : ""),
      };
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
