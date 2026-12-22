# AGENTS.md — Gloss（笺注）

独立演进的 Zotero 论文精读辅助插件（TypeScript + Preact + esbuild，面向 Zotero 7–10）。

## 关键目录

- `addon/` — 插件清单（`manifest.json`）、默认配置（`prefs.js`）、启动入口（`bootstrap.js`）及界面静态资源（`addon/content/`）
- `src/core/` — 核心逻辑（`agents/`、`mcp/`、`tools/`、`ui/`）
- `src/web/` — 聊天、设置、图表等 Preact 界面入口
- `src/shared/` — 核心与界面共享的类型/协议
- `scripts/build.mjs` — esbuild 打包脚本（产出 XPI）
- `test/` — `node --test` 单元测试
- `docs/` — 长期架构文档与 `docs/adr/` 架构决策记录

## 常用命令

```bash
npm run typecheck   # tsc --noEmit
npm test            # node --test test/*.test.ts
npm run build       # 构建正式包
npm run build:dev   # 构建开发包
```

> 说明：`package.json` 已切换为 `zotero-gloss` 并移除旧站点脚本，分发走 GitHub Releases。

## 协作底线

- **SSOT 分工**：仓库 `GLOSSARY.md` 与 `docs/`（含 `docs/adr/`）**仅保留正式长期文档**；开发中间 Spec、重构计划、子 Ticket、阻塞边与验收讨论统一放 GitHub Issues，**禁止**提交过程性 `.md` 到仓库或建本地 `.scratch/`。
- **先提案后落盘**：`GLOSSARY.md` 与 `docs/adr/` 先起草提案、经人拍板后再写入。
- **上下文卫生**：Spec / Tickets 落盘后默认暂停确认，再开干净会话或 `/compact` 执行 `implement-spec`。
- **防漂移**：最终实现与原设计有偏差时，在同一个 PR 回写受影响文档。
- **PR 前必审**：创建 PR 前**必须**先执行一次 `code-review` 双轴审查（Standards + Spec）并修复阻塞问题；若因客观原因跳过，须在 PR 正文显式标注未审查项及原因。
- **PR 自动合并 4 条门槛**（全满足才允许自动合并，任一不满足转人审）：
  1. `code-review` 双轴（Standards + Spec）通过；
  2. `typecheck` / `test` / `build` 全绿；
  3. 纯双向门（不含插件 ID / 配置前缀 / 数据迁移 / 对外接口破坏性变更）；
  4. 净改动 `<= 300` 行且仅限局部模块。
- **硬边界**：禁止强推、擅自清理分支/工作树；对外保留 `LICENSE` 中原作者 MIT 版权声明。

## 索引

- 术语表：[GLOSSARY.md](./GLOSSARY.md)
- 架构决策：[docs/adr/](./docs/adr/)
- 编码规范：[CODING_STANDARDS.md](./CODING_STANDARDS.md)
