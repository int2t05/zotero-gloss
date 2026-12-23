# Dual-engine session abstraction via AgentEngine and local MCP bridge

`SessionRuntime` supports both direct API models (via `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`) and local CLI agents (Claude Code, Codex, Antigravity). We decoupled both backends behind a minimal `AgentEngine` interface (`src/core/agents/engine-types.ts`) and an isolated event-translation state machine (`src/core/agents/event-translator.ts`), while exposing Gloss tools to external CLI subprocesses over a tokenized local HTTP MCP bridge (`127.0.0.1:23119/gloss/mcp/<token>` in `src/core/mcp/bridge.ts`).

## Considered Options

- **Separate session runtimes per backend**: rejected because switching engines mid-session, message history persistence, and streaming state snapshots would diverge across two code paths.
- **Re-implement CLI tool protocols directly or share raw Zotero globals**: rejected because external CLI processes cannot access Zotero's sandbox and already standardize on MCP.

## Consequences

- Running a local HTTP MCP server inside Zotero is required for CLI-engine sessions; endpoint tokens isolate access per bridge instance.
- API-engine tools execute in-process while CLI-engine tools cross the HTTP MCP seam, keeping session state and UI rendering uniform.
