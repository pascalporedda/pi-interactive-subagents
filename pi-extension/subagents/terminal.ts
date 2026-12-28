import * as tmux from "./tmux.ts";
import { loadTerminalConfig } from "./placement.ts";
import { createRexBackend } from "./rex.ts";

export interface SurfaceInfo {
  /** Terminal pane id, e.g. `%12`. */
  pane: string;
  windowId: string;
  windowName: string;
  /** "parent" = split beside the root orchestrator; "overflow" = background pool window. */
  placement: "parent" | "overflow";
  /** Whether the script started at pane creation. */
  launched: boolean;
}

/** Short human description of where a subagent landed. */
export function describeSurface(info: SurfaceInfo, kind: BackendKind): string {
  if (kind === "rex") return `in Rex tab ${info.windowName}`;
  return info.placement === "parent"
    ? `in pane ${info.pane} beside the orchestrator`
    : `in window ${info.windowName} (pane ${info.pane})`;
}

/** "unknown" = the backend could not be queried (server hiccup); callers must not treat it as gone. */
export type PaneState = "present" | "dead" | "absent" | "unknown";

export type BackendKind = "tmux" | "rex";

export interface TerminalBackend {
  kind: BackendKind;
  rootPane: string;
  poolDir?: string;
  createSubagentSurface(options: { cwd: string }): Promise<SurfaceInfo>;
  launchSubagentSurface(scriptPath: string, options: { cwd: string; shellReadyDelayMs: number }): Promise<SurfaceInfo>;
  sendCommand(pane: string, text: string): Promise<void>;
  readScreen(pane: string, lines: number): Promise<string>;
  paneState(pane: string): PaneState | Promise<PaneState>;
  closeSurface(pane: string, windowId?: string): Promise<void>;
}

export function selectBackend(setting: unknown, env: NodeJS.ProcessEnv): BackendKind {
  const choice = env.PI_SUBAGENT_BACKEND ?? setting;
  if (choice === "tmux" || choice === "rex") return choice;
  if (choice !== undefined && choice !== "auto") {
    throw new Error('Invalid subagent backend. Choose "auto", "tmux" or "rex" in config.json.');
  }
  if (env.TMUX) return "tmux";
  if (env.REX_BLOCK) return "rex";
  throw new Error("Start Pi inside Rex or tmux to launch interactive subagents.");
}

export function createBackend(artifactDir: string): TerminalBackend {
  const config = loadTerminalConfig()?.config;
  const setting = config && typeof config === "object" && "backend" in config ? config.backend : undefined;
  const kind = selectBackend(setting, process.env);
  if (kind === "rex") return createRexBackend(artifactDir);
  if (!tmux.isTmuxAvailable()) throw new Error(tmux.muxSetupHint());
  if (process.env.TMUX_PANE && tmux.paneState(process.env.TMUX_PANE) !== "present") {
    throw new Error("Cannot reach the current tmux pane. Restart Pi inside a live tmux pane.");
  }
  const { rootPane } = tmux.resolveRoot(process.env);
  return {
    kind,
    rootPane,
    createSubagentSurface: async (options) => tmux.createSubagentSurface(options),
    launchSubagentSurface: tmux.launchSubagentSurface,
    sendCommand: async (pane, text) => tmux.sendCommand(pane, text),
    readScreen: tmux.readScreenAsync,
    paneState: tmux.paneState,
    closeSurface: async (pane, windowId) => tmux.closeSurface(pane, windowId),
  };
}
