# Module boundaries, read-only Outline, and retirement of overlapping layers

Gloss separates its codebase into two foundations (`platform`, `runtime`) and focused business modules (`pdf`, `outline`, `annotation`, `selection`, `sessions`, `memory`, `integrations`, `chat`, `settings`) with strict one-way dependencies. To eliminate cross-module coupling and brittle host hacks, Gloss retires SDT reading-mode enhancements, Outline-to-annotation batch import, Outline audit/reading cards, right-docked/floating Outline positioning, automatic session conclusion summaries, and direct annotation writes that bypass `annotation` guards.

> Status: Accepted target architecture (tracked by the repository-wide structural refactor spec; implementation migrates incrementally).

## Target Boundaries

- **Foundations**:
  - `platform` (`src/core/platform` + `src/shared`): plugin lifecycle, `extensions.gloss.*` config, global context/events, SQLite connection and shared `kv` store (extracted from `store.ts`), Zotero reader lookup/page navigation (including `go_to_page`), shared icons/host UI shells, `GlossApi` contract, and single-source thinking-level definitions.
  - `runtime` (`src/core/runtime`): model catalog/invocation, unified `EngineSession` (`pi` and local CLIs), and the **inbound** local MCP bridge (`bridge.ts` / `protocol.ts`) exposed solely to CLI agents.
- **Business Modules**:
  - `pdf`: the sole channel for **raw PDF information** (text extraction, heading detection, in-paper search, optional MinerU parsing cache, page/region rendering). Excludes annotation reads, AI Outline, and session counts (`paper_overview` only returns raw PDF data).
  - `outline`: strictly **read-only** AI structure tree and PDF underline overlay fixed in Zotero's native left sidebar (reinforcing ADR-0003). Retains only minimal navigation jump into Zotero's native reading mode.
  - `annotation`: single entry point for reading, searching, creating, editing, soft-deleting, and auditing Zotero annotations (absorbs `getAnnotations`, `resolveAnnotation`, `get_annotations`, and `search_annotations`, plus `reading-colors` and `note-format` rules).
  - `selection`: reader-side interactive entrypoints (selection toolbar, inline annotation editor, quick card, and **PDF-only** region capture) depending one-way on `annotation`, `sessions`, `pdf`, and `runtime`.
  - `sessions`: chat session CRUD (`sessions`/`messages` tables only), runtime streaming orchestration, single empty-session reuse, automatic session titling, cross-paper listing/bulk delete/Markdown export. Calls `memory` one-way to trigger distillation.
  - `memory`: isolated per-paper Markdown memory (`gloss/memory/<itemKey>.md`), `memory_read`/`memory_write`, and background distillation (ADR-0011).
  - `integrations`: thin tool registry (`buildTools`, duplicate-name rejection) plus three independent sub-domains: `library` (`library_search`), `web` (web/academic search + **outbound** HTTP/SSE MCP client `web-client.ts` with built-in fallback), and `local` (default-off allowlisted `pi` file/command tools).
  - `chat`: chat sidebar UI, read-only `正文`/`批注` tabs, and layered system-prompt assembly referencing module-owned rules.
  - `settings`: thin settings shell organizing independent per-module section components into 6 user-facing groups without changing `extensions.gloss.*` keys.

## Retirements

- **SDT reading-mode enhancements**: `reading-role.ts`, `sdt-reading.ts`, `sdt-formulas.ts`, `sdt-lightbox.ts`, `sdt-nav-patch.ts`, `sdt-regions.ts`, `captureSdtRegion`, redundant SDT geometry, and `readingStyle`/`Size`/`Leading`/`Spacing`/`Width` settings. Rely on Zotero's native reading mode instead; keep only minimal Outline-to-reading-mode jump lookup.
- **Outline-to-annotation import**: `outline-import.ts` is removed so `outline` performs zero Zotero annotation writes.
- **Outline right-docking/floating mode**: `outlineSide`, `outlineX`, `outlineY` docking/drag code is removed; Outline stays fixed in the native left sidebar.
- **Outline audit/reading cards**: `surveyAudit`, `readingList`, and `readingCheck` are removed from prompts, schemas, exports, and sidebar rendering (superseding that portion of ADR-0010; cached legacy fields are ignored without migration).
- **Automatic session conclusion summaries**: `autoConclusion` and summary generation in `conclusion.ts` are retired (only automatic session titling remains); durable reading takeaways live solely in per-paper `Memory` (ADR-0011).
- **Direct annotation mutations outside `annotation`**: `ReadingAccess` is split into `pdf` reads and `annotation` operations, eliminating direct `saveTx()` and permanent `erase()` calls that bypass ADR-0005 soft-delete and guards (changing permanent deletion behavior requires human review).

## Considered Options

- **Keep SDT reading-mode enhancements as a separate module**: rejected because maintaining brittle DOM hacks against Zotero's evolving reflow reader carries high maintenance cost for limited gain.
- **Keep `paper_overview` aggregating Outline, annotations, and sessions inside `pdf`**: rejected because mixing derived workspace state into the raw PDF channel blurs ownership and blocks clean module boundaries.
- **Keep both `autoConclusion` summaries and per-paper `Memory`**: rejected because maintaining two overlapping distillation pipelines confuses users and duplicates LLM cost.
- **Keep Selection and Annotation merged**: rejected because `annotation` is a strict data/safety core while `selection` is a reader UI orchestrator; splitting enforces a one-way `selection → annotation` dependency.

## Consequences

- `src/core` business modules must not depend on UI modules, and cross-module tool descriptions stay co-located with their owning modules rather than centralized in a shared descriptions file.
- `docs/architecture.md` tracks the current layout alongside a link to this target architecture until the refactoring PRs finish moving files.
- `GLOSSARY.md` reflects the simplified read-only `Outline` definition; ADR-0010 notes the superseded Outline cards and import behavior.
