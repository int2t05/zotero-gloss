# 内置 MCP 工具桥说明

> 插件将 Zotero 读写能力内置到 AI 对话中，**用户全程无感**，无需手动复制或配置任何 MCP 地址。

## 工作方式

- **DeepSeek API 对话**：插件在进程内直接调用工具，不经过 HTTP/MCP。
- **Claude Code / Codex / Antigravity 对话**：CLI 为外部独立进程，插件后台自动在 `127.0.0.1:<httpServer.port>/gloss/mcp/<token>`（默认端口 `23119`）提供无状态 Streamable HTTP MCP 端点。协议解析位于 `src/core/runtime/mcp/protocol.ts`（`handleMcpPost`），会话路由与工具执行位于 `src/core/runtime/mcp/bridge.ts`。
  - `POST` 处理纯 JSON-RPC 请求（无 SSE 流，通知请求返回 `202`）。
  - `GET` 返回 `405`（不提供服务端 SSE）。
  - `DELETE` 返回 `200`。
- **Token 与生命周期**：Claude Code 与 Codex 每轮生成 128-bit 随机一次性 token，自动传给 CLI 并在轮次结束时注销；Antigravity 使用持久化的固定 `agyBridgeToken`（格式 `agy-<32 位十六进制>`），由 CLI 引擎串行路由到当前活跃会话，无活跃会话时工具列表为空。

## 暴露工具集

工具由 `src/core/integrations/index.ts#buildTools` 统一注册并校验重名，默认内置 19 个工具，按需启用 3 个本机工具，共 22 个：

- **`paper`（3）**：`paper_overview`、`paper_read`、`paper_search`
- **`vision`（1）**：`view_page_image`
- **`annotation`（6）**：`get_annotations`、`search_annotations`、`create_highlight`、`update_annotation_comment`、`delete_annotation`、`change_annotations`
- **`navigation`（1）**：`go_to_page`
- **`library`（1）**：`library_search`
- **`memory`（2）**：`memory_read`、`memory_write`
- **`web`（5）**：`web_search`、`web_fetch`、`arxiv_search`、`arxiv_read`、`scholar_search`
- **`local`（3，默认关闭）**：`read`、`edit`、`bash`

## 安全与设计边界

- 内置写工具默认拒绝执行。可在「工具权限与工作区」按名称授权，或开启 Turbo。批注批量变更（`change_annotations`）与单独删除（`delete_annotation`）分别授权。批量变更包含合并和重建，这两种操作会在核验目标后将来源移入回收站。详见 [工具执行授权](./adr/0013-tool-access.md)。

- 对话栏不暴露手动「复制只读 MCP / 断开 MCP」按钮或地址文案。
- `src/core/runtime/mcp/bridge.ts` 对 `agyBridgeToken` 执行非空校验，未知或空 token 统一返回 `404`。
- 服务仅监听 `127.0.0.1`，不对外网暴露。
