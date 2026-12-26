# Gloss 架构说明

> 面向开发者与维护者，概述 `src/core`、`src/web` 与 `src/shared` 的分层、数据流与核心边界。

## 1. 分层结构

```mermaid
flowchart LR
  subgraph Web["src/web (Preact UI)"]
    chat["chat.tsx / reading.tsx"]
    quick["quick.tsx"]
    components["components.tsx + components/*"]
    settings["settings.tsx + settings/*"]
  end
  subgraph Shared["src/shared (纯函数 / 协议)"]
    protocol["protocol.ts (GlossApi)"]
    colors["reading-colors.ts"]
    question["question.ts"]
    md["markdown.ts / note-format.ts"]
  end
  subgraph Core["src/core (Zotero 沙箱)"]
    index["index.ts (GlossAddon)"]
    config["config.ts (Settings)"]
    sessions["sessions.ts + store.ts"]
    prompts["prompts/* (分层系统提示词)"]
    llm["llm.ts (pi-ai / CLI)"]
    agents["agents/* + mcp/*"]
    tools["tools/* (paper / vision / annotation / library / web)"]
    reader["outline*.ts + ui/outline/*"]
  end
  Web -->|"GlossApi (Zotero.Gloss)"| Core
  Core --> Shared
  Web --> Shared
```

- **`src/core/`**：运行在 Zotero 插件沙箱（esbuild IIFE 打包为 `addon/content/core.js`），负责访问 Zotero DB、PDFWorker、本地 HTTP Server、子进程 CLI 与 DOM 增强。
  - `src/core/index.ts` 中的 `GlossAddon` 实现 `src/shared/protocol.ts` 定义的 `GlossApi` 契约。
  - `src/core/config.ts` 保持平铺 `extensions.gloss.*` 配置键不变。
- **`src/web/`**：运行在独立 iframe/dialog 中的 Preact 界面（`chat.js`、`settings.js`），经由强类型 `getApi(): GlossApi` 与核心通信。
  - `src/web/components/`：按域拆分为 `tool-meta.ts`、`Composer.tsx` 等子模块，`src/web/components.tsx` 保持统一重导出。
  - `src/web/settings/`：按 6 个分组拆分为独立 Section 组件（`ModelsSection.tsx`、`ChatSection.tsx`、`OutlineSection.tsx`、`AnnotationSection.tsx`、`SelectionSection.tsx`、`MinerSection.tsx`、`WebMcpSection.tsx`、`WebSearchSection.tsx`、`LocalToolsSection.tsx`、`WorkspaceSection.tsx`）以及共享辅助 `controls.tsx`、`sources.ts`。
- **`src/shared/`**：无 Zotero 运行时依赖的纯逻辑与共享契约（`protocol.ts`、`reading-colors.ts`、`question.ts`、`markdown.ts`、`note-format.ts`）。其中 `protocol.ts` 仅含类型定义（`import type` 指向核心类型，构建时完全擦除）。

## 2. 双引擎会话模型

`SessionRuntime`（`src/core/sessions.ts`）通过统一 `AgentEngine` 接口（`src/core/agents/engine-types.ts`）解耦具体后端实现：

- **API 引擎（pi Agent）**：通过 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 调用 DeepSeek API，工具直接进程内执行。
- **CLI 引擎（Claude Code / Codex / Antigravity）**：`CliAgentEngine`（`src/core/agents/engine.ts`）实现 `AgentEngine` 接口，拉起本机 CLI 子进程并经 `src/core/mcp/bridge.ts`（`127.0.0.1:23119/gloss/mcp/<token>`）暴露工具集。
- **状态与快照**：`extractEngineSnapshot()` 与 `filterVisibleMessages()` 为纯函数，已由 `test/agent-engine.test.ts` 覆盖。
- **中途切换 / 延迟建会话 / 附件锁定**：支持运行中切换引擎、仅在首条请求时创建会话，并将每轮工具调用锁定在当前附件。

### 论文记忆

`MemoryDistiller`（`src/core/memory.ts`）按会话暂存新增文本问答，每轮最多保留问题前 4000 个字符、回答前 8000 个字符（按 UTF-16 代码单元计）。队列最多保留 16 轮，超出时移除最早一轮。个人库使用 Zotero 数据目录下的 `gloss/memory/<itemKey>.md`，群组库使用 `gloss/memory/<libraryID>/<itemKey>.md`，避免同名条目串读。记忆不写入 Zotero 数据库。API 和 Claude Code 在每次请求时把非空记忆加入系统提示。Codex 和 Antigravity 缺少可安全追加系统指令且保留原生续聊的已验证途径，仅提供显式记忆工具，不把记忆写入 CLI 工作区或拼接进用户消息。临时只读共享不提供记忆工具。

