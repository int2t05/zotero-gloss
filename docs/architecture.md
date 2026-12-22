# CoRead AI 架构说明

> 面向开发者与维护者，概述 `src/core`、`src/web` 与 `src/shared` 的分层、数据流与核心边界。

## 1. 分层结构

```mermaid
flowchart LR
  subgraph Web["src/web (Preact UI)"]
    chat["chat.tsx / reading.tsx"]
    quick["quick.tsx"]
    settings["settings.tsx"]
  end
  subgraph Shared["src/shared (纯函数 / 协议)"]
    colors["reading-colors.ts"]
    question["question.ts"]
    md["markdown.ts / note-format.ts"]
  end
  subgraph Core["src/core (Zotero 沙箱)"]
    sessions["sessions.ts + store.ts"]
    llm["llm.ts (pi-ai / CLI)"]
    agents["agents/* + mcp/*"]
    tools["tools/* (paper / annotation / library / web / academic)"]
    reader["outline*.ts + ui/sdt-*.ts + annotate.ts"]
  end
  Web -->|"Zotero.ZoteroPi API"| Core
  Core --> Shared
  Web --> Shared
```

- **`src/core/`**：运行在 Zotero 插件沙箱（esbuild IIFE 打包为 `addon/content/core.js`），负责访问 Zotero DB、PDFWorker、本地 HTTP Server、子进程 CLI 与 DOM 增强。
- **`src/web/`**：运行在独立 iframe/dialog 中的 Preact 界面（`chat.js`、`settings.js`），通过 `Zotero.ZoteroPi` 暴露的 API 与事件订阅与核心通信。
- **`src/shared/`**：无 Zotero 全局依赖的纯逻辑，便于 `node --test` 直接单元测试。

## 2. 双引擎会话模型

`SessionRuntime`（`src/core/sessions.ts`）以会话为单位维护一个执行引擎：

- **API 引擎（pi Agent）**：通过 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 调用 DeepSeek API，工具直接进程内执行。
- **CLI 引擎（Claude Code / Codex / Antigravity）**：通过 `src/core/agents/engine.ts` 拉起本机 CLI 子进程，将本插件的工具集经 `src/core/mcp/bridge.ts`（`127.0.0.1:23119/zoteropi/mcp/<token>`）暴露给 CLI。
- **中途切换**：同一份聊天记录可跨引擎继续；CLI 未见过的历史轮次会在新一轮作为上下文注入。
- **延迟建会话**：打开 PDF、查阅正文或批注不会创建空会话；首次发送、主动选模型或新建时才落库到 `zoteropi.sqlite`。
- **附件锁定**：每轮发送时固定当前 `attachmentID`，切换多附件 PDF 不会影响进行中的工具读取。

## 3. 阅读模式与文章脉络

- **无 AI 原生增强**：`sdt-nav-patch.ts`、`sdt-reading.ts`、`sdt-formulas.ts` 与 `reading-role.ts` 仅依赖本地 DOM 与 Zotero 结构数据，未生成 AI 脉络也能工作。
- **AI 文章脉络**：`outline.ts` 按附件维度缓存到 `kv`，流式解析 `outline-schema.ts`；`outline-gutter.ts` 渲染可拖动/停靠树与重点层；`outline-import.ts` 支持幂等批量导入 Zotero 高亮与补充空评论。
- **统一语义色**：`src/shared/reading-colors.ts` 定义 8 种标准色与角色标签映射（背景 蓝 / 缺口 红 / 方法 紫 / 实验 黄 / 结果 橙 / 结论 绿 / 相关工作 洋红 / 补充 灰），贯穿脉络、划词、手动批注与 AI 批注。

## 4. 构建与测试

```bash
npm run typecheck   # TypeScript 严格检查
npm test            # 纯逻辑单元测试（node --test）
npm run build:dev   # 开发构建（含 sourcemap 与 /zoteropi/eval）
npm run build:public # 公开分发包（不包含 .env API Key）
```
