# Gloss 内部架构重构记录与 PR 拆分方案

> 对应 GitHub Parent Spec `#7` 及子 Tickets `#8`–`#12`。本文档记录已完成的第一阶段零行为变更重构、验证结果与建议的 PR 拆分方式。

## 1. 重构目标与边界

- **零行为变更**：保留插件 ID（`gloss@gloss.local`）、配置前缀（`extensions.gloss.*`）、SQLite 表结构及 `.gl-*` / `--gl-*` CSS 命名空间。
- **分层收敛**：建立 Core ↔ Web 强类型协议契约，解耦会话层与具体 Agent 引擎，拆解大文件为高内聚子模块并补充纯函数单测。

## 2. 已完成改动清单

### PR 1（契约与引擎解耦 · 对应 `#8`, `#9`）

| 文件 | 变更说明 |
| --- | --- |
| `src/shared/protocol.ts` | 新增 `GlossApi`、`Subscribable`、`ReadingApi`、`QuickApi`、`CliApi` 等共享契约（纯类型，零 Zotero 依赖）。 |
| `src/core/index.ts` | `GlossAddon implements GlossApi`。 |
| `src/web/api.ts` | `getApi(): GlossApi` 与 `subscribe<T>(emitter: Subscribable<T>, fn)` 强类型化。 |
| `src/web/chat.tsx` / `reading.tsx` / `settings.tsx` | 修复 `GlossApi` 暴露出的可空与联合类型守卫问题。 |
| `src/core/agents/engine-types.ts` | 新增最小 `AgentEngine` 接口、`AgentEngineState` 及纯函数 `extractEngineSnapshot` / `filterVisibleMessages`。 |
| `src/core/agents/engine.ts` | `CliAgentEngine implements AgentEngine`。 |
| `src/core/sessions.ts` | 移除 `Agent \| CliAgentEngine` 联合类型与 `instanceof CliAgentEngine` 耦合，改用 `AgentEngine`。 |
| `test/agent-engine.test.ts` | 新增 3 条纯函数单元测试。 |

### PR 2（文章脉络侧栏拆分 · 对应 `#10`）

| 文件 | 变更说明 |
| --- | --- |
| `src/core/ui/outline/types.ts` | 抽离侧栏常量与内部接口（`OutlineHost`, `Box`, `Guide`, `PopTarget`, `MarkItem`, `Geometry`, `Mode`）。 |
| `src/core/ui/outline/geometry-helpers.ts` | 抽离纯几何与标签辅助函数（`rectSig`, `isInsideBox`, `buildEvenOddHolePath`, `anchorLabel`）。 |
| `src/core/ui/outline/dom-helpers.ts` | 抽离 DOM 挖洞、查看器背景探测与 SDT 文本范围定位辅助函数。 |
| `src/core/ui/outline/index.ts` | 迁入 `OutlineGutter` 主协调器并复用上述子模块。 |
| `src/core/ui/outline-gutter.ts` | 保留为薄重导出入口，调用方无需改动。 |
| `test/outline-helpers.test.ts` | 新增 4 条纯几何/挖洞路径单元测试。 |

> 后续可继续从 `src/core/ui/outline/index.ts` 渐进抽离 `menus.ts`、`popup.ts`、`layout.ts`、`tree.ts`、`overlay.ts`（建议配合 Zotero 实机手测小步提交）。

### PR 3（设置页、组件与配置访问收敛 · 对应 `#11`）

| 文件 | 变更说明 |
| --- | --- |
| `src/core/config.ts` | 保留平铺 `extensions.gloss.*` 配置键不变，新增类型安全的 `getSetting<K>` / `setSetting<K>`。 |
| `src/web/components/tool-meta.ts` | 抽离工具标签、图标、参数摘要、消息文本/图片提取与时间格式化。 |
| `src/web/components/Composer.tsx` | 抽离聊天输入栏组件 `Composer`。 |
| `src/web/components.tsx` | 保留统一重导出门面，外部调用方无需改动。 |
| `src/web/settings/controls.tsx` | 抽离 `Field`、`Toggle`、`Status`、`LEVEL_*`、格式化与解析辅助。 |
| `src/web/settings/sources.ts` | 抽离 `SourceId`、`SourceDef`、`SOURCES`、`sourceOf`。 |
| `src/web/settings.tsx` | 复用 `./settings/controls` 与 `./settings/sources`，精简主文件体积。 |

### PR 4（文档与收口 · 对应 `#12`）

| 文件 | 变更说明 |
| --- | --- |
| `docs/architecture.md` | 更新分层示意图、目录说明、`AgentEngine` 契约与构建命令。 |
| `docs/refactor-plan-2026.md` | 本文档：记录改动、验证证据与 PR 拆分建议。 |

## 3. 验证结果

2026-12-22 本地实测（Windows / PowerShell）：

- `npm run typecheck`：通过（0 错误）
- `npm test`：通过（89/89，含新增 7 条单测）
- `npm run build`：通过（产出 `build/zotero-gloss-0.5.0.xpi`）
- `npm run build:public`：通过（产出 `build/zotero-gloss-0.5.0.xpi`）
- **未验证项**：Zotero 实机 GUI 交互（脉络停靠/拖拽、选区弹窗、框图提问、设置页保存与 CLI 检测），合入前建议按常规手测一次。

## 4. 注意事项

- 本次重构**未执行 `git push`**，所有改动保留在本地工作区，待确认后按上述 4 个 PR 切分支提交。
- 涉及模块迁移与类型边界调整，按 `AGENTS.md` 自动合并门槛（净改动 `<= 300` 行且仅限局部模块），PR 2 建议走人工审阅。

## 5. 第二阶段重构（`refactor/outline-and-settings-split`）

| 文件 | 变更说明 |
| --- | --- |
| `src/core/ui/outline/menus.ts` | 抽离 `createModelBar`、`positionOutlineMenu`、`populateModelMenu`、`populateThinkingMenu`。 |
| `src/core/ui/outline/index.ts` | 移除已抽离的菜单实现与未使用 import `refreshAgyModels`。 |
| `src/web/settings/WorkspaceSection.tsx` | 抽离 CLI 工作区管理区块。 |
| `src/web/settings/ReadingSection.tsx` | 抽离阅读与回答、文章脉络、网络搜索、批注与颜色、划词操作区块。 |
| `src/web/settings.tsx` | 复用上述两个区块组件。 |
