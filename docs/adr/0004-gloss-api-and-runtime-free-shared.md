# Isolate GlossApi contract in runtime-free src/shared

`src/core` runs inside Zotero's plugin sandbox (bundled as an IIFE), while `src/web` runs as Preact UIs inside separate iframes/dialogs. All cross-boundary calls flow through the typed `GlossApi` contract in `src/shared/protocol.ts`, using `import type` references that erase completely at build time, and `src/shared/` is prohibited from importing Zotero runtime globals or sandbox-only modules.

## Considered Options

- **Allow `src/web` to call untyped `Zotero.Gloss` methods directly**: rejected because contract drift between sandbox and UI builds only surfaces at runtime inside Zotero.
- **Share core runtime modules directly with `src/web`**: rejected because iframe bundles do not execute in the sandbox context and would pull in Zotero-only dependencies.

## Consequences

- Pure shared logic (`reading-colors.ts`, `question.ts`, `markdown.ts`, `note-format.ts`) stays directly unit-testable under `node --test` without mocking Zotero.
- Adding a new core capability exposed to the UI requires updating `src/shared/protocol.ts` first, keeping both build targets aligned.
