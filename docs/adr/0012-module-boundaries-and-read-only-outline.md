# Module boundaries and read-only Outline

Gloss separates its codebase into two foundations (`platform`, `runtime`) and focused business modules (`pdf`, `outline`, `annotation`, `selection`, `sessions`, `memory`, `integrations`, `chat`, `settings`) with strict one-way dependencies, keeping Outline read-only in Zotero's native left sidebar and routing all Zotero annotation mutations through `annotation`.

> Status: Implemented.

## Scope

This ADR defines the module ownership boundaries, dependency rules, and type-safety baseline across `src/`, `test/`, and `typings/`.

## Module Boundaries

- **Foundations**:
  - `platform` (`src/core/platform` + `src/shared`): plugin lifecycle, `extensions.gloss.*` configuration, global context and events, SQLite connection and shared `kv` store, Zotero reader lookup and page navigation (including `go_to_page`), shared icons and host UI shells, the runtime-free `GlossApi` contract, and single-source thinking-level definitions.
  - `runtime` (`src/core/runtime`): model catalog and invocation, unified `EngineSession` (`pi` and local CLIs), and the **inbound** local MCP bridge (`bridge.ts` and `protocol.ts`) exposed solely to CLI agents.
- **Business Modules**:
  - `pdf` (`src/core/pdf`): sole channel for raw PDF content (text extraction, heading detection, in-paper search, optional MinerU parsing cache, page and region rendering). `paper_overview` returns only raw PDF data and excludes annotations, Outline, and session counts.
  - `outline` (`src/core/outline`): strictly read-only AI structure tree and PDF underline overlay fixed in Zotero's native left sidebar (falling back to left docking when native sidebars are unavailable), with minimal structure-tree lookup for jumping into Zotero's native reading mode. Performs zero Zotero annotation writes and contains no audit or reading-check cards.
  - `annotation` (`src/core/annotation`): single entry point for reading, searching, creating, editing, soft-deleting, and auditing Zotero annotations, enforcing ownership guards, five-color semantics, and orthogonal tag rules.
  - `selection` (`src/core/selection`): reader-side interactive entrypoints (selection toolbar, inline annotation editor, quick card, and PDF-only region capture), depending one-way on `annotation`, `sessions` (type-only), `pdf`, and `runtime`.
  - `sessions` (`src/core/sessions`): `sessions` and `messages` SQLite tables, streaming runtime orchestration, single empty-session reuse, automatic session titling, cross-paper session listing/counting/search, batch deletion, and session Markdown export (reusing `platform/ui/save-file.ts`). Triggers `memory` distillation one-way; Outline Markdown export lives in `outline`.
  - `memory` (`src/core/memory`): isolated per-paper Markdown memory (`gloss/memory/<itemKey>.md`; `gloss/memory/<libraryID>/<itemKey>.md` for group libraries), `memory_read` / `memory_write`, and background distillation (ADR-0011).
  - `integrations` (`src/core/integrations`): thin tool registry (`buildTools` with duplicate-name rejection) across `library` (`library_search`), `web` (web/academic search and outbound HTTP/SSE MCP client `web-client.ts` with built-in fallback), and `local` (default-off allowlisted file/command tools).
  - `chat` (`src/web/chat.tsx`, `src/web/reading.tsx`, `src/core/prompts`): chat sidebar UI, read-only `正文` tab, `批注` tab supporting inline comment editing and guarded soft-delete, and layered system-prompt assembly.
  - `settings` (`src/web/settings.tsx`, `src/web/settings/`): thin settings shell grouping 11 independent per-module section components into 6 tabs over `extensions.gloss.*` preferences.

## Considered Options

- **Maintain custom enhancements over Zotero's reflow reading mode**: rejected because brittle DOM coupling against Zotero's evolving native reading mode adds maintenance cost for limited benefit; Gloss relies on Zotero's native reading mode and keeps only minimal Outline jump lookup.
- **Allow Outline to write Zotero annotations, dock on the right/float, or generate audit/check cards**: rejected to keep Outline focused as a lightweight, read-only navigation aid anchored in the native left sidebar.
- **Aggregate Outline, annotations, and sessions inside `pdf`**: rejected because mixing derived workspace state into the raw PDF channel blurs module ownership.
- **Run automatic session conclusion summaries alongside per-paper `Memory`**: rejected to avoid duplicate distillation pipelines and redundant LLM cost; durable takeaways live solely in `Memory`.
- **Keep `selection` and `annotation` merged or permit direct annotation writes outside `annotation`**: rejected because `annotation` is the safety boundary for ownership guards and soft-delete, while `selection` is a reader UI orchestrator.

## Consequences

- `src/core` business modules do not depend on UI modules, `outline` performs zero Zotero annotation writes, and tool descriptions stay co-located with their owning modules.
- All annotation creation, comment edits, and soft-deletes pass through `annotation` guards without bypassing them with direct `saveTx()` or permanent `erase()` calls.
- TypeScript strict mode, Biome (`noExplicitAny: "error"`), and `scripts/check-standards.mjs` keep `src/`, `test/`, `typings/`, and `scripts/*.d.mts` at zero explicit `any`.
- `docs/architecture.md` and `GLOSSARY.md` document these boundaries as the current baseline.
