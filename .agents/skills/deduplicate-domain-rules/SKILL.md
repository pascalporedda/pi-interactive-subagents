---
name: deduplicate-domain-rules
description: Find and consolidate duplicated domain rules and their representations (parsing, normalization, validation, guards, value catalogs, enums, design tokens) while preserving behavior, then propose lint rules that stop new copies. Use before adding a parser, normalizer, validator, type guard, utility, or list of allowed values; when reviewing a diff for reinvented helpers; or when the same rule repeats across input paths, services, or consumers, in any language.
---

# Deduplicate domain rules

A domain rule is a decision the code makes about data: how it is parsed, normalized, or validated, and which values exist. Each rule needs one owner. Agents copy whatever they find nearby, so every extra copy breeds more.

## Language references

Read the reference matching the files you work on. They hold examples and linter rules.

- `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.vue`, `.svelte`: [TypeScript](references/typescript.md).
- `.rs`: [Rust](references/rust.md).
- `.css`, `.scss`, and style blocks: [CSS](references/css.md).
- Other languages: apply the steps below.

## 1. Find the owner first

Before writing a helper, parser, guard, list of values, or token, and before reviewing one:

- Search by name and synonyms, such as `isRecord`, `isPlainObject`, `isObject`; `sleep`, `wait`, `delay`; `parse*`, `normalize*`, `format*`, `to*`.
- Search by shape: the core expression of the new code (`typeof .* === "object"`, `split\(","\)`, `setTimeout`) and the literal values of a new list or style.
- Look in shared places: `lib/`, `utils/`, `shared/`, `common/`, `domain/`, `contracts/`, workspace packages, design tokens, and installed dependencies.
- Use the owner when it fits, and cite it with `file:line`.

## 2. Prove it is the same rule

Two pieces of code are one rule only if they accept the same inputs, produce the same output, and fail the same way: errors, status codes, headers, messages, ordering, nulls, blanks, and limits.

- Same rule: replace the copy with the owner.
- Similar code with different behavior: keep both. In a review, say what differs.
- The owner almost fits: do not add options, flags, or callbacks to shared code for one caller. Solve it at the caller, or ask before widening the owner.

## 3. Common shapes

- A copied helper next to an existing one.
- One concept stored several ways: a constant list, a type union, a database constraint, and an inline `includes` check. Keep one owner and derive the rest from it.
- A mode flag threaded into a shared function, such as `normalize(value, strict)`. Split it into a policy-free core plus thin policy wrappers, or move validation to the boundary.
- Normalization repeated per input path. Share it across equivalent paths and validate afterward.
- A value parsed again after the boundary already parsed it. Parse once and pass the result.
- Raw values that copy a design token or named constant.

## 4. Change safely

- Keep domain constraints with their owners. Extract only genuinely shared mechanics into small helpers.
- Separate normalization for input convenience from validation for correctness. Preserve meaningful explicit input.
- Preserve acceptance, output, blanks, nulls, limits, ordering, errors, error ownership, localization, and internal-error exposure unless a behavior change is authorized.
- Remove superseded copies and dead helpers. Build no generic framework and do no unrelated cleanup.
- Verify acceptance, normalized output, and error behavior with the repository's checks. Report behavior changes and verification limits, and stop when the agreed duplication is resolved.

## 5. Lock it in with a linter

- Find the repository's deterministic linters and how they run (package scripts, CI): `.oxlintrc.json`, `oxlint.config.ts`, `biome.json`, `.stylelintrc*`, `stylelint.config.*`, `clippy.toml`, `[lints.clippy]` in `Cargo.toml`, `.swiftlint.yml`, `[tool.ruff]`, `eslint.config.*`. Check which rules their presets already enable.
- Do not report what an enabled rule already catches. Report it only if the linter does not run on these files.
- Propose a rule that bans the old path and names the replacement in its message: "Use `isRecord` from `src/lib/guards.ts`", never just "disallowed".
- Prefer the fast linter already in the repo. When there is none, propose oxlint for JS/TS and stylelint for CSS. Do not propose ESLint unless the repo already uses it and no faster rule exists.
- Prefer native rules (restricted imports, globals, properties, types) over plugin rules. Use a plugin rule only for a syntax pattern no native rule covers.
- Swift: SwiftLint `custom_rules` with `regex` and `message`. Python: Ruff `TID251` with `flake8-tidy-imports.banned-api` and `msg`.
- Name bans catch known APIs, not copied logic. Propose a clone detector such as jscpd only when copy-paste keeps recurring.
- Proposing is the default. Add a rule only when the user approves or the task asks for it, and ask before adding any linter dependency. Before a rule blocks, run it on one banned and one allowed example, including the owner's own file.

## Reviewing

- Review only duplication the diff adds or extends. Older duplication elsewhere is out of scope unless the diff copies it.
- Cite the new copy and the owner with `file:line`, and state which section 2 checks match. Similar code that behaves differently is not a finding.
- List proposed lint rules separately from findings, each with the linter, the config file, the rule, and its message.
