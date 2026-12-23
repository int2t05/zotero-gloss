# In-house UI primitives and design tokens without a component library

Gloss aligns visually with Zotero's native neutral theme using shared design tokens (`addon/content/tokens.css`, `ui.css`) and a small set of in-house Preact primitives in `src/web/ui/` (`Button`, `IconButton`, `Chip`, `Dropdown`, `Icon`, `Menu`, `MenuItem`, `Notice`, `Toast`), rather than adopting a third-party UI component library. Usage constraints are enforced mechanically by `scripts/check-standards.mjs`.

## Considered Options

- **Adopt a third-party React/Preact component library**: rejected due to bundle overhead inside Zotero iframes, styling friction with Zotero's native light/dark chrome, and weak alignment with `.gl-*` / `--gl-*` tokens.
- **Keep ad-hoc styles and raw native controls per view**: rejected after inconsistent `<select>` and menu styling accumulated across `chat`, `settings`, and `quick` views.

## Consequences

- New UI views should reuse `src/web/ui/` primitives and `--gl-*` tokens instead of introducing raw duplicate controls or one-off CSS variables.
- Standards checks fail fast in `npm run verify` when UI primitive guardrails are violated.