当新增两轮问答、切换论文、新建前台会话或点击「沉淀记忆」时，后台防抖后用原轮次模型额外发起无工具的文本请求，可能产生费用。仅 API 和支持原生禁用工具的 Claude Code 可自动沉淀。Codex 和 Antigravity 跳过沉淀，不改用其他模型。请求只包含整理指令、当前记忆与同一模型的新增问答文本（含用户引用），不附图片、思考过程、工具结果或历史会话。配置变更或会话销毁时取消待处理任务。后台仅接受能在新增问答中逐字找到的摘录，写入前复查文件内容，避免覆盖并发记录。手动记录可发送「请记住：具体结论」。

## 3. 阅读模式与文章脉络

- **PDF 正文**。论文工具与文章脉络共用 `paper.ts#getPaperText`，读取本身不会上传。开启 MinerU 时先查 `gloss.sqlite` 的 `kv`，以 `mineru:<libraryID>/<attachmentKey>` 定位分页 Markdown，以文件修改时间和大小校验。缺失、失效或读取失败时使用内置提取。章节与搜索按物理页索引，缺页保留空位。清理只删除该前缀下的正文缓存，容量统计按记录值字节数计算。
- **解析与上传**。默认关闭。用户在工具菜单手动上传当前 PDF，或另行开启首次选中阅读器时的无缓存自动上传。`mineru-parser.ts` 使用 [官方 v4 批量接口](https://mineru.net/doc/docs/index_en.html) 的签名上传与 ZIP 分页 JSON，密钥仅用于任务接口。自部署服务使用 `POST /file_parse` 和 `results.paper.content_list`，仅支持 HTTPS 或本机回环 HTTP。取消与超时中止本地请求，不能撤回已发送的数据。
- **AI 文章脉络**：`outline.ts` 按附件维度缓存到 `kv`，流式解析 `outline-schema.ts`；侧栏位于 `src/core/ui/outline/`（`index.ts` 薄协调器、`reader-view.ts` 视图适配、`overlay.ts` SVG 叠加层、`tree-view.ts` 按文档生命周期创建的树视图、`native-sidebar.ts`、`menus.ts`、`types.ts`、`geometry-helpers.ts`、`dom-helpers.ts`）；纯几何/挖洞路径函数由 `test/outline-helpers.test.ts` 覆盖。
- **统一语义色**：`src/shared/reading-colors.ts` 定义锁定的 5 种标准色（黄 核心结论 / 蓝 背景与定义 / 紫 方法与机制 / 绿 证据与结果 / 红 缺口与局限）与三轴正交标签（章节 / 证据来源 / 可选动作，含单一来源 `AI_ASSIST_TAG`），贯穿脉络、划词、手动批注与 AI 批注。

## 4. 构建与测试

```bash
npm run typecheck    # TypeScript 严格检查
npm test             # 纯逻辑单元测试（node --test）
npm run build        # 构建正式包
npm run build:dev    # 开发构建（含 sourcemap 与 /gloss/eval）
npm run smoke:gui    # 本机 Windows / Linux（Xvfb）+ Zotero 隔离 Profile GUI 冒烟测试（产物见 build/smoke/，不进 CI）
npm run build:public # 公开分发包（不包含 .env API Key）
```

## 5. 架构决策记录（ADR）

长期架构边界与权衡统一沉淀在 [docs/adr/](./adr/)：

- [0001 — Standalone Gloss identity](./adr/0001-standalone-gloss-identity.md)
- [0002 — Dual-engine AgentEngine & local MCP bridge](./adr/0002-dual-engine-agent-and-mcp-bridge.md)
- [0003 — Outline in native left sidebar & in-place DOM](./adr/0003-outline-native-sidebar-and-in-place-dom.md)
- [0004 — GlossApi contract in runtime-free `src/shared`](./adr/0004-gloss-api-and-runtime-free-shared.md)
- [0005 — Scoped annotation guards & soft-delete](./adr/0005-scoped-annotation-guards-and-soft-delete.md)
- [0006 — GitHub Releases `updates.json` update channel](./adr/0006-github-releases-updates-json.md)
- [0007 — In-house UI primitives & design tokens](./adr/0007-in-house-ui-primitives-and-tokens.md)
- [0008 — Isolated Profile + Linux `Xvfb` GUI smoke testing](./adr/0008-isolated-xvfb-gui-smoke-testing.md)
- [0009 — Pluggable enhancements and scoped fs](./adr/0009-pluggable-enhancements-and-scoped-fs.md)
- [0010 — Five-color orthogonal tags and methodology-driven Outline](./adr/0010-five-color-orthogonal-tags-and-methodology-outline.md)
- [0011 — Per-paper Markdown Memory and Toolsets](./adr/0011-per-paper-md-memory-and-toolsets.md)
- [0012 — Module boundaries, read-only Outline, and retired layers](./adr/0012-module-boundaries-and-read-only-outline.md)（目标分层与重构基准；上方第 1–3 节仍描述当前代码布局，随重构 PR 迁移后同步更新）
