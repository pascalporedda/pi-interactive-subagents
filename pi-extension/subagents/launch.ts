import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// ── Shell helpers ──

export function shellEscape(s: string): string {
	return "'" + s.replace(/'/g, "'\\''") + "'";
}

/**
 * Write the launch script before creating the pane.
 * This avoids terminal line-wrapping issues that break commands exceeding the
 * pane's column width when sent character-by-character via sendCommand.
 * The script lives under session artifacts so the exact invocation is
 * preserved for debugging.
 */
export function writeLaunchScript(
	scriptPath: string,
	command: string,
	preamble: string[] = [],
): void {
	mkdirSync(dirname(scriptPath), { recursive: true });
	writeFileSync(scriptPath, ['#!/bin/bash', ...preamble, command].join('\n') + '\n', {
		mode: 0o755,
	});
}

export function scriptCommand(path: string): string {
	return ` bash ${shellEscape(path)}`;
}
