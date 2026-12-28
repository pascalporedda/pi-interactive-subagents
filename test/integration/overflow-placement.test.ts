/**
 * Overflow placement against a real, ISOLATED tmux server.
 *
 * The test starts its own server (`tmux -L <unique>`) and points process.env.TMUX
 * at that socket, so every tmux call made by the extension goes to the private
 * server — never to the user's live session. The server is killed afterwards.
 */
import { describe, it, beforeAll, afterAll } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	createSubagentSurface,
	launchSubagentSurface,
	closeSurface,
	paneExists,
	paneState,
	readScreenAsync,
	sendCommand,
} from '../../pi-extension/subagents/tmux.ts';

import { writeLaunchScript } from '../../pi-extension/subagents/launch.ts';
import { buildExitTrailer, pollForExit } from '../../pi-extension/subagents/completion.ts';

const deps = {
	kind: 'tmux' as const,
	paneState: async (pane: string) => paneState(pane),
	readScreen: readScreenAsync,
};

const SOCKET = `pi-test-overflow-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
let hasTmux = true;
try {
	execFileSync('tmux', ['-V'], { stdio: 'ignore' });
} catch {
	hasTmux = false;
}

const iso = (...args: string[]) =>
	execFileSync('tmux', ['-L', SOCKET, '-f', '/dev/null', ...args], { encoding: 'utf8' }).trim();

describe('overflow placement (isolated tmux server)', { skip: !hasTmux }, () => {
	const SCRUB = [
		'TMUX',
		'TMUX_PANE',
		'PI_SUBAGENT_DEPTH',
		'PI_SUBAGENT_ROOT_PANE',
		'PI_SUBAGENT_MAX_PARENT_PANES',
		'PI_SUBAGENT_MAX_PANES_PER_WINDOW',
	];
	const saved = Object.fromEntries(SCRUB.map((k) => [k, process.env[k]]));
	let rootPane = '';
	let rootWindow = '';

	beforeAll(() => {
		for (const k of SCRUB) delete process.env[k];
		execFileSync('tmux', [
			'-L',
			SOCKET,
			'-f',
			'/dev/null',
			'new-session',
			'-d',
			'-s',
			't',
			'-x',
			'220',
			'-y',
			'60',
		]);
		const socketPath = iso('display-message', '-p', '#{socket_path}');
		const pid = iso('display-message', '-p', '#{pid}');
		const [pane, window] = iso(
			'display-message',
			'-p',
			'-t',
			't',
			'#{pane_id}\t#{window_id}',
		).split('\t');
		assert.ok(pane && window);
		rootPane = pane;
		rootWindow = window;
		process.env.TMUX = `${socketPath},${pid},0`;
		process.env.TMUX_PANE = rootPane;
	});

	afterAll(() => {
		try {
			iso('kill-server');
		} catch {}
		const socketDir = `/private/tmp/tmux-${process.getuid?.()}`;
		rmSync(join(socketDir, SOCKET), { force: true });
		rmSync(join(`/tmp/tmux-${process.getuid?.()}`, SOCKET), { force: true });
		for (const k of SCRUB) {
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
		}
	});

	it('fills the parent window up to N, then tiled background windows of M', () => {
		const env = {
			...process.env,
			PI_SUBAGENT_MAX_PARENT_PANES: '2',
			PI_SUBAGENT_MAX_PANES_PER_WINDOW: '2',
		};
		const placed = Array.from({ length: 5 }, () => createSubagentSurface({ env, cwd: tmpdir() }));
		assert.deepEqual(
			placed.map((p) => (p.placement === 'parent' ? 'parent' : p.windowName)),
			['parent', 'parent', 'subagents-1', 'subagents-1', 'subagents-2'],
		);
		const [first, , third, fourth] = placed;
		assert.ok(first && third && fourth);
		assert.equal(first.windowId, rootWindow);
		// Focus never moved off the orchestrator's window.
		assert.equal(iso('display-message', '-p', '-t', 't', '#{window_id}'), rootWindow);
		// Names survive automatic-rename.
		assert.match(
			iso('list-windows', '-t', 't', '-F', '#{window_name}'),
			/subagents-1\nsubagents-2/,
		);

		// Nested subagent goes to the root's pool, never beside its parent.
		const nested = createSubagentSurface({
			env: {
				...env,
				PI_SUBAGENT_DEPTH: '1',
				PI_SUBAGENT_ROOT_PANE: rootPane,
				TMUX_PANE: first.pane,
			},
			cwd: tmpdir(),
		});
		assert.equal(nested.windowName, 'subagents-2');

		// Closing the last panes of an overflow window removes the window.
		closeSurface(third.pane);
		closeSurface(fourth.pane);
		assert.doesNotMatch(iso('list-windows', '-t', 't', '-F', '#{window_name}'), /subagents-1/);
		// Closing an already-gone pane is tolerated.
		assert.doesNotThrow(() => closeSurface(third.pane));
		assert.equal(paneExists(third.pane), false);

		// Freed slot is reused: next spawn reopens subagents-1.
		const again = createSubagentSurface({ env, cwd: tmpdir() });
		assert.equal(again.windowName, 'subagents-1');

		// A different root orchestrator in the same session gets its own pool.
		const otherRoot = iso('new-window', '-d', '-t', 't:', '-P', '-F', '#{pane_id}');
		const other = createSubagentSurface({
			env: { ...env, PI_SUBAGENT_MAX_PARENT_PANES: '0', TMUX_PANE: otherRoot },
			cwd: tmpdir(),
		});
		assert.equal(other.windowName, 'subagents-3');
	});

	it('writes the done file and reports pane-gone for killed panes', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'overflow-done-'));
		const doneFile = join(dir, 'x.done');
		const a = createSubagentSurface({ cwd: dir });
		await new Promise((r) => setTimeout(r, 500));
		sendCommand(a.pane, `(exit 4)${buildExitTrailer('ntest', doneFile)}`);
		const done = await pollForExit(
			a.pane,
			new AbortController().signal,
			{ interval: 100, doneFile, doneNonce: 'ntest' },
			deps,
		);
		assert.deepEqual(done, { reason: 'sentinel', exitCode: 4 });
		assert.equal(existsSync(doneFile), false);

		const b = createSubagentSurface({ cwd: dir });
		sendCommand(b.pane, `sleep 30${buildExitTrailer('ntest2', join(dir, 'y.done'))}`);
		setTimeout(() => iso('kill-pane', '-t', b.pane), 300);
		const gone = await pollForExit(
			b.pane,
			new AbortController().signal,
			{ interval: 100, doneFile: join(dir, 'y.done'), doneNonce: 'ntest2' },
			deps,
		);
		assert.equal(gone.reason, 'pane-gone');
		rmSync(dir, { recursive: true, force: true });
	});

	it('retains a failed direct launch and falls back for custom shell commands', async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "tmux direct 'test-"));
		t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
		const scriptPath = join(dir, 'launch script.sh');
		const zsh = execFileSync('sh', ['-c', 'command -v zsh || true'], { encoding: 'utf8' }).trim();
		if (!zsh) return t.skip('zsh is required for tmux direct launch');
		iso('set-option', '-t', 't', 'default-shell', zsh);
		writeLaunchScript(scriptPath, 'echo early-tmux-exit; exit 7');
		const direct = await launchSubagentSurface(scriptPath, { cwd: dir, shellReadyDelayMs: 1000 });
		assert.equal(direct.launched, true);
		const failure = await pollForExit(
			direct.pane,
			AbortSignal.timeout(8000),
			{ interval: 100 },
			deps,
		);
		assert.equal(failure.reason, 'pane-dead');
		assert.match(failure.errorMessage ?? '', /early-tmux-exit/);
		closeSurface(direct.pane, direct.windowId);

		iso('set-option', '-t', 't', 'default-command', 'exec /bin/sh');
		const doneFile = join(dir, 'fallback.done');
		writeLaunchScript(scriptPath, 'true' + buildExitTrailer('nfallback', doneFile));
		const typed = await launchSubagentSurface(scriptPath, { cwd: dir, shellReadyDelayMs: 500 });
		assert.equal(typed.launched, false);
		const result = await pollForExit(
			typed.pane,
			AbortSignal.timeout(8000),
			{ interval: 100, doneFile },
			deps,
		);
		assert.equal(result.exitCode, 0);
		closeSurface(typed.pane, typed.windowId);
	});
});
