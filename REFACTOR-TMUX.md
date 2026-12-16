# Launch subagents directly through tmux

Status: proposed. The current fix prefixes launch commands with a space so zsh can omit them when `HIST_IGNORE_SPACE` is enabled. It leaves shell startup, the readiness delay, and pane cleanup unchanged.

## Why change the launch path?

[`sendLongCommand`](pi-extension/subagents/tmux.ts#L402) writes a Bash script and types its invocation into a shell in the new pane. The pane has to reach a prompt before that works. If the shell drops the launch line, the watcher sees a live pane that never signals completion. Direct launch would remove the prompt dependency and avoid a shell history entry without relying on history settings.

## Proposed design

1. Write the launch script first, then pass the executable and its arguments separately to `split-window` or `new-window`. Prefer launching at pane creation over replacing an already-started shell with `respawn-pane`. Apply the same path to fresh Pi and Claude launches and to resumes. Keep `sendCommand` for steering a running agent.
2. Start with tmux sessions whose resolved `default-shell` is zsh and whose `default-command` is empty. Pass `[shell, "-ilc", 'exec bash "$1"', "pi-subagent", scriptPath]`. This loads the interactive and login startup files without typing at a prompt. Keep the existing typed launch and readiness delay for other shells and custom commands.
3. Use tmux's runtime `$TMUX_PANE` where the child needs its pane ID. Keep the existing root-pane override and nesting behavior. The script no longer needs a pane ID to be written, but launch failures must still account for any artifacts written before pane creation.
4. Keep exited panes available long enough for the watcher to collect output and clean up. Set up retention early enough to cover startup failures before the script begins. Check the completion files first, then distinguish a running pane, a retained dead pane, and a missing pane. Read the screen marker and diagnostics from a retained pane before reporting failure and closing it. Rebalance the window even if the pane is already gone.

## Compatibility and failure cases

On tmux 3.8 and zsh 5.9, an isolated launch with `zsh -ilc` loaded `.zshrc`, retained the working directory and terminal, and wrote no history entry. That check did not establish equivalence with a normal prompt: setup hooked to the first prompt, such as some direnv configurations, may not run.

The script normally writes its completion file before exiting. If the shell or the agent fails first, tmux can remove the pane before the watcher reads its output. Retaining a dead pane without detecting its dead state creates the opposite problem: the watcher can wait forever. Enabling retention from inside the script cannot cover a startup failure that prevents the script from running.

## Verification before shipping

- Exercise fresh Pi and Claude launches, resume, live steering, and nested spawns in both the root window and overflow windows. Check the working directory, startup environment, and layout after exit.
- Check normal completion, a missing completion file with a screen marker, an immediate startup failure, and a manually killed pane. Each must reach a terminal result without losing available diagnostics or leaving stale panes.
- Verify that direct launches stay out of zsh history with `HIST_IGNORE_SPACE` off. Verify that custom tmux commands and other shells still use the typed path and honor `PI_SUBAGENT_SHELL_READY_DELAY_MS`.
