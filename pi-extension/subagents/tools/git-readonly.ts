/**
 * Read-only git tool for subagents that must not get a shell (e.g. scout).
 *
 * Runs `git` directly with an argv array (no shell), allows only read-only
 * subcommands, blocks config/exec overrides and file-writing or
 * program-running flags, and truncates output like pi's read/bash tools.
 *
 * Loaded into a child pi process via `--extension` when an agent's `tools`
 * frontmatter lists `git`. See getToolExtensionPath in ../index.ts.
 */
import { spawn } from 'node:child_process';
import type { ExtensionAPI } from '@mariozechner/pi-coding-agent';
import { DEFAULT_MAX_BYTES, formatSize, truncateHead } from '@mariozechner/pi-coding-agent';
import { Type } from '@sinclair/typebox';

const SIMPLE_SUBCOMMANDS = new Set([
	'status',
	'diff',
	'log',
	'show',
	'rev-parse',
	'ls-files',
	'ls-tree',
	'blame',
	'merge-base',
	'cat-file',
	'describe',
	'shortlog',
	'rev-list',
	'grep',
	'diff-tree',
	'diff-index',
	'diff-files',
	'for-each-ref',
	'show-ref',
	'name-rev',
	'check-ignore',
]);

const BLOCKED_LONG_OPTIONS = [
	'--output',
	'--ext-diff',
	'--textconv',
	'--open-files-in-pager',
	'--filters',
];
const EXACT_SAFE_LONG_OPTIONS = new Set(['--text', '--filter']);

const BRANCH_TAG_SHARED = [
	'--list',
	'--contains',
	'--no-contains',
	'--merged',
	'--no-merged',
	'--points-at',
	'--sort',
	'--format',
	'--color',
	'--no-color',
	'--column',
	'--no-column',
	'-i',
	'--ignore-case',
	'--omit-empty',
	'-l',
];
const BRANCH_OPTIONS = new Set([
	...BRANCH_TAG_SHARED,
	'-a',
	'--all',
	'-r',
	'--remotes',
	'-v',
	'-vv',
	'--verbose',
	'--show-current',
	'--abbrev',
	'--no-abbrev',
]);
const TAG_OPTIONS = new Set(BRANCH_TAG_SHARED);

const CONFIG_READ_ACTIONS = new Set([
	'--get',
	'--get-all',
	'--get-regexp',
	'--get-urlmatch',
	'--list',
	'-l',
]);
const CONFIG_OPTIONS = new Set([
	...CONFIG_READ_ACTIONS,
	'--global',
	'--system',
	'--local',
	'--worktree',
	'--file',
	'-f',
	'--blob',
	'--show-origin',
	'--show-scope',
	'--name-only',
	'-z',
	'--null',
	'--type',
	'--bool',
	'--int',
	'--bool-or-int',
	'--path',
	'--expiry-date',
	'--includes',
	'--no-includes',
	'--default',
]);

const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

function optionName(arg: string): string {
	const eq = arg.indexOf('=');
	return eq === -1 ? arg : arg.slice(0, eq);
}

function isBlockedLongOption(arg: string): boolean {
	if (!arg.startsWith('--')) return false;
	const name = optionName(arg);
	if (EXACT_SAFE_LONG_OPTIONS.has(name) || name.length < 4) return false;
	// parse-options accepts unambiguous prefixes, so block abbreviations too.
	return BLOCKED_LONG_OPTIONS.some((blocked) => blocked.startsWith(name));
}

function optionsBeforeDoubleDash(args: string[]): string[] {
	const end = args.indexOf('--');
	return (end === -1 ? args : args.slice(0, end)).filter((a) => a.startsWith('-') && a !== '-');
}

function checkListOnly(sub: 'branch' | 'tag', args: string[], allowed: Set<string>): string | null {
	let listMode = false;
	const positionals: string[] = [];
	for (const arg of args) {
		if (arg === '--') return `git ${sub}: "--" is not allowed`;
		if (arg.startsWith('-')) {
			if (!(allowed.has(optionName(arg)) || (sub === 'tag' && /^-n\d*$/.test(arg)))) {
				return `git ${sub}: option ${arg} is not allowed (list-only; pass values as --opt=value)`;
			}
			if (arg === '-l' || arg === '--list') listMode = true;
		} else {
			positionals.push(arg);
		}
	}
	if (positionals.length > 0 && !listMode) {
		return `git ${sub}: positional arguments require --list (pass option values as --opt=value)`;
	}
	return null;
}

function checkConfig(args: string[]): string | null {
	if (args[0] === 'get' || args[0] === 'list') return null;
	let hasReadAction = false;
	for (const arg of optionsBeforeDoubleDash(args)) {
		const name = optionName(arg);
		if (!CONFIG_OPTIONS.has(name)) return `git config: option ${arg} is not allowed (read-only)`;
		if (CONFIG_READ_ACTIONS.has(name)) hasReadAction = true;
	}
	return hasReadAction
		? null
		: 'git config: requires get/list or --get, --get-all, --get-regexp, --get-urlmatch, --list';
}

function checkRemote(args: string[]): string | null {
	const rest = args.filter((a) => a !== '-v' && a !== '--verbose');
	if (rest.length === 0 || rest[0] === 'show' || rest[0] === 'get-url') return null;
	return 'git remote: only no args, -v, show, or get-url are allowed';
}

