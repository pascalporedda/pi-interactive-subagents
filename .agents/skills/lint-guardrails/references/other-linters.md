# Clippy, SwiftLint, Ruff, and clone detection

## Rust: Clippy

`disallowed-methods`, `disallowed-types`, and `disallowed-macros` in `clippy.toml` take a fully qualified `path`, an optional `reason`, and an optional `replacement`. Make them errors in `Cargo.toml`.

```toml
# clippy.toml
disallowed-methods = [
  { path = "std::fs::read_to_string", reason = "Use the file manager.", replacement = "crate::files::read_text" },
]
disallowed-types = [
  { path = "crate::api::UserDto", reason = "Use the domain type.", replacement = "crate::domain::User" },
]
disallowed-macros = [
  { path = "std::println", reason = "Use the app logger.", replacement = "tracing::info" },
]
```

```toml
# Cargo.toml
[lints.clippy]
disallowed_methods = "deny"
disallowed_types = "deny"
disallowed_macros = "deny"
```

Allow the owner with `#[allow(clippy::disallowed_methods)]` on the one function that must call the banned path.

Boundary lints worth proposing after a type-boundary cleanup: `as_conversions`, `cast_possible_truncation`, `unwrap_used`. Run them first and report the count.

Docs: https://doc.rust-lang.org/clippy/lint_configuration.html#disallowed-methods, https://doc.rust-lang.org/clippy/configuration.html

## Swift: SwiftLint

`custom_rules` take a `regex`, a `message`, and a `severity`, plus optional syntax-kind filters (`match_kinds`, `excluded_match_kinds`) to skip comments and strings. They match text, not symbols.

```yaml
custom_rules:
  no_legacy_file_manager:
    regex: '\bLegacyFileManager\b'
    match_kinds: [identifier, typeidentifier]
    message: 'Use AppFileManager from Core/AppFileManager.swift.'
    severity: error
```

`force_cast` and `force_try` are on by default; `force_unwrapping` is opt-in.

Docs: https://realm.github.io/SwiftLint/custom_rules.html

## Python: Ruff

Enable `TID251` and give each banned module or member a message. `extend-select` keeps the existing selection.

```toml
[tool.ruff.lint]
extend-select = ["TID251"]

[tool.ruff.lint.flake8-tidy-imports.banned-api]
"legacy.files.read_text".msg = "Use app.files.read_text instead."
"requests".msg = "Use app.http.client instead."
```

Docs: https://docs.astral.sh/ruff/rules/banned-api/

## Clone detection

Lint rules ban known names and shapes. Copied logic under new names needs a clone detector.

- jscpd v5: fast token scan with a Rust engine, optional identifier and literal normalization, many languages including CSS, and a baseline mode that fails only on new clones. Config `.jscpd.json`, such as `{ "minTokens": 70, "minLines": 5, "exitCode": 1 }`, then `jscpd src`.
- PMD CPD is an alternative with TypeScript support.
- Neither oxlint nor Biome has a project-wide clone detector.

Propose a clone detector only when copy-paste keeps recurring, start with the baseline so old clones do not block, and treat it as a new dependency.

Docs: https://jscpd.dev/reference/config-file, https://docs.pmd-code.org/latest/pmd_userdocs_cpd.html
