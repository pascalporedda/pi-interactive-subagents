---
name: lint-guardrails
description: Turn a consolidated helper, type, or design token, or a repeated agent mistake, into a deterministic lint rule whose message names the replacement. Covers oxlint, Biome, ESLint, stylelint, Tailwind class names, Clippy, SwiftLint, Ruff, and clone detection. Use after deduplicating code or fixing a boundary pattern, when reviews keep finding the same mistake, or when asked to add rules that stop duplication or unsafe patterns.
---

# Lint guardrails

Setup a lint rule that stops the next copy every time.

## Workflow

1. Fix the codebase pattern first. If there are four ways to do one thing, consolidate to one source of truth / single helper, struct, or design token.
2. Inventory the project available linters: `.oxlintrc.json`, `oxlint.config.ts`, `biome.json`, `.stylelintrc*`, `stylelint.config.*`, `clippy.toml`, `[lints.clippy]` in `Cargo.toml`, `.swiftlint.yml`, `[tool.ruff]`, `eslint.config.*`. Find how they run: package scripts, pre-commit hooks, CI. Read the presets they extend; a rule the preset already enables needs no proposal.
3. Pick the rule in this order: a native rule in a linter the repo already runs, a plugin rule for that linter, then a new linter. When a JS/TS repo has none, propose oxlint; for CSS, stylelint. Do not propose ESLint unless the repo already uses it. In an ESLint repo, add the rule to ESLint, and separately propose oxlint in front of it when lint time is a problem.
4. Have the lint rule write the message for agent. Name the file and symbol to use, such as "Use `isRecord` from `src/lib/guards.ts`." Never just "disallowed".
5. Scope it. Exclude the owner itself and generated code with the linter's overrides.
6. Test before it blocks. One banned example must fail, one allowed example and the owner's file must pass. Then run it on the whole repo and count existing violations. With none, make it an error. With some, fix them in the same change when small and approved. Otherwise, in ESLint, make it an error and record the old violations with bulk suppressions; in other linters, set it to warn and report the count.
7. Add it to the existing lint command. Do not add a CI job unless asked.

## Approval

- Proposing is the default. Add a rule only when the user approves or the task asks for it.
- A new linter, plugin, or type-aware backend is a new dependency: ask first.
- Never disable or weaken existing rules to make a new one pass.

## What rules can catch

- Name bans (imports, globals, properties, types, methods) are precise and cheap. Prefer them.
- Syntax bans (esquery selectors, GritQL, regex) catch shapes such as a hand-written sleep. They match spelling, not resolved symbols, so check aliases and false positives.
- Type-aware rules catch redundant conditions and assertions. They need a type check and usually find many existing violations.
- Copied logic under new names needs a clone detector such as jscpd, not a lint rule. Propose one only when copy-paste keeps recurring.
- Linters only see one file or one block at a time for most duplicate rules. Cross-file duplication still needs a search or a clone detector.

## Proposal format

```md
### L1 stylelint `.stylelintrc.json` (prevents S3: raw colors instead of tokens)

- Rule: config snippet with options and overrides.
- Message: the text the next agent sees.
- Cost: already installed, or the new dependency; existing violations: count, or "not run".
```

## References

- oxlint and Biome: [references/oxlint.md](references/oxlint.md).
- ESLint, typescript-eslint, and ESLint plugins: [references/eslint.md](references/eslint.md).
- stylelint, including Tailwind CSS files: [references/stylelint.md](references/stylelint.md).
- Tailwind class names in templates: [references/tailwind.md](references/tailwind.md).
- Clippy, SwiftLint, Ruff, and clone detection: [references/other-linters.md](references/other-linters.md).

The references were checked against official docs in December 2026. The snippets for oxlint 1.97 (with oxlint-tsgolint 7 on TypeScript 7), stylelint 18.2, ESLint 10.16 with typescript-eslint 8.75, and eslint-plugin-better-tailwindcss 4.12 were run on banned and allowed examples. The Biome, other ESLint plugin, Clippy, SwiftLint, Ruff, and jscpd snippets are checked against docs only. When an option fails, recheck the linked docs before changing approach.