/** Returns an error message when the argv is not a permitted read-only git invocation. */
export function validateGitArgs(args: string[]): string | null {
	let i = 0;
	while (i < args.length) {
		const flag = args[i]!;
		if (!flag.startsWith('-')) break;
		if (flag === '-C') {
			if (args[i + 1] === undefined) return '-C requires a directory';
			i += 2;
		} else if (flag === '--no-pager' || flag === '-P') {
			i += 1;
		} else {
			return `global option ${flag} is not allowed (only -C <dir>, --no-pager, -P)`;
		}
	}
	const sub = args[i];
	if (sub === undefined) return 'missing git subcommand';
	const rest = args.slice(i + 1);

	const blocked = optionsBeforeDoubleDash(rest).find(isBlockedLongOption);
	if (blocked) return `option ${blocked} is not allowed (writes files or runs external programs)`;

	if (SIMPLE_SUBCOMMANDS.has(sub)) {
		if (sub === 'grep' && optionsBeforeDoubleDash(rest).some((a) => /^-[^-]*O/.test(a))) {
			return 'git grep: -O (open files in pager) is not allowed';
		}
		return null;
	}
	switch (sub) {
		case 'branch':
			return checkListOnly('branch', rest, BRANCH_OPTIONS);
		case 'tag':
			return checkListOnly('tag', rest, TAG_OPTIONS);
		case 'config':
			return checkConfig(rest);
		case 'remote':
			return checkRemote(rest);
		case 'submodule':
			return rest.length === 0 || rest[0] === 'status'
				? null
				: 'git submodule: only status is allowed';
		case 'worktree':
			return rest[0] === 'list' ? null : 'git worktree: only list is allowed';
		case 'stash':
			return rest[0] === 'list' || rest[0] === 'show'
				? null
				: 'git stash: only list and show are allowed';
		default:
			return `git ${sub} is not an allowed read-only subcommand`;
	}
}

function runGit(args: string[], cwd: string, signal: AbortSignal | undefined) {
	return new Promise<{ code: number | null; stdout: string; stderr: string; capped: boolean }>(
		(resolve, reject) => {
			const child = spawn('git', ['--no-pager', ...args], {
				cwd,
				env: {
					...process.env,
					GIT_OPTIONAL_LOCKS: '0',
					GIT_PAGER: 'cat',
					PAGER: 'cat',
					GIT_TERMINAL_PROMPT: '0',
				},
				stdio: ['ignore', 'pipe', 'pipe'],
				signal,
			});
			const stdout: Buffer[] = [];
			const stderr: Buffer[] = [];
			let stdoutBytes = 0;
			let capped = false;
			const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
			child.stdout.on('data', (chunk: Buffer) => {
				if (capped) return;
				stdout.push(chunk);
				stdoutBytes += chunk.length;
				if (stdoutBytes >= MAX_CAPTURE_BYTES) {
					capped = true;
					child.kill('SIGTERM');
				}
			});
			child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
			child.on('error', (err) => {
				clearTimeout(timer);
				reject(err);
			});
			child.on('close', (code) => {
				clearTimeout(timer);
				resolve({
					code,
					stdout: Buffer.concat(stdout).toString('utf8'),
					stderr: Buffer.concat(stderr).toString('utf8'),
					capped,
				});
			});
		},
	);
}

export function formatGitOutput(output: string, capped: boolean): string {
	const result = truncateHead(output);
	if (!result.truncated && !capped) return output;
	const content = result.firstLineExceedsLimit
		? Buffer.from(output).subarray(0, DEFAULT_MAX_BYTES).toString('utf8')
		: result.content;
	const more = capped ? '+' : '';
	return `${content}\n\n[Output truncated: showing ${result.outputLines} of ${result.totalLines}${more} lines (${formatSize(result.outputBytes)} of ${formatSize(result.totalBytes)}${more}). Narrow with paths after --, --stat, or -n <count>.]`;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: 'git',
		label: 'Git (read-only)',
		description:
			'Run a read-only git command without a shell. Pass the arguments after `git`, e.g. ["diff", "--stat", "HEAD~3"]. ' +
			'Allowed: status, diff, log, show, rev-parse, ls-files, ls-tree, blame, merge-base, cat-file, describe, shortlog, ' +
			'rev-list, grep, diff-tree, diff-index, diff-files, for-each-ref, show-ref, name-rev, check-ignore, submodule status, ' +
			'worktree list, stash list/show, branch/tag listing, remote (-v/show/get-url), config reads. Leading -C <dir> is allowed. ' +
			`Output is truncated to 2000 lines or ${DEFAULT_MAX_BYTES / 1024}KB.`,
		parameters: Type.Object({
			args: Type.Array(Type.String(), {
				description: 'Arguments after `git`, one array item per argument',
			}),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const error = validateGitArgs(params.args);
			if (error) throw new Error(`Blocked by read-only git tool: ${error}`);
			const { code, stdout, stderr, capped } = await runGit(params.args, ctx.cwd, signal);
			if (code !== 0 && !capped && stderr.trim()) {
				throw new Error(formatGitOutput(`git exited with code ${code}\n${stderr}`, false));
			}
			let text = stdout;
			if (stderr.trim()) text += `${text ? '\n' : ''}[stderr]\n${stderr}`;
			if (code !== 0 && !capped) text += `${text ? '\n' : ''}[exit code ${code}]`;
			return {
				content: [{ type: 'text', text: formatGitOutput(text || '(no output)', capped) }],
				details: { exitCode: code },
			};
		},
	});
}
