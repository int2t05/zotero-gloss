# AGENTS.md — Gloss（笺注）

独立演进的 Zotero 论文精读辅助插件（TypeScript + Preact + esbuild，面向 Zotero 7–10）。

## 关键目录与入口

- `addon/` — 清单（`manifest.json`）、默认配置（`prefs.js`）、启动入口（`bootstrap.js`）与静态资源（`addon/content/`）
- `src/core/` — 核心逻辑（`agents/`、`mcp/`、`tools/`、`ui/`）；大模块入口：`src/core/ui/outline/index.ts`
- `src/web/` — Preact 界面入口；大模块入口：`src/web/settings.tsx`
- `src/shared/` — 核心与界面共享契约（`protocol.ts`）
- `scripts/` — 构建脚本（`build.mjs`）、机械规范检查（`check-standards.mjs`）与本机 GUI 冒烟测试（`smoke-gui.mjs`、`smoke-gui-helpers.mjs`）
- `test/` — `node --test` 单元测试
- `docs/` — 长期架构文档与 `docs/adr/` 架构决策记录

命令定义见 `package.json` 的 `scripts`；CI 护栏见 `.github/workflows/ci.yml`。

## 协作原则

- **SSOT 与 Issue 标签**：仓库 `GLOSSARY.md` 与 `docs/`（含 `docs/adr/`）仅存放正式长期文档；开发 Spec、重构计划、子 Ticket 与验收讨论统一放入 GitHub Issues，并标注类型（`spec` / `ticket` / `bug` / `enhancement` / `refactor` / `chore`）与状态（`ready-for-agent` / `in-progress` / `blocked` / `needs-human`）。
- **双闭环工作流（按会话意图自动分流）**：
  - **Issue / 想法整理闭环**（识别为记录想法、提/改/整理 Issue、讨论需求时自动进入）：① 查重并检查现有代码与 Open Issues，确认可合并/归类/关联的条目；② 存在未决设计边界时自动使用 `grilling` 技能按设计树分轮提问（带推荐答案），只查事实不猜决策；③ 对齐后**自动新建、更新或合并整理 Issue**（保持标题、正文、父子 `spec`/`ticket` 索引与标签简洁清晰），不直接改业务代码或开 PR。
  - **开发 / PR 交付闭环**（识别为实现 Issue、修 Bug、重构或提交 PR 时自动进入）：拆解派单 → 实现与单测 → 独立双轴 `code-review` → `npm run verify`（UI/阅读器改动补 Linux `Xvfb` 冒烟与逐图验收）→ 按下述门禁自动合入与清理。
- **分支策略**：远程仅长期保留 `main`；临时 PR 分支统一以 `main` 为目标分支，合入 `main` 后自动删除远程（`deleteBranchOnMerge` 已开启）与本地已合并分支引用。仅纯文档/规范微调（如 `AGENTS.md`）在无业务/构建影响且经用户确认时可直接简洁提交合入 `main`。
- **先提案后落盘**：`GLOSSARY.md` 与 `docs/adr/` 先起草提案、经人拍板后再写入。
- **上下文卫生**：Spec / Tickets 落盘后默认暂停确认，再开干净会话或 `/compact` 执行实现。
- **防漂移**：实现与原设计有偏差时，在同一 PR 回写受影响文档。
- **角色分工（按工具/模型特性）**：
  - **主 agent（协调与决策）**：Antigravity — 负责拆解 Issue/Spec、派单、汇总验证证据、逐图验收截图与 PR 合入/清理；不亲自承担大段实现。
  - **开发 agent**：`Codex CLI` 优先，其次主 agent 开发子代理 — 负责源码深度排查（如 `omni.ja`）、实现、根因修复与单测。调用 Codex CLI 固定使用 `-s workspace-write`（禁用已废弃的 `--full-auto`）；若沙箱内遇到 `spawn EPERM` 无法跑验证命令，直接交回主 agent/测试代理在沙箱外执行。
  - **审查与测试 agent**：主 agent 独立子代理优先，其次 `Codex CLI` — 负责独立双轴 `code-review`、沙箱外 `npm run verify` 与 GUI 冒烟测试、**逐张打开截图做视觉验收**。
- **反馈通路与主冒烟平台**：
  - **主 GUI 冒烟平台**：优先在 Linux 服务器 `int2t@192.168.2.172`（`~/Projects/zotero-gloss`）通过 `Xvfb` 执行 `npm run smoke:gui`（不抢占本机 Windows 焦点、无需弹窗）；仅在排查 Windows 专属问题时在本机回退执行。
  - **强制逐图验收**：冒烟完成后必须拉回并逐张用 `read_file` 查看全部 `*.png` 截图（检查裁切、错位、重叠、重复按钮、对比度与滚动条），严禁只看 `PASS` 文本而不看图；逐图结论须写入 PR 正文 `Evidence`。
  - **深模块测试原则（Deep Modules）**：新增单元/集成/冒烟测试只穿过模块的窄接口（seam）验证外部行为与契约，避免复述内部实现细节或脆弱断言；重构前优先识别可收拢的浅模块。
- **PR 前必审（独立双轴）与正文规范**：每个 PR 合入前，必须由主 agent 另派独立审查子代理执行双轴 `code-review`（Standards 轴对照 [CODING_STANDARDS.md](./CODING_STANDARDS.md)，Spec 轴对照关联 Issue），避免实现代理自审；修复阻塞问题并完成后，**必须回写更新 PR 正文的 `Code Review（PR 前必审）` 勾选状态与审查结论**（不得残留未勾选或「待审查」占位）。PR 正文按 [pull_request_template.md](./.github/pull_request_template.md)（对齐 `pr` skill：`Summary` / `Evidence` / `Merge Danger`）编写，并包含 `Closes #<id>` 以便合入 `main` 时自动关闭对应 Issue。
- **PR 自动合入与自动清理规范**：
  1. **可自动合入条件（四项门禁全过）**：① `npm run verify`（`check` / `typecheck` / `typecheck:test` / `test` / `build`）及 GitHub CI 全绿；② 涉及 UI/交互/阅读器的改动已在 Linux `Xvfb` 跑通 `npm run smoke:gui` 且**已完成逐图视觉验收无异常**；③ 已完成独立双轴 `code-review` 且无未解决阻塞项；④ **不含**插件 ID / 配置前缀 / 数据迁移 / 对外接口破坏性变更。满足上述条件时直接自动合入；任一未过则贴 `needs-human`、暂停合入并附上 `.xpi` 绝对路径与异常截图/验证要点交人工确认；
  2. **合入后彻底自动清理**：执行 `gh pr merge --delete-branch` → 清理/卸载对应子代理 `worktree` → `git worktree prune` → `git fetch --prune origin` → `git branch -d <本地临时分支>` → `git pull --ff-only origin main` → 清理临时冒烟截图目录（`build/smoke*`）与过期临时 profile（保留最新 `build/zotero-gloss-<version>.xpi`）。
- **硬边界**：禁止强推、非豁免场景直推 `main` 或清理未合入/无关分支及工作树；保留 `LICENSE` 中原作者（`sdyzjx`）与维护者（`int2t05`）MIT 版权声明。

## 索引

- 术语表：[GLOSSARY.md](./GLOSSARY.md)
- 架构决策：[docs/adr/](./docs/adr/)
- 架构概览：[docs/architecture.md](./docs/architecture.md)
- 编码规范：[CODING_STANDARDS.md](./CODING_STANDARDS.md)
