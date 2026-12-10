---
description: Review the current work for standards, architecture, bugs, and security, verify the findings adversarially, then offer a fix loop
argument-hint: "[base-ref] [focus]"
---

Run a code review of the current work using the `reviewer`, `bug-reviewer`, and `adversarial-reviewer` subagents. This is review only: do not edit, stage, commit, or push until I approve fixes.

Arguments: `$@` (optional: a base ref first, then a focus area).

1. Resolve the scope.
   - Repo root, current branch, and `git status --short`.
   - Base: the base ref argument if given; else the open PR's base (`gh pr view --json baseRefName`); else `origin/HEAD`; else `origin/main` or `main`. For a remote base, run `git fetch origin <branch>` first; if that fails, continue with the local ref and say the base may be stale.
   - The diff is `git diff <base>...HEAD` plus uncommitted changes (`git diff HEAD`) plus untracked files (`git ls-files --others --exclude-standard`). If the branch has no commits beyond the base, review only the uncommitted and untracked changes.
   - Collect the changed file list and `git diff --stat`. If nothing changed, say so and stop.
2. Spawn `reviewer` and `bug-reviewer` in the same turn. Give both the repo root, the base, the exact diff commands, the changed file list (marking untracked files, which they should read whole), and the focus if given.
3. Collect all findings (`S…` from `reviewer`, `B…` from `bug-reviewer`). If there are none, report "No findings" with the standards applied and the checks run, then stop. Otherwise spawn `adversarial-reviewer` with only the repo root and the findings verbatim. Do not pass the branch, base, diff, task, intent, or anything else about the change.
4. Report:
   - Confirmed findings as a numbered list, highest severity first: severity, `file:line`, problem, fix.
   - Uncertain findings: one line each with what would settle it.
   - Rejected findings: one line each with the reason.
   - Lint rule proposals (`L…` from `reviewer`): numbered on after the findings, one line each with the linter, config file, rule, and any new dependency. Drop proposals whose finding was rejected.
   - End with: "Reply `go` to fix all confirmed findings, or `fix 1, 3` for a subset. Lint proposals are applied only when you list their numbers."
5. Fix loop, only after I reply `go` or `fix …`:
   - Snapshot the working tree before fixing: `git stash create` (use `HEAD` if it prints nothing).
   - Spawn one `worker-opus` with the repo root and the selected confirmed findings and lint proposals verbatim. Tell it to fix only those, add no tests unless a finding asks for one, and not commit. For each lint proposal, it follows the `lint-guardrails` skill (in the same skills folder as its other skills) to add and test the rule, and reports the existing violation count. Selecting a proposal that needs a new dependency approves that dependency.
   - Run steps 2 to 4 again on the fix only: the diff is `git diff <snapshot>` plus every untracked file, read whole, because the snapshot does not capture untracked files. New confirmed findings go to the next round automatically.
   - Stop after 3 fix rounds or when no confirmed findings remain. Report what was fixed in each round, what is still open, and the final `git diff --stat`. Never commit.
