# AGENTS.md — Gloss（笺注）

Zotero 论文精读辅助插件（TypeScript + Preact + esbuild，Zotero 7–10）。

## 按风险选流程（各档均遵守合入门禁）

| 分级 | 范围 | 流程 |
|---|---|---|
| Lite | 错字、边界明确的局部逻辑修复 | Issue 写清验收，免独立 Spec 和拆票，从 C 开始 |
| Standard | 常规功能、重构 | A–E，按事件触发 F |
| High Risk | 单向变更、影响大或不明、权限/向模型传递数据/批注清理/宿主注入变更 | A–E，有不确定性必做 `prototype`，人工合入，建议 `retro` |

## 工作流与技能加载（按阶段先 `read_file` 读取）

**按会话意图双闭环分流**：
- **想法 / Issue 会话**（记录想法、提/改/整理 Issue）：查重代码、现有 Spec 与 Open Issues（优先归入现有 Spec，同模块多张散票主动合并为 Spec）→ 边界未决必读 `grilling` 分轮提问 → 落盘/拆票/整理前**必先 `read_file` 读取 `to-spec` / `to-tickets`（整理存量必读 `triage`）** → 自动新建/更新/合并 Issue 并回贴「Issue 闭环状态」（新建 / 更新 / 关联 / 待提 ADR），不改业务代码。
- **开发 / PR 会话**（实现 Issue、修 Bug、重构、提 PR）：按风险档执行下表 A–E（事件触发 F）。

| 阶段 | 负责角色 | 必加载技能（按序） | 完成标准 |
|---|---|---|---|
| **A. 需求 / 提 Spec** | 主 agent | 边界未决时 `grilling` / `grill-with-docs` → `domain-modeling` → UI、状态或宿主行为不确定时可用 `prototype` → `to-spec` | 冻结前对齐术语，查重并合并/新建 GitHub Spec，确认标签与测试 seam；长期决策标「待提 ADR」。 |
| **B. 架构 / 拆 Ticket** | 主 agent | `codebase-design` → `to-tickets` | Tickets（含阻塞边与父子关系）确认后再发布；对新决策起草 `docs/adr/` 或 `GLOSSARY.md` 提案，确认后再写入。 |
| **C. 实现与单测** | 开发 agent（`Codex CLI -s workspace-write` 优先，其次 `self` 子代理） | `codebase-design` → `tdd`（修 Bug 用 `diagnosing-bugs`） | 隔离 worktree 临时分支；最小改动 + 穿过窄接口的行为单测。 |
| **D. 独立双轴审查** | 独立审查子代理 | `code-review` | Standards 轴读 [CODING_STANDARDS.md](./CODING_STANDARDS.md)（含第 4 节纯净审计 A–E），Spec 轴读关联 Issue；输出 Blocking / Non-blocking / 结论。 |
| **E. 验证与 PR 交付** | 主 agent / 测试代理 | `pr` | `npm run verify` + CI 全绿；UI/阅读器改动完成 Linux `Xvfb` 冒烟并逐图验收；回写 PR `Code Review`、`ADR/文档同步` 与 `Closes #<id>`。 |
| **F. 复盘** | 主 agent | `retro` | 重复犯错、CI 失败、人工纠正或高成本任务触发；将教训转为确定性检查或删减冗余规则。 |

Spec 冻结后建议用户执行 `/compact`。每张 Ticket 使用全新 agent 上下文和独立 worktree，通过 Issue、commit 和文件路径交接。开发子代理单 PR 内可持久复用（大返工 >3 轮或换票重开）；审查子代理首轮必全新只读上下文，仅小修可复用核销，交接以 diff/commit 为准。

> 技能目录：`~/.gemini/config/plugins/mattpocock-skills/skills/<skill>/SKILL.md`（注：`grill-with-docs`、`grill-me`、`to-spec`、`to-tickets`、`triage`、`implement-spec`、`retro` 等设了 `disable-model-invocation: true`，不会自动注入 `<skills>`，**必须手动 `read_file` 读取后再执行**；派 `Codex CLI` 时把对应步骤与 `CODING_STANDARDS.md` 路径写入 prompt）。

