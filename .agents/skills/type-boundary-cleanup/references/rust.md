# Rust boundary cleanup

Safe Rust enforces concrete types, but a type's domain invariants depend on its constructors and visibility. Deserialization, numeric casts, FFI, and `unsafe` code need particular attention. Do not assume a struct or newtype validates its contents merely because it has a domain name.

## Typed data: do not revalidate its representation

Bad — converts a known integer into text only to check that it is an integer:

```rust
fn render_count(count: u32) -> String {
    let text = count.to_string();
    if text.parse::<u32>().is_ok() {
        text
    } else {
        "0".to_owned()
    }
}
```

Good — rely on the safe typed value:

```rust
fn render_count(count: u32) -> String {
    count.to_string()
}
```

`u32` does not prove a business constraint such as “at most 100”; keep that check if required.

## Unknown input: preserve fallibility

Bad — turns malformed external input into a panic:

```rust
fn read_count(raw: &str) -> u32 {
    raw.parse::<u32>().unwrap()
}
```

Good — represent the actual boundary result:

```rust
fn read_count(raw: &str) -> Result<u32, std::num::ParseIntError> {
    raw.parse()
}
```

Changing an existing panic into an error is a behavior change, not merely a type cleanup. Preserve the application's error mapping when integrating this pattern. Do not replace parse failures with silent defaults unless that fallback is established policy.

## Numeric conversions: distinguish casts from checked conversion

Bad — `as` can truncate rather than validate:

```rust
fn read_port(raw: u32) -> u16 {
    raw as u16
}
```

Good — expose an out-of-range conversion:

```rust
fn read_port(raw: u32) -> Result<u16, std::num::TryFromIntError> {
    u16::try_from(raw)
}
```

Neither version validates whether zero is an acceptable port. Keep domain policy separate. Use checked conversion only when rejecting overflow is intended; replacing deliberate truncation changes behavior.

## Domain types: inspect every construction path

Bad — the name suggests an invariant the public field cannot enforce:

```rust
pub struct NonEmptyName(pub String);
```

Good — when a domain type is warranted, restrict construction:

```rust
pub struct NonEmptyName(String);

impl NonEmptyName {
    pub fn new(value: String) -> Result<Self, &'static str> {
        if value.is_empty() {
            Err("Name must not be empty")
        } else {
            Ok(Self(value))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}
```

This rejects empty strings, not whitespace. Do not add trimming without authorization. Audit other constructors, mutations, and deserialization: a derived deserializer may bypass `new`. Avoid adding newtypes just to relocate a single check.

## Deserialization and optional values

When Serde is already used, prefer typed deserialization to manual field extraction followed by `unwrap`. Typed deserialization establishes field representations, not arbitrary domain invariants. Preserve policies for unknown fields, defaults, missing fields, and null; switching to a derived DTO can change them.

Keep `Option` and `Result` handling when absence or failure is real. Use `match`, `if let`, or existing combinators rather than checking a variant and then unwrapping it. Do not flatten distinct errors or invent defaults to make the types easier.

## Checks that often remain necessary

- Finite, range, and precision checks for floating-point values: `f64` admits `NaN` and infinities.
- Bounds checks for externally supplied indices and membership checks for external keys.
- Authorization and other domain constraints not represented by the type.
- Validation of foreign data before constructing Rust values at FFI or unsafe boundaries. Invalid Rust values can cause undefined behavior; a later guard cannot repair them.

Verify affected behavior and run the project's formatting, checks, and tests. Preserve ownership and borrowing semantics; do not add clones solely to simplify a guard.

## Restated types and silent fallbacks

Do not mirror a struct or enum in another module or crate. Reuse it, or convert at the seam with `From` or `TryFrom` when the contracts really differ. Treat `unwrap_or(default)` on a value the producer guarantees like any other invented value: return an error or keep the original failure behavior.

## Enforce with Clippy

Candidate lints for `[lints.clippy]` in `Cargo.toml`. Run them first and report the count of existing violations:

```toml
[lints.clippy]
as_conversions = "warn"
cast_possible_truncation = "warn"
unwrap_used = "warn"
disallowed_types = "deny"
```

Pair `disallowed_types` with `clippy.toml` to ban a restated type: `disallowed-types = [{ path = "crate::api::UserDto", reason = "Use crate::domain::User.", replacement = "crate::domain::User" }]`.

Docs: https://doc.rust-lang.org/clippy/lint_configuration.html
