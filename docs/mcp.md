# 内置 MCP 工具桥说明

> 插件将 Zotero 读写能力内置到 AI 对话中，**用户全程无感**，无需手动复制或配置任何 MCP 地址。

## 工作方式

- **DeepSeek API 对话**：插件在进程内直接调用工具（`paper_overview`、`paper_search`、`paper_read`、`get_annotations`、`create_highlight`、`create_note_annotation`、`update_annotation_comment`、`delete_annotation`、`library_search` 等），不经过 HTTP/MCP。
- **Claude Code / Codex / Antigravity 对话**：CLI 为外部独立进程，插件后台自动在 `127.0.0.1:23119/gloss/mcp/<token>` 启动无状态 Streamable HTTP MCP Server（纯 JSON，无 SSE），每轮生成 128-bit 一次性 token（Antigravity 使用固定 `agyBridgeToken` 并串行路由，非对话期无工具），自动传给 CLI 并随轮次结束销毁。

## 安全与设计边界

- 对话栏已移除外露的「复制只读 MCP / 断开 MCP」按钮与提示文案，保持界面简洁。
- `src/core/mcp/bridge.ts` 对 `agyBridgeToken` 做非空校验，避免空 token 误判。
- 服务仅监听 `127.0.0.1`，不对外网暴露。
