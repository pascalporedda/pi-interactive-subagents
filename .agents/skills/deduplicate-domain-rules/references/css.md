# CSS domain rules

Design tokens, shared classes, and components are the owners of visual rules.

## Use the token, not its value

Bad: raw values that copy existing tokens, plus a duplicate property and selector.

```css
.invite-button {
  color: #1d4ed8;
  padding: 8px;
  color: #1d4ed8;
}

.invite-button {
  border-radius: 4px;
}
```

Good: tokens, one block, and the existing class reused where it fits.

```css
.invite-button {
  color: var(--color-primary);
  padding: var(--space-2);
  border-radius: 4px;
}
```

Before writing a new class, search for an existing class or component with the same declarations. Prefer applying it over copying its declarations.

## Enforce with stylelint

`stylelint-config-recommended`, and therefore `stylelint-config-standard`, already enables `no-duplicate-selectors`, `declaration-block-no-duplicate-properties`, and `declaration-block-no-duplicate-custom-properties`. Check the preset before proposing them.

For tokens, propose rules with a message that names the token file:

```json
{
  "rules": {
    "color-no-hex": [true, { "message": "Use a color token from styles/tokens.css." }],
    "function-disallowed-list": [["rgb", "rgba", "hsl", "hsla"], { "message": "Use a color token from styles/tokens.css." }],
    "declaration-property-value-disallowed-list": [
      { "/^(margin|padding|gap)/": ["/\\d+px/"] },
      { "message": "Use a spacing token from styles/tokens.css." }
    ]
  }
}
```

Stylelint 18 adds `value-type-custom-property-required-list` (experimental) and `declaration-property-custom-property-allowed-list` to require or restrict custom properties per property. The `stylelint-declaration-strict-value` plugin does the same and needs a new dependency, so ask first.

Exclude the token file itself, for example with an `overrides` entry for `styles/tokens.css`.

Docs: https://stylelint.io/user-guide/rules/, https://stylelint.io/user-guide/configure/#message
