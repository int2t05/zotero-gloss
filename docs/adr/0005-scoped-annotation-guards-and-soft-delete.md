# Scoped annotation guards and soft-delete for AI writes

AI annotation tools are restricted to modifying or soft-deleting editable, non-external annotations belonging to the current paper or attachment, enforced via pure guard functions (`assertEditablePaperAnnotation` and formerly `parseAnnotationViewport` in `src/core/tools/annotation-guard.ts`). Session KV keys, atomic conclusion writes, and annotation write contracts are centralized in `src/core/store.ts` and `src/core/annotate.ts`.

## Considered Options

- **Allow hard deletion of annotations**: rejected because an unintended AI tool call would permanently destroy user notes and highlights in Zotero.
- **Trust the annotation key passed by the model without ownership checks**: rejected because the model could accidentally mutate or jump to annotations from unrelated papers or external read-only PDFs.

## Consequences

- Soft-deletion is intentional and must not be changed to permanent deletion without explicit user-facing safety guarantees.
- Guard logic lives in pure functions independent of Zotero, allowing deterministic unit testing of ownership and viewport validation.

> Note: `parseAnnotationViewport` was retired when `view_page_image` decoupled from annotations under [ADR-0012](./0012-module-boundaries-and-read-only-outline.md).
