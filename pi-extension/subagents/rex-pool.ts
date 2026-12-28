import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { decidePlacement, nextOverflowWindowName } from "./placement.ts";
import type { SurfaceInfo } from "./terminal.ts";

export interface RexTab {
  id: string;
  label: string;
  panes: string[];
}

interface Snapshot {
  session: string;
  tabs: RexTab[];
}

interface PoolOptions {
  dir: string;
  root: string;
  limit: number;
  inspect(): Promise<Snapshot>;
  open(session: string, label: string, tab?: RexTab): Promise<SurfaceInfo>;
  close(pane: string): Promise<void>;
}

async function readPool(path: string): Promise<Record<string, string[]>> {
  try {
    const data = JSON.parse(await readFile(path, "utf8"));
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      !Object.values(data).every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string"))
    ) {
      throw new Error("Invalid Rex pool state");
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

// All descendants allocate under the same lock. Only live IDs in their original
// window count. A moved or user-added pane makes the tab ineligible for splits.
export async function allocateRexPane(options: PoolOptions): Promise<SurfaceInfo> {
  const { dir, root, limit } = options;
  await mkdir(dir, { recursive: true });
  const path = join(dir, `rex-${root}.json`);
  const release = await lock(path, {
    realpath: false,
    retries: { retries: 80, minTimeout: 40, maxTimeout: 250, randomize: true },
  });
  try {
    const { session, tabs } = await options.inspect();
    const previous = await readPool(path);
    const pool: Record<string, string[]> = {};
    const available: RexTab[] = [];
    for (const id of Object.keys(previous)) {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) continue;
      const owned = tab.panes.filter((pane) => previous[id].includes(pane));
      if (!owned.length) continue;
      pool[id] = owned;
      if (owned.length === tab.panes.length) available.push(tab);
    }
    const placement = decidePlacement({
      isRoot: false,
      maxParentPanes: 0,
      parentWindowSubagentPanes: 0,
      maxPanesPerWindow: limit,
      overflowWindows: available.map((t) => ({ windowId: t.id, panes: t.panes.length })),
    });
    const target = placement.kind === "overflow" ? available.find((t) => t.id === placement.windowId) : undefined;
    const label = target?.label ?? nextOverflowWindowName(tabs.map((t) => t.label));
    const surface = await options.open(session, label, target);
    try {
      (pool[surface.windowId] ??= []).push(surface.pane);
      await writeFile(path + ".tmp", JSON.stringify(pool), { mode: 0o600 });
      await rename(path + ".tmp", path);
      return surface;
    } catch (error) {
      await options.close(surface.pane).catch(() => {});
      throw error;
    }
  } finally {
    await release();
  }
}
