# AGENTS.md — Gloss（笺注）

独立演进的 Zotero 论文精读辅助插件（TypeScript + Preact + esbuild，面向 Zotero 7–10）。

## 关键目录与入口

- `addon/` — 清单（`manifest.json`）、默认配置（`prefs.js`）、启动入口（`bootstrap.js`）与静态资源（`addon/content/`）
- `src/core/` — 核心逻辑（`agents/`、`mcp/`、`tools/`、`ui/`）；大模块入口：`src/core/ui/outline/index.ts`
- `src/web/` — Preact 界面入口；大模块入口：`src/web/settings.tsx`
- `src/shared/` — 核心与界面共享契约（`protocol.ts`）
- `scripts/` — 构建脚本（`build.mjs`）与机械规范检查（`check-standards.mjs`）
- `test/` — `node --test` 单元测试
- `docs/` — 长期架构文档与 `docs/adr/` 架构决策记录

命令定义见 `package.json` 的 `scripts`；CI 护栏见 `.github/workflows/ci.yml`。

## 协作原则

- **SSOT 与 Issue 标签**：仓库 `GLOSSARY.md` 与 `docs/`（含 `docs/adr/`）仅存放正式长期文档；开发 Spec、重构计划、子 Ticket 与验收讨论统一放入 GitHub Issues，并标注类型（`spec` / `ticket` / `bug` / `enhancement` / `refactor` / `chore`）与状态（`ready-for-agent` / `in-progress` / `blocked` / `needs-human`）。
- **分支策略**：远程仅长期保留 `main`；临时 PR 分支统一以 `main` 为目标分支，合入 `main` 后自动删除远程（`deleteBranchOnMerge` 已开启）与本地已合并分支引用。
- **先提案后落盘**：`GLOSSARY.md` 与 `docs/adr/` 先起草提案、经人拍板后再写入。
- **上下文卫生**：Spec / Tickets 落盘后默认暂停确认，再开干净会话或 `/compact` 执行实现。
- **防漂移**：实现与原设计有偏差时，在同一 PR 回写受影响文档。
- **PR 前必审（独立双轴）与正文规范**：每个 PR 合入前，必须由主 agent 另派独立审查子代理执行双轴 `code-review`（Standards 轴对照 [CODING_STANDARDS.md](./CODING_STANDARDS.md)，Spec 轴对照关联 Issue），避免实现代理自审；修复阻塞问题后再合入（可一次批量审查多个关联 PR）。PR 正文按 [pull_request_template.md](./.github/pull_request_template.md)（对齐 `pr` skill：`Summary` / `Evidence` / `Merge Danger`）编写，并包含 `Closes #<id>` 以便合入 `main` 时自动关闭对应 Issue。
- **PR 自动合入 `main` 规则**（双向门默认可直接合入，任一单向门或校验未过转人审并贴 `needs-human`）：
  1. `npm run verify`（`check` / `typecheck` / `typecheck:test` / `test` / `build`）及 CI 全绿；
  2. 纯双向门（不含插件 ID / 配置前缀 / 数据迁移 / 对外接口破坏性变更）；
  3. 已由主 agent 另派独立审查子代理完成双轴 `code-review`（可批量审查多个 PR），无未解决阻塞项；
  4. 合入后自动清理对应临时分支（远程与本地）。
- **硬边界**：禁止强推、直推 `main` 或清理未合入/无关分支及工作树；保留 `LICENSE` 中原作者 MIT 版权声明。

## 索引

- 术语表：[GLOSSARY.md](./GLOSSARY.md)
- 架构决策：[docs/adr/](./docs/adr/)
- 架构概览：[docs/architecture.md](./docs/architecture.md)
- 编码规范：[CODING_STANDARDS.md](./CODING_STANDARDS.md)
