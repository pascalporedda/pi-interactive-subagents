import { it } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBackend } from '../../pi-extension/subagents/terminal.ts';
import { createRexBackend } from '../../pi-extension/subagents/rex.ts';
import { pollForExit, prepareExitTrailer } from '../../pi-extension/subagents/completion.ts';
import { writeLaunchScript } from '../../pi-extension/subagents/launch.ts';
import { rexAvailable, rexJson as rex } from './harness.ts';

it(
	'groups Rex agents, preserves focus, steers and cleans up',
	{
		skip: !rexAvailable,
		timeout: 45000,
	},
	async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "pi rex 'test-"));
		t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
		const {
			session_id: session,
			initial_windows: [first],
		} = rex('new', `pi-test-${process.pid}`);
		t.onTestFinished(() => {
			execFileSync('rex', ['kill', session]);
		});
		assert.ok(first);
		const [root] = first.block_ids;
		assert.ok(root);
		const saved = { ...process.env };
		t.onTestFinished(() => {
			process.env = saved;
		});
		delete process.env.TMUX;
		delete process.env.PI_SUBAGENT_ROOT_PANE;
		delete process.env.PI_SUBAGENT_POOL_DIR;
		process.env.REX_BLOCK = root;
		process.env.PI_SUBAGENT_BACKEND = 'auto';
		process.env.PI_SUBAGENT_MAX_PANES_PER_WINDOW = '4';
		const backend = createBackend(dir);
		assert.equal(backend.kind, 'rex');
		const idle = join(dir, 'idle.sh');
		writeLaunchScript(idle, 'sleep 600');
		const create = () => backend.launchSubagentSurface(idle, { cwd: dir, shellReadyDelayMs: 0 });
		const panes = await Promise.all(Array.from({ length: 5 }, create));
		const groups = Map.groupBy(panes, (p) => p.windowId);
		assert.deepEqual(
			[...groups.values()].map((g) => g.length).sort((a, b) => a - b),
			[1, 4],
		);
		const windows = () => rex('window', 'ls', '-s', session);
		assert.equal(windows().active_window_id, first.window_id);
		const [rootWindow] = windows().windows;
		assert.ok(rootWindow);
		assert.equal(rootWindow.focused_block_id, root);
		const full = [...groups.values()].find((g) => g.length === 4);
		assert.ok(full);
		const [closing, remaining] = full;
		assert.ok(closing && remaining);
		execFileSync('rex', ['window', 'rename', '-s', session, closing.windowId, 'renamed']);
		await backend.closeSurface(closing.pane);
		const signal = AbortSignal.timeout(10000);
		const gone = await pollForExit(closing.pane, signal, { interval: 25 }, backend);
		assert.equal(gone.reason, 'pane-gone');

		process.env.PI_SUBAGENT_ROOT_PANE = root;
		process.env.PI_SUBAGENT_POOL_DIR = dir;
		process.env.REX_BLOCK = remaining.pane;
		const nested = createRexBackend(join(dir, 'child'));
		const scriptPath = join(dir, 'test launch.sh');
		const trailer = prepareExitTrailer(scriptPath);
		writeLaunchScript(
			scriptPath,
			`read -r answer; test "$answer" = 'hello world'${trailer.trailer}`,
		);
		const child = await nested.launchSubagentSurface(scriptPath, {
			cwd: dir,
			shellReadyDelayMs: 60000,
		});
		assert.equal(child.launched, true);
		assert.equal(child.windowId, closing.windowId);
		assert.equal(child.windowName, 'renamed');
		assert.equal(await nested.paneState(child.pane), 'present');
		await sleep(400);
		await nested.sendCommand(child.pane, 'hello world');
		const done = await pollForExit(
			child.pane,
			AbortSignal.timeout(8000),
			{ interval: 100, ...trailer },
			nested,
		);
		assert.equal(done.exitCode, 0);
		assert.match(await nested.readScreen(child.pane, 50), new RegExp(trailer.doneNonce));
		for (const { pane } of [...panes, child]) {
			if (pane !== closing.pane) await backend.closeSurface(pane);
		}
		assert.equal(windows().windows.length, 1);

		writeLaunchScript(scriptPath, 'echo direct-rex-failure; exit 7');
		const failed = await backend.launchSubagentSurface(scriptPath, {
			cwd: dir,
			shellReadyDelayMs: 60000,
		});
		const failure = await pollForExit(
			failed.pane,
			AbortSignal.timeout(8000),
			{ interval: 100 },
			backend,
		);
		assert.equal(failure.reason, 'pane-dead');
		assert.match(failure.errorMessage ?? '', /direct-rex-failure/);
		await backend.closeSurface(failed.pane);
		assert.equal(windows().windows.length, 1);

		// The user's own split is not available to the allocator, even with free slots.
		process.env.REX_BLOCK = root;
		const checkFocus = (stage: string) =>
			assert.equal(windows().active_window_id, first.window_id, stage);
		checkFocus('cleanup');
		const agent = await create();
		checkFocus('agent');
		const [user] = rex('split', '-s', session, '-b', agent.pane, '--focus=false').block_ids;
		assert.ok(user);
		checkFocus('user');
		const another = await create();
		checkFocus('another');
		assert.notEqual(agent.windowId, another.windowId);
		delete process.env.PI_SUBAGENT_ROOT_PANE;
		process.env.REX_BLOCK = user;
		const secondRoot = createRexBackend(dir);
		const other = await secondRoot.launchSubagentSurface(idle, { cwd: dir, shellReadyDelayMs: 0 });
		assert.notEqual(other.windowId, another.windowId);
		process.env.REX_BLOCK = root;
		checkFocus('other');
		for (const { pane } of [agent, another, other]) {
			await backend.closeSurface(pane);
			checkFocus('close ' + pane);
		}
		assert.equal(await backend.paneState(user), 'present');
		assert.equal(windows().active_window_id, first.window_id);
	},
);
