// Exercise the actual Pi CLI without sending requests to an external provider.
import { it } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'node:http';
import type {
	ExtensionAPI,
	ExtensionHandler,
	ExtensionToolContext,
	SessionShutdownEvent,
	SessionStartEvent,
} from '@earendil-works/pi-coding-agent';

import subagents from '../../pi-extension/subagents/index.ts';
import { rexAvailable, rexJson as rex } from './harness.ts';

const hasPi = spawnSync('pi', ['--version']).status === 0;
const hasTmux = spawnSync('tmux', ['-V']).status === 0;

for (const kind of ['rex', 'tmux'] as const) {
	it(
		`launches, answers a question and resumes a Pi session by name in ${kind}`,
		{
			skip: !hasPi || !(kind === 'rex' ? rexAvailable : hasTmux),
			timeout: 45000,
		},
		async (t) => {
			const dir = mkdtempSync(join(tmpdir(), 'pi-lifecycle-'));
			t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
			const saved = { ...process.env };
			t.onTestFinished(() => {
				process.env = saved;
			});
			let checkCleanup: () => void;
			if (kind === 'rex') {
				const {
					session_id: session,
					initial_windows: [first],
				} = rex('new', `pi-lifecycle-${process.pid}`);
				t.onTestFinished(() => {
					execFileSync('rex', ['kill', session]);
				});
				assert.ok(first);
				const [root] = first.block_ids;
				assert.ok(root);
				process.env.REX_BLOCK = root;
				process.env.PI_SUBAGENT_BACKEND = 'rex';
				checkCleanup = () => assert.equal(rex('window', 'ls', '-s', session).windows.length, 1);
			} else {
				const socket = `pi-lifecycle-${process.pid}`;
				const tmux = (...args: string[]) =>
					execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], {
						encoding: 'utf8',
					}).trim();
				tmux('new-session', '-d', '-x', '200', '-y', '60', '-c', dir);
				t.onTestFinished(() => {
					tmux('kill-server');
				});
				process.env.TMUX = tmux('display-message', '-p', '#{socket_path},#{pid},0');
				process.env.TMUX_PANE = tmux('display-message', '-p', '#{pane_id}');
				process.env.PI_SUBAGENT_BACKEND = 'auto';
				checkCleanup = () =>
					assert.equal(tmux('list-panes', '-a', '-F', '#{pane_id}'), process.env.TMUX_PANE);
			}
			process.env.PI_CODING_AGENT_DIR = dir;
			delete process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS;
			delete process.env.PI_SUBAGENT_ROOT_PANE;
			delete process.env.PI_SUBAGENT_POOL_DIR;
			let requests = 0;
			const server = createServer((req, res) => {
				req.resume();
				const chunk = { id: 'local', object: 'chat.completion.chunk', model: 'test', created: 1 };
				const ask = ++requests === 1;
				const delta = ask
					? {
							role: 'assistant',
							tool_calls: [
								{
									index: 0,
									id: 'call_1',
									type: 'function',
									function: {
										name: 'ask_question',
										arguments: JSON.stringify({ question: 'Which color?' }),
									},
								},
							],
						}
					: { role: 'assistant', content: `LOCAL_RESULT_${requests}` };
				const finish_reason = ask ? 'tool_calls' : 'stop';
				res.writeHead(200, { 'Content-Type': 'text/event-stream' });
				res.write(
					`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
				);
				res.end(
					`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason }] })}\n\ndata: [DONE]\n\n`,
				);
			});
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			t.onTestFinished(() => {
				server.close();
			});
			const addr = server.address();
			assert.ok(addr && typeof addr !== 'string');
			mkdirSync(join(dir, 'agents'));
			writeFileSync(
				join(dir, 'agents', 'rex-test.md'),
				'---\nname: rex-test\nmodel: localtest/test\ntools: read\nauto-exit: true\n---\nReturn a test message.',
			);
			writeFileSync(
				join(dir, 'models.json'),
				JSON.stringify({
					providers: {
						localtest: {
							api: 'openai-completions',
							apiKey: 'test',
							baseUrl: `http://127.0.0.1:${addr.port}/v1`,
							models: [{ id: 'test' }],
						},
					},
				}),
			);
			const tools = new Map<string, Pick<Parameters<ExtensionAPI['registerTool']>[0], 'execute'>>();
			const messages: string[] = [];
			const questions: string[] = [];
			const ctx = {
				cwd: dir,
				hasUI: false,
				sessionManager: {
					getSessionFile: () => join(dir, 'parent.jsonl'),
					getSessionId: () => 'parent',
					getSessionDir: () => dir,
				},
			} as ExtensionToolContext;
			const api: Pick<
				ExtensionAPI,
				'on' | 'registerTool' | 'registerCommand' | 'registerMessageRenderer' | 'sendMessage'
			> = {
				on(event: string, handler: unknown) {
					if (event === 'session_shutdown') {
						const shutdown = handler as ExtensionHandler<SessionShutdownEvent>;
						t.onTestFinished(() => shutdown({ type: 'session_shutdown', reason: 'quit' }, ctx));
					}
					if (event === 'session_start') {
						const start = handler as ExtensionHandler<SessionStartEvent>;
						void start({ type: 'session_start', reason: 'startup' }, ctx);
					}
					return () => {};
				},
				registerTool(tool) {
					tools.set(tool.name, tool);
				},
				registerCommand() {},
				registerMessageRenderer() {},
				sendMessage(msg: Parameters<ExtensionAPI['sendMessage']>[0]) {
					if (msg.customType === 'subagent_question' || msg.customType === 'subagent_result') {
						assert.ok(typeof msg.content === 'string');
						(msg.customType === 'subagent_question' ? questions : messages).push(msg.content);
					}
				},
			};
			subagents(api as ExtensionAPI);
			for (const [i, name] of ['subagent', 'subagent_message'].entries()) {
				const params = i
					? { name: 'worker', message: 'continue' }
					: { name: 'worker', agent: 'rex-test', task: 'start' };
				const tool = tools.get(name);
				assert.ok(tool);
				const result = await tool.execute('id', params, undefined, undefined, ctx);
				assert.ok(
					result.details && typeof result.details === 'object' && 'status' in result.details,
					JSON.stringify(result),
				);
				assert.equal(result.details.status, 'started', JSON.stringify(result));
				if (i === 0) {
					for (let n = 0; n < 50 && !questions.length; n++) await sleep(200);
					assert.equal(questions.length, 1, JSON.stringify({ messages, requests }));
					const [question] = questions;
					assert.ok(question);
					assert.match(question, /Which color/);
					const messageTool = tools.get('subagent_message');
					assert.ok(messageTool);
					const reply = await messageTool.execute(
						'reply',
						{ name: 'worker', message: 'blue' },
						undefined,
						undefined,
						ctx,
					);
					assert.ok(
						reply.details && typeof reply.details === 'object' && 'status' in reply.details,
					);
					assert.equal(reply.details.status, 'steered');
				}
				for (let n = 0; n < 65 && messages.length <= i; n++) await sleep(200);
				assert.ok(messages[i], `Timed out waiting for ${name} after ${requests} model requests`);
				assert.match(messages[i], new RegExp(`LOCAL_RESULT_${i + 3}`));
				checkCleanup();
			}
		},
	);
}
