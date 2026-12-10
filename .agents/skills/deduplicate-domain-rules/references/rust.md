# Rust domain rules

Examples show decisions, not permission to change behavior or add dependencies.

## One enum owns the values

Bad: the permission list lives in an enum, a string slice, and a database `CHECK` constraint.

```rust
pub enum Permission { Read, Write, Admin }
pub const PERMISSIONS: &[&str] = &["read", "write", "admin"];
// migration: CHECK (permission IN ('read', 'write', 'admin'))
```

Good: the enum is the owner. Strings are parsed at the boundary, and other representations are derived from the enum.

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission { Read, Write, Admin }
```

Keep a database constraint only when the repository's guidelines ask for one, and then generate or test it against the enum.

## Parse once with a newtype at the boundary

Bad: every handler repeats the same parse.

```rust
let user_id = Uuid::parse_str(&headers["x-user-id"]).map_err(|_| ApiError::BadRequest)?;
```

Good: one extractor owns the rule, and handlers take the typed value.

```rust
pub struct UserId(Uuid);

impl<S: Send + Sync> FromRequestParts<S> for UserId {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        let raw = parts.headers.get("x-user-id").ok_or(ApiError::BadRequest)?;
        let id = raw.to_str().ok().and_then(|s| Uuid::parse_str(s).ok()).ok_or(ApiError::BadRequest)?;
        Ok(UserId(id))
    }
}
```

Keep the existing rejection status and body when consolidating.

## Mode flags

Replace `fn normalize(input: &str, strict: bool)` with a policy-free `normalize` and separate validating constructors, such as `TryFrom<&str>`, for the paths that need validation.

## Enforce with Clippy

Ban the old path in `clippy.toml` and set the lints to `deny` under `[lints.clippy]` in `Cargo.toml`:

```toml
disallowed-methods = [
  { path = "uuid::Uuid::parse_str", reason = "Take the UserId extractor from crate::auth.", replacement = "crate::auth::UserId" },
]
disallowed-types = [
  { path = "crate::legacy::Perm", reason = "Use crate::auth::Permission.", replacement = "crate::auth::Permission" },
]
```

```toml
[lints.clippy]
disallowed_methods = "deny"
disallowed_types = "deny"
```

Allow the owner itself with `#[allow(clippy::disallowed_methods)]` on the one function that must call the banned path.

Docs: https://doc.rust-lang.org/clippy/lint_configuration.html#disallowed-methods
