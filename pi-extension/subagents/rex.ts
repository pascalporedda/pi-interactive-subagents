import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { lock } from 'proper-lockfile';
import { loadPaneLimits, nextOverflowWindowName } from './placement.ts';
import type { TerminalBackend } from './terminal.ts';

const execute = promisify(execFile);

async function rex(...args: string[]): Promise<string> {
	try {
		const { stdout } = await execute('rex', ['--autostart=false', '--timeout=3s', ...args], {
			encoding: 'utf8',
			timeout: 5000,
			maxBuffer: 8 * 1024 * 1024,
		});
		return stdout;
	} catch (error) {
		const failure = error as NodeJS.ErrnoException & { stderr?: string };
		if (failure.code === 'ENOENT')
			throw new Error('Rex CLI missing. Start Pi in Rex with rex on PATH.');
		// execFile errors include argv, which may contain a private steering message.
		throw new Error(
			`Rex ${args[0]} failed: ${failure.stderr?.trim() || failure.code || 'timeout'}`,
		);
	}
}

function id(value: unknown, type: 'session' | 'window' | 'block'): string {
	if (typeof value !== 'string' || !new RegExp(`^${type}:[a-zA-Z0-9-]+$`).test(value)) {
		throw new Error(`Expected a full Rex ${type} ID`);
	}
	return value;
}

function list(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value) || !value.every((item) => item && typeof item === 'object')) {
		throw new Error('Invalid Rex listing');
	}
	return value;
}

interface RexTab {
	id: string;
	label: string;
	panes: string[];
}

export function parseWindows(raw: string, root: string): { session: string; tabs: RexTab[] } {
	const data = JSON.parse(raw);
	const session = id(data.session_id, 'session');
	const tabs = list(data.windows).map((window) => {
		const { label } = window;
		if (label != null && typeof label !== 'string') throw new Error('Invalid Rex window label');
		return {
			id: id(window.window_id, 'window'),
			label: label ?? '',
			panes: list(window.layers).flatMap((layer) =>
				list(layer.blocks).map((block) => id(block.block_id, 'block')),
			),
		};
	});
	if (!tabs.some((tab) => tab.panes.includes(root)))
		throw new Error('Rex root pane is no longer available');
	return { session, tabs };
}

/** Pane IDs this root's agents own, per tab, in tab creation order. */
async function readPool(path: string): Promise<Record<string, string[]>> {
	try {
		return JSON.parse(await readFile(path, 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
		throw error;
	}
}

export function createRexBackend(artifactDir: string, run = rex): TerminalBackend {
	if (!process.env.REX_BLOCK) throw new Error('Missing REX_BLOCK. Start Pi inside a Rex terminal.');
	const rootPane = id(process.env.PI_SUBAGENT_ROOT_PANE || process.env.REX_BLOCK, 'block');
	const poolDir = process.env.PI_SUBAGENT_POOL_DIR || artifactDir;
	const poolPath = join(poolDir, `rex-${rootPane}.json`);
	let session: string | undefined;
	const closeSurface = async (pane: string) => {
		await run('block', 'close', pane);
	};
	return {
		kind: 'rex',
		rootPane,
		poolDir,
		// All descendants allocate under the same lock. Only live IDs in their original
		// window count. A moved or user-added pane makes the tab ineligible for splits.
		async launchSubagentSurface(scriptPath, { cwd }) {
			await mkdir(poolDir, { recursive: true });
			const release = await lock(poolPath, {
				realpath: false,
				retries: { retries: 80, minTimeout: 40, maxTimeout: 250, randomize: true },
			});
			try {
				const snapshot = parseWindows(
					await run('window', 'ls', '-s', rootPane, '--json'),
					rootPane,
				);
				session = snapshot.session;
				const previous = await readPool(poolPath);
				const pool: Record<string, string[]> = {};
				const available: RexTab[] = [];
				for (const [tabId, previousPanes] of Object.entries(previous)) {
					const tab = snapshot.tabs.find((t) => t.id === tabId);
					if (!tab) continue;
					const owned = tab.panes.filter((pane) => previousPanes.includes(pane));
					if (!owned.length) continue;
					pool[tabId] = owned;
					if (owned.length === tab.panes.length) available.push(tab);
				}
				const limit = loadPaneLimits().maxPanesPerWindow;
				const tab = available.find((t) => t.panes.length < limit);
				const windowName = tab?.label ?? nextOverflowWindowName(snapshot.tabs.map((t) => t.label));
				// Split the first pair side by side, then split each column below.
				const count = tab?.panes.length ?? 0;
				const splitPane = tab?.panes[(count - 1) % 2];
				if (tab && splitPane === undefined)
					throw new Error(`Rex tab ${tab.id} has no split target`);
				const command =
					splitPane === undefined
						? ['window', 'new', windowName]
						: ['split', '-b', splitPane, count === 1 ? '--split=right' : '--split=below'];
				// Rex starts the script with the pane. Keep the final screen until the watcher reads it.
				const response = JSON.parse(
					await run(
						...command,
						'-s',
						session,
						'-c',
						cwd,
						'--focus=false',
						'--json',
						'--interactive',
						'--keep-open',
						'--',
						'bash',
						scriptPath,
					),
				);
				const pane = id(response.block_ids?.[0], 'block');
				const windowId = tab?.id ?? id(response.window_id, 'window');
				try {
					(pool[windowId] ??= []).push(pane);
					await writeFile(poolPath + '.tmp', JSON.stringify(pool), { mode: 0o600 });
					await rename(poolPath + '.tmp', poolPath);
				} catch (error) {
					await closeSurface(pane).catch(() => {});
					throw error;
				}
				return { pane, windowId, windowName, placement: 'overflow', launched: true };
			} finally {
				await release();
			}
		},
		async sendCommand(pane, text) {
			await run('send', '-b', pane, '--', text);
			await run('send-key', '-b', pane, 'enter');
		},
		async readScreen(pane, lines) {
			const output = await run('capture', '-b', pane, '--unwrap', '--trim');
			return output.trimEnd().split('\n').slice(-lines).join('\n');
		},
		async paneState(pane) {
			try {
				const process = JSON.parse(await run('block', 'call', '-b', pane, 'process', '{}'));
				if (process.last_exit === null) return 'present';
				if (Number.isInteger(process.last_exit?.exit_code)) return 'dead';
				return 'unknown';
			} catch {
				// A failed process query can mean either a closed pane or a transient CLI failure.
			}
			try {
				const data = JSON.parse(await run('block', 'ls', '-s', session ?? rootPane, '--json'));
				return list(data.blocks).some((block) => block.block_id === pane) ? 'unknown' : 'absent';
			} catch {
				return 'unknown';
			}
		},
		closeSurface,
	};
}
