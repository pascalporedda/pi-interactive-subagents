# Language-Specific Security Quirks

> **Important:** The examples below are illustrative starting points, not exhaustive. When reviewing code, think like a senior security researcher: consider the language's memory model, type system, standard library pitfalls, ecosystem-specific attack vectors, and historical CVE patterns. Each language has deeper quirks beyond what's listed here.

Different languages have unique security pitfalls. This file my most used languages. **Go deeper for the specific language you're working in.**

## Contents

- [JavaScript / TypeScript](#javascript--typescript)
- [Rust](#rust)
- [Shell (Bash)](#shell-bash)
- [Lua](#lua)
- [SQL (All Dialects)](#sql-all-dialects)

---

### JavaScript / TypeScript

**Main Risks:** Prototype pollution, XSS, eval injection

```javascript
// UNSAFE: Prototype pollution
Object.assign(target, userInput);
// SAFE: Use null prototype or validate keys
Object.assign(Object.create(null), validated);

// UNSAFE: eval injection
eval(userCode);
// SAFE: Never use eval with user input
```

**Watch for:** `eval()`, `innerHTML`, `document.write()`, prototype chain manipulation, `__proto__`

---

### Rust

**Main Risks:** Unsafe blocks, FFI boundary issues, integer overflow in release

```rust
// CAUTION: Unsafe bypasses safety
unsafe { ptr::read(user_ptr) }

// CAUTION: Release integer overflow
let x: u8 = 255;
let y = x + 1; // Wraps to 0 in release!
// SAFE: Use checked arithmetic
let y = x.checked_add(1).unwrap_or(255);
```

**Watch for:** `unsafe` blocks, FFI calls, integer overflow in release builds, `.unwrap()` on untrusted input

---

### Shell (Bash)

**Main Risks:** Command injection, word splitting, globbing

```bash
# UNSAFE: Unquoted variables
rm $user_file
# SAFE: Always quote
rm "$user_file"

# UNSAFE: eval
eval "$user_command"
# SAFE: Never eval user input
```

**Watch for:** Unquoted variables, `eval`, backticks, `$(...)` with user input, missing `set -euo pipefail`

---

### Lua

**Main Risks:** Sandbox escape, loadstring injection

```lua
-- UNSAFE: Code injection
loadstring(user_code)()
-- SAFE: Use sandboxed environment with restricted functions
```

**Watch for:** `loadstring`, `loadfile`, `dofile`, `os.execute`, `io` library, debug library

---

### SQL (All Dialects)

**Main Risks:** Injection, privilege escalation, data exfiltration

```sql
-- UNSAFE: String concatenation
"SELECT * FROM users WHERE id = " + userId

-- SAFE: Parameterized query (language-specific)
-- Use prepared statements in ALL cases
```

**Watch for:** Dynamic SQL, `EXECUTE IMMEDIATE`, stored procedures with dynamic queries, privilege grants
