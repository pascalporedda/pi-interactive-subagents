# Swift boundary cleanup

Swift enforces concrete types in ordinary safe code. Domain invariants still depend on construction and mutation. Trace `Any`, decoded data, Objective-C/C imports, pointers, and unchecked concurrency promises before trusting them. A type name or protocol conformance alone is not proof of validation.

## Typed values and optionals

Use concrete typed values directly; an `[String]` does not need an element-type check. Keep business constraints such as nonempty names. Bind an optional once instead of checking for nil and then force-unwrapping it.

Bad — repeats optional access:

```swift
func displayName(_ name: String?) -> String {
    if name != nil {
        return name!
    }
    return "Unknown"
}
```

Good — preserves the nil fallback and empty strings:

```swift
func displayName(_ name: String?) -> String {
    name ?? "Unknown"
}
```

Use `if let` or `guard let` when the value is needed for several operations. A local binding also avoids repeated reads of a computed or mutable property; check whether changing the number of reads affects behavior. Keep genuine absence, weak-reference lifetimes, and optional dictionary lookups. Do not replace nil with an invented empty value or use `compactMap` to silently discard invalid entries.

See [optionals and optional binding](https://docs.swift.org/swift-book/LanguageGuide/TheBasics.html).

## Casts and erased input

`as` for an upcast or supported bridge is not equivalent to the forced downcast `as!`. At a genuinely dynamic boundary, use `as?` and preserve the established failure path. For code that already tests and then casts the same stable value:

Bad:

```swift
func name(from value: Any) -> String? {
    if value is String {
        return value as! String
    }
    return nil
}
```

Good:

```swift
func name(from value: Any) -> String? {
    value as? String
}
```

Validating a dictionary field establishes only that field's contract. Foundation bridging can affect accepted values; verify real imported inputs before changing cast targets. Prefer better producer signatures to repeatedly downcasting internal values. Retain narrow framework seams when removing them requires extra machinery.

Replacing an unconditional `as!`, `!`, or `try!` with a fallback changes failure behavior. Do not silently turn a trap or thrown error into nil, success, or a default. `try?` deliberately discards error details; use it only when that is the intended policy.

See [Swift casting semantics](https://github.com/swiftlang/swift/blob/main/docs/DynamicCasting.md).

## Decoding and domain construction

Use existing `Decodable` models when they describe the external contract. Successful decoding proves what the decoder and `init(from:)` enforce, not arbitrary domain validity. Synthesized decoding does not call an unrelated validating initializer. Audit decoding, other initializers, and mutable properties before removing downstream checks; use a custom decoder that applies the same invariant only when that invariant is actually required.

Preserve missing-key, null, unknown-field, and decoding-error policies. `decodeIfPresent` returns nil for missing or null values but still throws for incompatible types. Use `contains` and `decodeNil` when those states must remain distinct. Do not assume stored-property defaults define missing-key behavior; inspect the actual synthesized or custom decoder. Avoid adding wrappers just to relocate one check.

See [custom Codable implementations](https://developer.apple.com/documentation/foundation/encoding-and-decoding-custom-types) and [decodeIfPresent](https://developer.apple.com/documentation/swift/keyeddecodingcontainer/decodeifpresent(_:forkey:)-1zmt1).

## Numeric and collection boundaries

Integer conversion can trap for an unrepresentable value. When rejection is intended, expose the fallible conversion:

```swift
func port(from raw: Int) -> UInt16? {
    UInt16(exactly: raw)
}
```

This does not decide whether zero is allowed. Preserve deliberate clamping, truncation, rounding, and overflow behavior; `clamping:` and `truncatingIfNeeded:` express different policies. Keep finite/range checks for floating-point values and bounds checks for external indices. A collection's element type does not establish index validity. Prefer ordinary dictionary lookup or set membership over type erasure and casts.

See [integer conversion APIs](https://developer.apple.com/documentation/swift/int/init(clamping:)).

## Concurrency and unsafe seams

Check the project's Swift language mode, isolation settings, and SDK contracts. `@unchecked Sendable` is a programmer promise, not compiler-verified synchronization. Preserve justified existing seams, but do not add `@unchecked Sendable`, `nonisolated(unsafe)`, or unsafe casts just to silence diagnostics. Trace actual isolation and synchronization; actor isolation does not validate payload contents. Treat C pointers and imported nullability as interoperability contracts to inspect, not proof of lifetime or domain validity.

See [Sendable](https://docs.swift.org/latest/documentation/swift/sendable/).

Verify affected nil, empty, malformed, numeric-limit, and error cases with real producer inputs. Build with the repository's language settings and run its required formatter and checks. Do not introduce another formatter or assume this documentation's examples require changing project conventions.

## Restated types and silent fallbacks

Do not mirror a `Codable` model or enum in another module. Reuse it, or map at the seam when the external and internal contracts really differ. A `?? default` on a value the producer guarantees hides a broken invariant: throw, or keep the original trap.

## Enforce with SwiftLint

`force_cast` and `force_try` are on by default; `force_unwrapping` is opt-in. Ban a restated type or an old helper with a custom rule in `.swiftlint.yml`:

```yaml
opt_in_rules:
  - force_unwrapping
custom_rules:
  no_invite_user_dto:
    regex: '\bInviteUserDTO\b'
    message: 'Use User from Models/User.swift.'
    severity: error
```

Custom rules match text, not symbols, so check them against the owner's own file.

Docs: https://realm.github.io/SwiftLint/custom_rules.html
