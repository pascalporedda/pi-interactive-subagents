# pi-interactive-subagents

Async subagents for [pi](https://github.com/earendil-works/pi), running in Rex or tmux panes. Spawn a sub-agent, keep working in the main session, and get the result steered back when it finishes. Fully non-blocking.

## Terminal selection

Start Pi inside [Rex](https://www.superlogical.com/rex/docs/automate/cli) or [tmux](https://github.com/tmux/tmux). Only the selected terminal and its CLI are required. The extension detects the terminal on the first launch or resume in a Pi session.

| Where Pi runs                   | Default behavior                                    |
| ------------------------------- | --------------------------------------------------- |
| Rex                             | Keep Pi full-width and put agents in separate tabs. |
| tmux, including tmux inside Rex | Split beside Pi first, then use background windows. |

To override detection, copy `config.json.example` to `config.json` if needed and set the top-level `backend` to `"rex"` or `"tmux"`. The default is `"auto"`. Restart Pi after changing it. The selected terminal must be reachable. Descendants inherit the selection.

### Rex tabs

The first subagent opens a background tab named `subagents-1`. More agents split that tab up to `panes.maxPanesPerWindow` (default 4). The fifth opens `subagents-2`. Switch tabs to interact with agents. Opening a tab or split keeps your current keyboard focus. `panes.maxParentPanes` only applies to tmux.

Nested agents share their root Pi session’s tabs. The extension tracks Rex block and window IDs under the root session’s artifacts directory. Renaming a tab is fine. If you add your own pane, the extension leaves it alone and stops adding agents to that tab.

Tested with Rex server 1.0.1 on macOS. Inside Rex, check that `rex whoami --json` reports a block ID matching `REX_BLOCK`. For an explicit Rex override inside tmux, check that the tmux shell still has that variable and can find `rex` on PATH.

## How it works

`subagent()` returns immediately. The sub-agent runs in its own terminal pane. A live widget above the input tracks every running sub-agent, and when one finishes, its result is steered into the main session as a notification that triggers a new turn.

```
╭─ Subagents ──────────────────────────── 2 running ─╮
│ 00:23  scout      active · bash 7m                 │
│ 00:45  scout-2    waiting 2m                       │
╰────────────────────────────────────────────────────╯
```

Spawn several in parallel — they run concurrently and steer results back independently as each finishes.

### tmux placement

- The root orchestrator's first **N** live subagents (default 3) split beside it in its own window (`even-horizontal` layout, re-applied after every spawn/exit).
- Further subagents go to background windows in the same tmux session named `subagents-1`, `subagents-2`, … with up to **M** panes each (default 4, `tiled` layout). They are created with `new-window -d`, so focus never jumps; a window closes when its last pane exits. The launch result says where a subagent landed (e.g. `in window subagents-2`).
- Nested subagents never split next to their parent; they always use the overflow pool of their root orchestrator (passed down via `PI_SUBAGENT_ROOT_PANE`), so separate orchestrators in one session never mix pools.
- If a split fails (e.g. `no space for a new pane`), the subagent falls back to an overflow window.

State lives in tmux user options (`@pi_subagent` on panes, `@pi_subagent_pool` on overflow windows). Configure N/M in `config.json` (`panes.maxParentPanes`, `panes.maxPanesPerWindow`, see `config.json.example`) or via env, which wins:

```bash
export PI_SUBAGENT_MAX_PARENT_PANES=0       # 0 = always use overflow windows
export PI_SUBAGENT_MAX_PANES_PER_WINDOW=6
```

### Launch and completion on both terminals

Completion is detected via a per-launch done file (`<artifacts>/subagent-scripts/<name>-<id>.done`, written by the launch script with the exit code), with a per-launch nonce screen marker as fallback. If a subagent's pane is killed or closed, the orchestrator receives an error result (including the last assistant message) instead of waiting forever. The same happens if the terminal server stays unreachable for 30 consecutive checks (`tmux-unreachable` or `rex-unreachable`). Brief outages are ignored.

Rex starts the launch script directly in each new tab or split with `--interactive --keep-open`. tmux starts it through `zsh -ilc` when `default-shell` is zsh and `default-command` is empty. Direct launches load shell startup files and bypass the prompt, so they avoid shell history and the startup delay. Setup that runs at the first prompt, such as some direnv configurations, may not run.

Both direct launch paths retain the pane until Pi reads its final output and closes it. If the process exits without signalling completion, the `pane-dead` error includes its last output.

Other tmux shells and sessions with a custom `default-command` use a typed launch. A leading space keeps the command out of zsh history when `HIST_IGNORE_SPACE` is enabled. If a slow shell drops the launch command, increase the delay.

```bash
export PI_SUBAGENT_SHELL_READY_DELAY_MS=2500   # default: 500
```

## Tools

| Tool               | Description                                                                         |
| ------------------ | ----------------------------------------------------------------------------------- |
| `subagent`         | Spawn a sub-agent in a dedicated terminal pane (async)                              |
| `subagent_message` | Message a sub-agent by name — steers it if running, resumes its session if finished |
| `subagents_list`   | List available agent definitions                                                    |
| `ask_question`     | _(sub-agent sessions only)_ Ask the orchestrator a question and wait for the reply  |

There is also a `/subagent <agent> <task>` command for spawning directly.

### Spawning

```typescript
subagent({ agent: 'scout', task: 'Analyze the auth module' });
subagent({ agent: 'worker', name: 'dark-mode', task: 'Implement the dark mode toggle' });
```

| Parameter | Type   | Default       | Description                                                                                                 |
| --------- | ------ | ------------- | ----------------------------------------------------------------------------------------------------------- |
| `agent`   | string | required      | Which agent to spawn (must be known and permitted)                                                          |
| `task`    | string | required      | Task prompt                                                                                                 |
| `name`    | string | agent name    | Display name for the pane and widget. Must be unique — duplicates are auto-suffixed (`scout`, `scout-2`, …) |
| `model`   | string | agent's model | Override the model for this spawn                                                                           |
| `cwd`     | string | agent's `cwd` | Working directory (see [Role folders](#role-folders))                                                       |

### Messaging

`subagent_message` is addressed **by name only**. Names are unique per session and persist after a sub-agent finishes, so the same name works either way:

```typescript
subagent_message({ name: 'scout', message: 'Also check the auth middleware' });
```

- **Running** — the message is typed into the live pane (newlines flattened) and picked up at the next turn boundary. The call returns immediately; the eventual completion still arrives as a steer message.
- **Finished** — the session is resumed with the message as the follow-up task, like a fresh spawn: fire-and-forget, always autonomous, result steered back later. The resumed run reclaims its original name.

Every spawn records name → session file in `artifacts/<sessionId>/subagent-registry.json`, so names stay addressable across pi restarts. A nested sub-agent that spawns children gets its own registry keyed by its own session id. Resume is refused with a clear error (listing known names) if the name isn't registered, the session file is gone, or the session predates sandboxed resume.

**Resume replays the original sandbox.** At spawn time the fully-resolved loadout — tool allowlist, backing extensions, model, thinking level, system prompt, spawn whitelist, cwd — is snapshotted to `<session>.loadout.json`. Resume rebuilds the exact same restricted process from that snapshot rather than relaunching unrestricted.

### ask_question

A sub-agent can ask its orchestrator a single freeform question when requirements are ambiguous or a decision materially affects the work. The session **stays open** (parked as `waiting`) instead of exiting; the parent is notified with the sub-agent's name, replies via `subagent_message({ name, message })`, and the reply arrives as the sub-agent's next turn. Parallel questions are supported — each waiting sub-agent has its own name.

If the reply arrives while the sub-agent is still mid-turn, it is absorbed into the current turn — either way the question is marked answered and the session exits normally when the work is done. If the parent never replies, the pane stays open until a human closes it. Only available inside sub-agent sessions.

## Bundled agents

| Agent                    | Model                                             | Tools                                                                | Role                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **scout**                | `openai/gpt-6.2-sol`                              | `read`, `grep`, `find`, `ls`, `git` (read-only)                      | Read-only codebase recon with low reasoning and OpenAI priority requested                                                                                                                                                                                                                                                                                                  |
| **researcher**           | `openai/gpt-6.2-sol`                              | `web_search`, `web_fetch`, `safe_bash`                               | Web research, synthesized into a sourced brief                                                                                                                                                                                                                                                                                                                             |
| **worker-sol**           | `openai/gpt-6.2-sol`                              | `read`, `write`, `edit`, `bash`, `web_fetch` + spawning              | General implementer on GPT-6.2 Sol (thinking: medium) with strict scope and no-overengineering rules; loads `deduplicate-domain-rules` and `type-boundary-cleanup`; may spawn `scout` and `researcher`                                                                                                                                                                     |
| **worker-opus**          | `amazon-bedrock/global.anthropic.claude-opus-5-5` | `read`, `write`, `edit`, `bash`, `web_fetch` + spawning              | General implementer on Claude Opus 5.5 via Amazon Bedrock (thinking: medium); loads `deduplicate-domain-rules` and `type-boundary-cleanup`; may spawn `scout` and `researcher`                                                                                                                                                                                             |
| **ui-builder**           | `amazon-bedrock/global.anthropic.claude-opus-5-5` | `read`, `write`, `edit`, `bash`, `web_fetch`, `browser_*` + spawning | Builds UI (thinking: medium) with the bundled [antislop](https://github.com/miqdadbadjuber/anti-slop) v4.1.0 skills (MIT) and `ui-coherence`: direction from `DESIGN.md`, one token file, stylelint, a quick look at 390px and 1280px; loads only `antislop-ui` and `ui-coherence` up front; may add stylelint, proposes other linters; may spawn `scout` and `researcher` |
| **ui-reviewer**          | `amazon-bedrock/global.anthropic.claude-opus-5-5` | `read`, `grep`, `find`, `ls`, `git`, `safe_bash`, `browser_*`        | Audits built UI with antislop in after mode and `ui-coherence` (thinking: high): screenshots and states at 390px and 1280px, keyboard, contrast, tokens and classes; returns numbered findings and the failing Delivery Gate lines; read-only                                                                                                                              |
| **reviewer**             | `amazon-bedrock/global.anthropic.claude-opus-5-5` | `read`, `grep`, `find`, `ls`, `git` (read-only)                      | Standards and architecture review of a diff against repo docs (`AGENTS.md`, `CODING_STANDARDS.md`, `CODE_REVIEW.md`, `CONTRIBUTING.md`), repo skills, and the bundled `type-boundary-cleanup`, `deduplicate-domain-rules`, `complexity-review` skills; proposes lint rules that prevent repeats (`lint-guardrails`)                                                        |
| **bug-reviewer**         | `amazon-bedrock/global.anthropic.claude-opus-5-5` | `read`, `grep`, `find`, `ls`, `git`, `safe_bash`                     | Finds bugs, regressions, and security issues (`owasp-security` skill) in a diff (thinking: high); may run existing checks                                                                                                                                                                                                                                                  |
| **adversarial-reviewer** | `amazon-bedrock/global.anthropic.claude-opus-5-5` | `read`, `grep`, `find`, `ls`, `git` (read-only)                      | Gets only the findings, no task context, and tries to disprove each against the code (thinking: high)                                                                                                                                                                                                                                                                      |

All are autonomous (`auto-exit: true`) and carry their identity in the system prompt (`system-prompt: append`).

## /code-review

`/code-review [base-ref] [focus]` is a bundled prompt template. The main session fetches the base (PR base, else `origin/HEAD`) and reviews the branch diff plus uncommitted and untracked changes:

```text
reviewer (standards, architecture) ──┐
                                      ├── findings only ──> adversarial-reviewer ──> confirmed / uncertain / rejected report
bug-reviewer (bugs, security) ───────┘                                                + lint rule proposals
```

Reply `go` (or `fix 1, 3`) and `worker-opus` fixes the confirmed findings and adds any lint proposals you selected; the three reviewers then re-check only the fix diff. This repeats for up to 3 rounds or until nothing is confirmed. It never commits.

Skills bundled in `.agents/skills/` are copies of the personal skill library; re-copy them after editing the library. They are passed to the child with `--skill` when an agent's `skills` field names them, so they load in any repo.

## Custom agents

Place a `.md` file in `.pi/agents/` (project) or `~/.pi/agent/agents/` (global). Discovery priority: **project > global > package-bundled** — a project-local file overrides a bundled agent with the same name.

```markdown
---
name: my-agent
description: Does something specific
model: openai/gpt-6.2-sol
thinking: medium
tools: read, edit, write, safe_bash, web_search
session-mode: lineage-only
auto-exit: true
---

You are a specialized agent that does X...
```

### Frontmatter reference

| Field                      | Type    | Description                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                     | string  | Agent name (used in `agent: "my-agent"`)                                                                                                                                                                                                                                                                                                                                                                                              |
| `description`              | string  | Shown in `subagents_list`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `model`                    | string  | Default model                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `thinking`                 | string  | `minimal`, `low`, `medium`, or `high`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fast-extension`           | string  | Path to the installed `pi-codex-fast/index.ts`. Expands `~/`, explicitly loads the extension despite `--no-extensions`, and passes `--fast` on spawn and resume. Omit to leave fast mode unchanged. The extension supports official OpenAI routes only; priority is requested, not guaranteed.                                                                                                                                        |
| `tools`                    | string  | Strict tool allowlist. Built-ins: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`. Extension-backed: `web_search`, `web_fetch`, `safe_bash`, `git` (read-only git, no shell), `video_extract`, `youtube_search`, `google_image_search`, and `browser_*` (the browser extension in `~/.pi/agent/extensions/browser`, switched on for that subagent only). Only the extensions backing the listed tools are loaded into the child |
| `subagent_agents`          | string  | Comma-separated agent names this agent may spawn. **Presence of this field grants the spawning toolset** (`subagent`, `subagent_message`, `subagents_list`) and restricts spawn targets to the list. Omit it and the agent cannot spawn at all                                                                                                                                                                                        |
| `skills`                   | string  | Comma-separated skill names to auto-load. Names matching a skill bundled in this package's `.agents/skills/` are also passed as `--skill`, so they load outside this repo                                                                                                                                                                                                                                                             |
| `available-skills`         | string  | Comma-separated bundled skill names passed as `--skill` without auto-loading. The child sees their descriptions and reads them when a task needs them                                                                                                                                                                                                                                                                                 |
| `session-mode`             | string  | `standalone` (default), `lineage-only`, or `fork` — see below                                                                                                                                                                                                                                                                                                                                                                         |
| `system-prompt`            | string  | `append` or `replace`: pass the body as the child's `--append-system-prompt` / `--system-prompt`. Omit and the body is prepended to the task prompt instead                                                                                                                                                                                                                                                                           |
| `auto-exit`                | boolean | Auto-shutdown when the agent finishes (see below)                                                                                                                                                                                                                                                                                                                                                                                     |
| `interactive`              | boolean | Whether stall/recovery transitions wake the parent (see below)                                                                                                                                                                                                                                                                                                                                                                        |
| `cwd`                      | string  | Default working directory                                                                                                                                                                                                                                                                                                                                                                                                             |
| `disable-model-invocation` | boolean | Hide from `subagents_list`; still spawnable by explicit name                                                                                                                                                                                                                                                                                                                                                                          |
| `cli`                      | string  | `claude` runs the agent via the Claude Code CLI instead of pi                                                                                                                                                                                                                                                                                                                                                                         |

### session-mode

- `standalone` — fresh session, no lineage link to the caller (default)
- `lineage-only` — fresh session with `parentSession` linkage for discovery/fork UX, but no copied turns
- `fork` — child session seeded with the caller's conversation context

### auto-exit

With `auto-exit: true`, the session shuts down when the agent's turn ends — the agent just writes its final message and stops (there is no "done" tool). The last assistant message becomes the summary returned to the parent. Recommended for all autonomous agents.

Notes:

- **Manual input does not strand an auto-exit sub-agent.** If a human types into the pane, the session still closes once that turn completes normally — only an escape/abort leaves it open.
- **Auto-exit is suppressed while work is in flight:** the session parks as `waiting` instead of exiting when an `ask_question` is still unanswered, or when the agent's own child sub-agents are still running (a worker can stop after dispatching children and stays open until the last result returns).

### interactive

Controls whether `stalled`/`recovered` status transitions send a steer message to the parent session. Defaults to the inverse of `auto-exit`: autonomous agents get stall pings; user-driven agents stay quiet (the user is already working in that pane — the widget still updates). Set explicitly to override.

## Tool access control

Access is **whitelist-only**. Every sub-agent process is launched with `--no-extensions` (extension discovery disabled) and `--tools <allowlist>`; only the extensions backing the listed tools are loaded back in explicitly. There is no default toolset and no deny-list — an agent gets exactly what its frontmatter lists. The restriction survives resume via the loadout snapshot.

Spawns must name a known agent at **every** depth. A top-level session may spawn anything discoverable; a sub-agent may only spawn the agents in its `subagent_agents` list (enforced via `PI_SUBAGENT_ALLOWED`). There is no agentless spawn route, so a child can never escalate to a full-toolset profile by omitting its agent.

Extensions can register additional tools for sub-agents at runtime via `registerToolExtension(name, path)` on the `__pi_interactive_subagents` process global.

## Role folders

`cwd` starts a sub-agent in a directory with its own config, so role-specific setups (CLAUDE.md, skills, extensions) apply:

```
project/
└── agents/
    ├── game-designer/   ← CLAUDE.md, .pi/…
    └── sre/             ← CLAUDE.md, .pi/…
```

```typescript
subagent({ agent: 'worker', cwd: 'agents/sre', task: 'Review the deployment pipeline' });
```

Set a per-agent default with `cwd:` in frontmatter.

## Status widget & configuration

The widget tracks each sub-agent from a runtime activity snapshot written by the child: `starting`, `active` (turn/provider/tool work), `waiting` (open for input or another stage), `stalled` (no valid snapshot for too long), or `running` (fallback). Sub-agent sessions also show their own tools widget — toggle it with `Ctrl+Alt+O`. Completion messages expand with `Ctrl+O`.

Status display is configured via `config.json` in the extension directory (copy `config.json.example`; it's gitignored):

```json
{
	"status": { "enabled": true }
}
```

## Requirements

- [pi](https://github.com/earendil-works/pi)
- Either Rex with its CLI or tmux

## Development

The repo uses [Vite+](https://viteplus.dev/) (`vp`) with Node 26 (pinned in `.node-version`) and pnpm.

```bash
vp install              # install dependencies
vp check                # format, lint and type checks
vp test run --project unit
```

Run `vp test run --project integration --no-file-parallelism` (or `pnpm test:integration`) for the terminal tests. The lifecycle tests use the Pi CLI and a local test provider. Rex tests need a running Rex server and the CLI on PATH. When started inside tmux, the suite also runs live model tests. These use `openai/gpt-6.2-sol` for both Pi and its subagents, require OpenAI credentials and can incur charges.

## Acknowledgements

Forked from [HazAT/pi-interactive-subagents](https://github.com/HazAT/pi-interactive-subagents), which originated the subagent architecture, the multi-multiplexer surface layer, and the status widget; its supervision features were inspired by [RepoPrompt](https://repoprompt.com/).

## License

MIT
