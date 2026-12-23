# AGENTS.md — Gloss（笺注）

独立演进的 Zotero 论文精读辅助插件（TypeScript + Preact + esbuild，面向 Zotero 7–10）。

## 工作顺序与技能加载顺序（强制）

主代理与子代理开工前**必须先用 `read_file` 读取本阶段对应技能**，不得仅凭记忆复述原则。

| 意图 / 阶段 | 负责角色 | 必加载技能（按序） | 产出 / 完成标准 |
|---|---|---|---|
| **A. 整理想法 / 提 Issue** | 主 agent | `grilling`（有未决边界时） | 查重后新建/更新/合并 GitHub Issue（含标签与父子索引）；不改业务代码。 |
| **B. 架构 / 方案设计** | 主 agent | `codebase-design` → `domain-modeling`（涉及术语/ADR） | Spec/Tickets 落盘后暂停确认；`GLOSSARY.md` / `docs/adr/` 先提案后落盘。 |
| **C. 实现与单测** | 开发 agent（`Codex CLI -s workspace-write` 优先，其次 `self` 子代理） | `codebase-design` → `tdd`（修 Bug 用 `diagnosing-bugs`） | 最小改动 + 穿过窄接口的行为单测；在隔离 worktree 提交临时分支。 |
| **D. 独立双轴审查** | 独立审查子代理（禁止自审） | `code-review` | Standards 轴对照 [CODING_STANDARDS.md](./CODING_STANDARDS.md)，Spec 轴对照 Issue；输出 Blocking / Non-blocking / 结论。 |
| **E. 验证与 PR 交付** | 主 agent / 测试代理 | `pr` | `npm run verify`（含 `lint`）+ CI 全绿；UI/阅读器改动完成 Linux `Xvfb` 冒烟并逐张 `read_file` 验收截图；回写 PR `Code Review` 勾选与 `Closes #<id>`。 |

> 技能路径：`~/.gemini/config/plugins/mattpocock-skills/skills/<skill>/SKILL.md`（若改用 `Codex CLI`，把对应步骤与 `CODING_STANDARDS.md` 路径写进派单 prompt）。

## 角色与分支

- **主 agent（Antigravity）**：拆解、派单、汇总验证、逐图验收、PR 合入与清理；不亲自承担大段实现。
- **分支**：远程仅保留 `main`；临时 PR 分支合入后自动删远程与本地引用。仅用户确认的纯文档微调可直接简洁提交 `main`。
- **防漂移**：实现偏离原设计时，同一 PR 回写受影响文档。

## 验证、合入门禁与清理

- **主 GUI 冒烟平台**：Linux `int2t@192.168.2.172`（`~/Projects/zotero-gloss`）下用 `xvfb-run -a npm run smoke:gui`；拉回命令固定用 `git fetch origin <branch> && git checkout -B <branch> FETCH_HEAD`。**必须逐张用 `read_file` 查看全部 `*.png`**，严禁只看 `PASS`。
- **Worktree 校验坑位**：隔离 worktree 无 `node_modules`，跑 `npm run verify` / `git push`（触发 `pre-push`）前临时 `mklink /J node_modules <主仓>/node_modules`，结束后立即 `rmdir node_modules`。
- **自动合入四项门禁**：① `npm run verify`（`check` / `lint` / `typecheck` / `typecheck:test` / `test` / `build`）与 GitHub CI 全绿；② 涉及 UI/交互/阅读器的改动通过 Linux `Xvfb` 冒烟且**逐图验收无异常**；③ 独立双轴 `code-review` 无阻塞项；④ **不含**插件 ID / 配置前缀 / 数据迁移 / 对外接口破坏性变更。任一未过则贴 `needs-human` 并附 `.xpi` 路径与截图要点。
- **合入后自动清理**：`gh pr merge --squash --delete-branch` → 清理子代理/worktree → `git worktree prune` → `git fetch --prune origin` → 删本地临时分支 → `git pull --ff-only origin main` → 删 `build/smoke*`（保留最新 `build/zotero-gloss-<version>.xpi`）。

## 硬边界与索引

- 禁强推、禁非豁免直推 `main`、禁删未合入/无关分支；保留 `LICENSE` 中 `sdyzjx` 与 `int2t05` MIT 版权声明。
- SSOT：长期文档放 `GLOSSARY.md` / `docs/`（含 `docs/adr/`）；开发 Spec、Ticket 与验收统一放 GitHub Issues（标签：`spec` / `ticket` / `bug` / `enhancement` / `refactor` / `chore` + `ready-for-agent` / `in-progress` / `blocked` / `needs-human`）。
- 索引：[GLOSSARY.md](./GLOSSARY.md) · [docs/adr/](./docs/adr/) · [docs/architecture.md](./docs/architecture.md) · [CODING_STANDARDS.md](./CODING_STANDARDS.md) · [PR 模板](./.github/pull_request_template.md)
