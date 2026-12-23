# Embed Outline in Zotero's native left sidebar and create containers in-place

Rather than floating a standalone gutter panel over the PDF reader, Gloss embeds the Outline view into Zotero's native left sidebar (`src/core/ui/outline/`). Containers for the Outline tree MUST be created in-place using the sidebar iframe's own `document` rather than created in the main window and moved across documents, and the outline UI is split across focused deep modules (`reader-view.ts`, `overlay.ts`, `tree-view.ts`).

## Considered Options

- **Keep a custom floating/injected gutter panel**: rejected because it clashes with Zotero's native sidebar toggle and third-party reader plugins such as Jasminum.
- **Create DOM nodes in the parent window and reparent them into the sidebar iframe**: rejected because moving nodes across Firefox/Zotero docgroups triggers a cross-docgroup `SecurityError`.

## Consequences

- Any future refactor of `src/core/ui/outline/` must construct sidebar DOM nodes from the sidebar document itself to avoid reintroducing `SecurityError`.
- Native sidebar layout and dark-mode variables are shared with Zotero's chrome, requiring Linux `Xvfb` GUI smoke verification on reader/sidebar changes.
