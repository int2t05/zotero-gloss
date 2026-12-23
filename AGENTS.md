# AGENTS.md — Gloss（笺注）

Zotero 论文精读辅助插件（TypeScript + Preact + esbuild，Zotero 7–10）。

## 工作流与技能加载（按阶段先 `read_file` 读取）

| 阶段 | 负责角色 | 必加载技能（按序） | 完成标准 |
|---|---|---|---|
| **A. 需求 / 提 Spec** | 主 agent | `grilling`（边界未决时）→ `to-spec` | 查重并合并/新建 GitHub Spec（含标签与测试 seam 确认）；涉及长期决策时同步标记「待提 ADR」。 |
| **B. 架构 / 拆 Ticket** | 主 agent | `codebase-design` → `domain-modeling` → `to-tickets` | Tickets（含阻塞边与父子关系）确认后再发布；对新决策起草 `docs/adr/` 或 `GLOSSARY.md` 提案，确认后再写入。 |
| **C. 实现与单测** | 开发 agent（`Codex CLI -s workspace-write` 优先，其次 `self` 子代理） | `codebase-design` → `tdd`（修 Bug 用 `diagnosing-bugs`） | 隔离 worktree 临时分支；最小改动 + 穿过窄接口的行为单测。 |
| **D. 独立双轴审查** | 独立审查子代理 | `code-review` | Standards 轴读 [CODING_STANDARDS.md](./CODING_STANDARDS.md)，Spec 轴读关联 Issue；输出 Blocking / Non-blocking / 结论。 |
| **E. 验证与 PR 交付** | 主 agent / 测试代理 | `pr` | `npm run verify` + CI 全绿；UI/阅读器改动完成 Linux `Xvfb` 冒烟并逐图验收；回写 PR `Code Review`、`ADR/文档同步` 与 `Closes #<id>`。 |

> 技能目录：`~/.gemini/config/plugins/mattpocock-skills/skills/<skill>/SKILL.md`（注：`to-spec`、`to-tickets` 等设了 `disable-model-invocation: true`，不会自动注入 `<skills>`，**必须手动 `read_file` 读取后再执行**；派 `Codex CLI` 时把对应步骤与 `CODING_STANDARDS.md` 路径写入 prompt）。

## 角色、分支与长期事实

- **主 agent（Antigravity）**：拆解、派单、汇总实证、逐图验收、PR 合入与清理，不亲自承担大段实现。
- **分支**：远程仅留 `main`；临时 PR 分支合入后自动删远程与本地引用。用户确认的纯文档微调可直接简洁提交 `main`。
- **SSOT 与防漂移**：长期文档放 `GLOSSARY.md` / `docs/`（含 `docs/adr/`）；开发过程（Spec/Ticket/验收）放 GitHub Issues（类型：`spec`/`ticket`/`bug`/`enhancement`/`refactor`/`chore`；状态：`ready-for-agent`/`in-progress`/`blocked`/`needs-human`）。实现偏离设计时，同一 PR 回写受影响文档/ADR。

## 验证坑位、合入门禁与清理

- **主 GUI 冒烟平台**：Linux `int2t@192.168.2.172`（`~/Projects/zotero-gloss`），拉取命令固定 `git fetch origin <branch> && git checkout -B <branch> FETCH_HEAD`，执行 `xvfb-run -a npm run smoke:gui`。完成后逐张用 `read_file` 查看全部 `*.png` 截图（视觉结论写入 PR）。
- **Worktree 依赖坑位**：隔离 worktree 无 `node_modules`，执行 `npm run verify` / `git push` 前临时 `mklink /J node_modules <主仓>/node_modules`，结束立即 `rmdir node_modules`。
- **自动合入门禁（全过即自动合入，否则贴 `needs-human` 并附 `.xpi` 与要点）**：
  1. `npm run verify`（`check` / `lint` **零报警：0 errors / 0 warnings，仓库底线** / `typecheck` / `typecheck:test` / `test` / `build`）与 CI 全绿；
  2. UI/交互/阅读器改动通过 Linux `Xvfb` 冒烟并逐图验收无异常；
  3. 独立双轴 `code-review` 无阻塞项；
  4. 无插件 ID / 配置前缀 / 数据迁移 / 对外接口破坏性变更，且涉及长期决策时已同步 ADR/文档提案。
- **合入后清理**：`gh pr merge --squash --delete-branch` → 清理子代理/worktree → `git worktree prune` → `git fetch --prune origin` → 删本地临时分支 → `git pull --ff-only origin main` → 删 `build/smoke*`（保留最新 `build/zotero-gloss-<version>.xpi`）。

## 硬边界与索引

- 保留 `LICENSE` 中 `sdyzjx` 与 `int2t05` MIT 版权声明；保持 `main` 受保护且远程分支干净。
- 索引：[GLOSSARY.md](./GLOSSARY.md) · [docs/adr/](./docs/adr/) · [docs/architecture.md](./docs/architecture.md) · [CODING_STANDARDS.md](./CODING_STANDARDS.md) · [PR 模板](./.github/pull_request_template.md)
