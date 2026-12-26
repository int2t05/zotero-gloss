# Per-paper Markdown Memory, background distillation, and deep-module Toolsets

Gloss replaces its Zotero child-note writes (`create_zotero_note`), session conclusion summaries (`save_conclusion`), and cross-paper session history reads (`list_sessions` / `read_session`) with a minimal, per-paper Markdown **Memory** file at `~/Zotero/gloss/memory/<itemKey>.md`, maintained asynchronously by a lightweight background distillation sub-agent. Built-in and external capabilities are organized as deep-module **Toolsets** (lean Core tools always enabled + pluggable MCP enhancements for web search/fetch and MinerU PDF parsing), keeping Zotero's own database untouched and reducing per-turn tool schema overhead.

## Considered Options

- **Keep `list_sessions` / `read_session` scoped to a single paper**: rejected because cross-session raw transcript lookup and manual `save_conclusion` add 3 tools and noisy summaries while still failing to distill durable reading state cleanly.
- **Store Memory inside Zotero child notes or a global `GLOBAL.md`**: rejected because child notes pollute the user's Zotero library (and `#117` removes the child-note system), and a single global file risks cross-paper context contamination.
- **Adopt full `zotero-mcp` management surface (duplicates, Word/LibreOffice citation injection, RSS, built-in vector index)**: rejected because Gloss is a focused in-Zotero single-paper reading workbench, not a general library administration server; heavy embedding dependencies hurt zero-setup usability.

## Consequences

- `create_zotero_note`, `save_conclusion`, `list_sessions`, and `read_session` are retired together; `library_search` drops the `N AI sessions` count suffix.
- Each paper owns an isolated Markdown memory file (`~/Zotero/gloss/memory/<itemKey>.md`, capped ~1500 chars across three concise sections: confirmed conclusions, verified facts/open doubts, and follow-up questions). API models and Claude Code inject non-empty memory into the system prompt and refresh it asynchronously after effective turns. Codex and Antigravity support explicit memory tools only. Gloss cannot guarantee per-turn system instructions or disable native tools for background work on those routes. The session menu shows this limitation.
- Tool exposure follows the `Core + Pluggable MCP` **Toolsets** model inspired by `54yyyu/zotero-mcp`, with `Xevos117/mcp-zotero`-aligned safety boundaries (soft delete to trash, safe create-before-delete mutation, and explicit write authorization per turn).
- For the built-in `pi` engine, modern agent baseline tools (`read` / `edit` / `bash`) stay gated behind an explicit whitelist and default-off toggle (`#68`, `needs-human`).