## 角色、分支与长期事实

- **主 agent（Antigravity）**：拆解、派单、汇总实证、逐图验收、PR 合入与清理，不亲自承担大段实现。
- **分支**：远程仅留 `main`；临时 PR 分支合入后自动删远程与本地引用。用户确认的纯文档微调可直接简洁提交 `main`。
- **SSOT 与防漂移**：长期文档放 `GLOSSARY.md` / `docs/`（含 `docs/adr/`）；开发过程（Spec/Ticket/验收）放 GitHub Issues（类型：`spec`/`ticket`/`bug`/`enhancement`/`refactor`/`chore`；状态：`ready-for-agent`/`in-progress`/`blocked`/`needs-human`）。实现偏离设计时，同一 PR 回写受影响文档/ADR。

## 验证坑位、合入门禁与清理

- **主 GUI 冒烟平台**：Linux `int2t@192.168.2.172`（`~/Projects/zotero-gloss`），拉取命令固定 `git fetch origin <branch> && git checkout -B <branch> FETCH_HEAD`，执行 `xvfb-run -a npm run smoke:gui`。完成后逐张用 `read_file` 查看全部 `*.png` 截图（视觉结论写入 PR）。
- **Worktree 依赖**：改动 `package.json` 或锁文件时须独立安装，禁止共享 `node_modules` 联接。否则可在验证 / 推送前临时 `mklink /J node_modules <主仓>/node_modules`（`.githooks/pre-push` 会执行静态校验，推送结束后再 `rmdir node_modules`）。
- **Codex CLI 沙箱**：Windows 沙箱无法起 `esbuild`/`node --test` 子进程（`spawn EPERM`），改完即交主环境跑 `npm run verify`。
- **自动合入门禁（全过即自动合入，否则贴 `needs-human` 并附 `.xpi` 与要点）**：
  1. `npm run verify`（含 Biome 零报警：`--error-on-warnings`）与 CI 全绿；
  2. UI/交互/阅读器改动通过 Linux `Xvfb` 冒烟并逐图验收无异常；
  3. 云端 CI `llm-review`（所有 PR 触发，含 fork 贡献者）与独立双轴 `code-review` 无阻塞项，未跳过任何必需审查或 GUI 检查；
  4. `Door: two-way` 且 `Blast Radius` 低且可控。权限、向模型传递数据、批注清理、宿主注入的变更即使不破坏接口也属高风险，须人工合入；
  5. 无插件 ID / 配置前缀 / 数据迁移 / 对外接口破坏性变更，且涉及长期决策时已同步 ADR/文档提案。
- **合入后清理**：若分支挂在 worktree 中，先断 `node_modules` 联接 → `git worktree remove` → `git branch -D`（再 `gh pr merge --squash`）；否则直接 `gh pr merge --squash --delete-branch` → `git worktree prune` → `git fetch --prune origin` → `git pull --ff-only origin main` → 删 `build/smoke*`（保留最新 `build/zotero-gloss-<version>.xpi`）。

## 硬边界与索引

机械守卫见 [check-standards.mjs](./scripts/check-standards.mjs)，正反例见 [check-standards.test.ts](./test/check-standards.test.ts)，运行 `npm run check`。

- 保留 `LICENSE` 中 `int2t05` MIT 版权声明；保持 `main` 受保护。
- 索引：[GLOSSARY.md](./GLOSSARY.md) · [docs/adr/](./docs/adr/) · [docs/architecture.md](./docs/architecture.md) · [docs/mcp.md](./docs/mcp.md) · [docs/prompt-evaluation.md](./docs/prompt-evaluation.md) · [CODING_STANDARDS.md](./CODING_STANDARDS.md) · [PR 模板](./.github/pull_request_template.md)
