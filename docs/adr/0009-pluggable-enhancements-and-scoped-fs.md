# Pluggable external enhancements with built-in fallbacks and scoped local FS

External capabilities (such as enhanced web search MCP servers in `#66` and MinerU PDF layout parsing in `#69`) are integrated as optional, pluggable providers that enhance built-in local fallbacks rather than replacing them. Local filesystem access for the in-process `pi` agent (`#68`) is kept off by default and Linux-only (requiring an executable `/usr/bin/python3`) with `read`, `edit`, and read-only preset `bash` (no delete tool): it is restricted to user-configured allowlist directories, requires per-call explicit confirmation for `edit` and `bash`, and is additionally governed by tool execution authorization in [ADR-0013](./0013-tool-access.md).

## Considered Options

- **Replace built-in web/PDF paths outright with external APIs**: rejected because Gloss must stay usable offline or without third-party API keys, and transient upstream failures should fall back cleanly instead of blocking reading.
- **Grant the in-process `pi` agent unrestricted filesystem / shell access to match local CLIs**: rejected because PDFs and fetched web pages are untrusted prompt-injection surfaces; unrestricted file mutation inside Zotero's privileged context risks corrupting user libraries or the Zotero database.

## Consequences

- Every enhancement seam must define a built-in fallback path and degrade gracefully when disabled, unconfigured, or unreachable.
- Settings UI must clearly separate built-in defaults from optional external providers (and disclose when PDFs/data are sent to external endpoints).
- Unrestricted local file and shell tasks stay delegated to native CLI agents (`Claude Code`, `Codex`, `Antigravity`) with their own sandboxes and approval flows.
