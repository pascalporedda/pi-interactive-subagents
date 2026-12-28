/**
 * Pane placement policy for subagent panes.
 *
 * Root orchestrator (depth 0): the first N live subagents split next to it in
 * its own window; beyond that they go into background "overflow" windows
 * (`subagents-1`, `subagents-2`, …) holding up to M panes each, tiled.
 * Nested subagents (depth >= 1) never split next to their parent — they go
 * straight to the overflow pool of their root orchestrator.
 *
 * This module is pure (no tmux calls) apart from config loading, so the
 * decision can be unit-tested without a multiplexer.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MAX_PARENT_PANES = 3;
export const DEFAULT_MAX_PANES_PER_WINDOW = 4;

export interface PaneLimits {
  /** N: live subagent panes allowed beside the root orchestrator. 0 = always overflow. */
  maxParentPanes: number;
  /** M: panes per overflow window (>= 1). */
  maxPanesPerWindow: number;
}

export interface OverflowWindowInfo {
  windowId: string;
  /** Live subagent panes currently in the window. */
  panes: number;
}

export interface PlacementInput extends PaneLimits {
  isRoot: boolean;
  /** Live subagent panes in the root orchestrator's own window. */
  parentWindowSubagentPanes: number;
  /** Overflow windows belonging to this root, in creation order. */
  overflowWindows: OverflowWindowInfo[];
}

export type PlacementDecision =
  | { kind: "parent" }
  | { kind: "overflow"; windowId: string }
  | { kind: "new-window" };

export function decidePlacement(input: PlacementInput): PlacementDecision {
  if (input.isRoot && input.parentWindowSubagentPanes < input.maxParentPanes) {
    return { kind: "parent" };
  }
  const withRoom = input.overflowWindows.find((w) => w.panes < input.maxPanesPerWindow);
  if (withRoom) return { kind: "overflow", windowId: withRoom.windowId };
  return { kind: "new-window" };
}

/** Lowest `subagents-K` name not already used by a window in the session. */
export function nextOverflowWindowName(existingNames: string[]): string {
  const used = new Set(existingNames);
  for (let k = 1; ; k++) {
    const name = `subagents-${k}`;
    if (!used.has(name)) return name;
  }
}

/** True when this process is the root orchestrator (not itself a subagent). */
export function isRootOrchestrator(env: NodeJS.ProcessEnv = process.env): boolean {
  // PI_SUBAGENT_DEPTH is set on every pi subagent launch and resume (>= 1).
  // PI_SUBAGENT_SURFACE is only set on fresh launches, so depth is the reliable signal.
  return !(currentDepth(env) >= 1);
}

/** Subagent nesting depth of this process (PI_SUBAGENT_DEPTH; 0 when unset or invalid). */
export function currentDepth(env: NodeJS.ProcessEnv = process.env): number {
  const depth = Number.parseInt(env.PI_SUBAGENT_DEPTH ?? "0", 10);
  return Number.isFinite(depth) ? depth : 0;
}

// ── Config ──

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_CONFIG_PATH = join(PACKAGE_ROOT, "config.json");
const CONFIG_EXAMPLE_PATH = join(PACKAGE_ROOT, "config.json.example");

function parseLimit(value: unknown, source: string, key: string, min: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    throw new Error(`Invalid subagent config in ${source}: ${key} must be an integer >= ${min}`);
  }
  return value;
}

/** Parse the optional `panes` section of config.json. */
export function parsePaneConfig(rawConfig: unknown, source = "config.json"): Partial<PaneLimits> {
  if (!rawConfig || typeof rawConfig !== "object") return {};
  const panes = (rawConfig as Record<string, unknown>).panes;
  if (panes === undefined) return {};
  if (!panes || typeof panes !== "object" || Array.isArray(panes)) {
    throw new Error(`Invalid subagent config in ${source}: panes must be an object`);
  }
  const p = panes as Record<string, unknown>;
  for (const key of Object.keys(p)) {
    if (key !== "maxParentPanes" && key !== "maxPanesPerWindow") {
      throw new Error(`Invalid subagent config in ${source}: unsupported key panes.${key}`);
    }
  }
  const out: Partial<PaneLimits> = {};
  if (p.maxParentPanes !== undefined) {
    out.maxParentPanes = parseLimit(p.maxParentPanes, source, "panes.maxParentPanes", 0);
  }
  if (p.maxPanesPerWindow !== undefined) {
    out.maxPanesPerWindow = parseLimit(p.maxPanesPerWindow, source, "panes.maxPanesPerWindow", 1);
  }
  return out;
}

function parseEnvLimit(raw: string | undefined, name: string, min: number): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`${name} must be an integer >= ${min} (got ${JSON.stringify(raw)})`);
  }
  return n;
}

function readConfigFile(configPath: string, examplePath: string): { source: string; raw: string } | null {
  for (const path of [configPath, examplePath]) {
    try {
      return { source: path, raw: readFileSync(path, "utf8") };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

export function loadTerminalConfig(configPath = DEFAULT_CONFIG_PATH, examplePath = CONFIG_EXAMPLE_PATH) {
  const file = readConfigFile(configPath, examplePath);
  if (!file) return undefined;
  try {
    const config: unknown = JSON.parse(file.raw);
    return { config, source: file.source };
  } catch (error) {
    throw new Error(`Invalid JSON in subagent config ${file.source}: ${(error as Error).message}`);
  }
}

/**
 * Resolve N/M. Precedence: env vars (PI_SUBAGENT_MAX_PARENT_PANES,
 * PI_SUBAGENT_MAX_PANES_PER_WINDOW) > config.json `panes` > defaults.
 */
export function loadPaneLimits(
  env: NodeJS.ProcessEnv = process.env,
  configPath = DEFAULT_CONFIG_PATH,
  examplePath = CONFIG_EXAMPLE_PATH,
): PaneLimits {
  const file = loadTerminalConfig(configPath, examplePath);
  const fromFile = file ? parsePaneConfig(file.config, file.source) : {};
  return {
    maxParentPanes:
      parseEnvLimit(env.PI_SUBAGENT_MAX_PARENT_PANES, "PI_SUBAGENT_MAX_PARENT_PANES", 0) ??
      fromFile.maxParentPanes ??
      DEFAULT_MAX_PARENT_PANES,
    maxPanesPerWindow:
      parseEnvLimit(env.PI_SUBAGENT_MAX_PANES_PER_WINDOW, "PI_SUBAGENT_MAX_PANES_PER_WINDOW", 1) ??
      fromFile.maxPanesPerWindow ??
      DEFAULT_MAX_PANES_PER_WINDOW,
  };
}
