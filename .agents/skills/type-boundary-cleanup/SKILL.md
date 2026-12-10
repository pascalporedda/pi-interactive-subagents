---
name: type-boundary-cleanup
description: Simplify redundant runtime checks, unsafe assertions, silent fallbacks, and duplicated or misleading types by tracing actual producer guarantees, then propose lint rules that keep them out. Use when writing or reviewing code that consumes values from another module; when adding a guard, cast, fallback, or type; or when a type restates a shape that a schema, generated client, model, or value list already defines, in any programming language.
---

# Type boundary cleanup

Make types reflect real guarantees and come from one owner. Remove redundant checks, not useful validation.

## Language references

Before reviewing or changing boundary code, read the reference matching the files you are working with:

- `.ts`, `.tsx`, `.mts`, `.cts`, and TypeScript declarations: [TypeScript](references/typescript.md).
- `.rs`: [Rust](references/rust.md).
- `.swift`: [Swift](references/swift.md).
- For work spanning multiple listed languages, read each relevant reference. For other languages, apply the principles below without assuming a listed language's guarantees.

Examples illustrate decisions, not permission to change existing behavior or introduce dependencies.

## Trusted and external values

- Trusted: values defined in the repository (constants, checked-in config, catalogs), values from the repository's own validating parsers, and values whose type the language enforces. Do not revalidate them.
- External: anything crossing a process or trust boundary, such as request bodies, CLI arguments, environment variables, user files, third-party responses, and storage written by other systems or older versions. Validate it once where it enters.

## Principles

- Trace values through producers and consumers to the real runtime boundary. A declared type alone is not proof: distinguish validated input, enforced language guarantees, documented library contracts, generated data, and unchecked assertions.
- Use trusted typed values directly when their guarantees make a check redundant. Retain real defaults for optional values and business constraints.
- A fallback for a value the producer guarantees hides a broken invariant: `?? 1`, clamping, `|| []`, or a default branch for an impossible state. Remove it, or fail loudly when the guarantee can break at runtime. Treat only expected absence, such as `ENOENT` or an intentionally empty state, as missing.
- Keep useful narrowing or validation for external input, unknown data, genuine alternatives, and optional values. Use existing tools; a small guard can be enough.
- Replace assertions that overstate guarantees with honest types or validation at the actual boundary. Partial validation does not establish a complete contract.
- Derive types from their owner instead of restating them: the schema, generated client, ORM model, or value list. Hand-written copies drift. Keep a separate type only where the contracts really differ, such as a public API versus storage, and convert at that seam.
- Improve producer typing where practical. Retain a narrow, justified framework or interoperability seam when replacing it would add unnecessary machinery.
- Prefer ordinary lookup or membership operations over casts used only to force a value into a known collection's type.
- Preserve intentionally different guarantees between producers and consumers; strict internal output and tolerant external input need not share identical contracts.
- Preserve observable behavior, including absent values, zero, empty strings, false, ordering, identity, errors, numeric limits, and access rules. Changes to genuinely malformed-input behavior require explicit authorization.
- Do not replace every check with a schema, hide redundant checks in helpers, or introduce a generic validation framework.
- Verify affected behavior and run repository-required checks. Base regression claims on what real producers can emit, and report verification limits. For broad audits, rescan the agreed scope before claiming completion.

## Lock it in with a linter

- Find the repository's deterministic linters and how they run (package scripts, CI): oxlint, Biome, Clippy, SwiftLint, Ruff, or ESLint. Check which rules their presets already enable, and do not report what an enabled rule catches.
- Propose rules that catch the class of mistake you fixed, with a message naming the replacement when the linter supports one. The language references list candidate rules.
- Prefer the fast linter already in the repo, and native rules over plugins. When a JS/TS repo has no linter, propose oxlint. Do not propose ESLint unless the repo already uses it and no faster rule exists.
- Proposing is the default. Add a rule only when the user approves or the task asks for it, and ask before adding any linter dependency, including type-aware backends. Before a rule blocks, run it on the affected files and report how many existing violations it finds.

## Reviewing

- A finding about a redundant check, cast, or fallback cites the producer guarantee with `file:line`. A finding about a missing check shows that the value comes from outside.
- A finding about a restated type cites the owner it should derive from.
- List proposed lint rules separately from findings, each with the linter, the config file, the rule, and its options.
