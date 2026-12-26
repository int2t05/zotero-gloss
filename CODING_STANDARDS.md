# CODING_STANDARDS.md

供 `code-review` 的 Standards 轴读取。机械规则（旧命名空间/品牌色与已退役标识禁词、`docs/` 过程性文档拦截、Markdown 相对死链校验、ADR-0012 AST 架构边界与文件级零环校验、ADR-0005 `.saveTx(` / `.erase(` 单点写口校验（仅限 `src/core/annotation/annotate.ts`）、`test/` 禁 `skip` / `todo`（平台专属测试移至 `test/linux/` 并由 `npm run test:linux` 运行）、`src/` / `test/` / `typings/` 显式 `any` 零上限 AST 校验、`src/web/` + `src/core/outline/` + `src/core/selection/` 禁 `alert()`、`chat.tsx`/`quick.tsx` 禁原生 `<select>`/`<details>`）由 [scripts/check-standards.mjs](./scripts/check-standards.mjs)（`npm run check`，`SCAN_DIRS` 含 `typings/`）强制校验；代码格式与静态规则（含 `noExplicitAny: "error"`、LF 换行并纳入 `typings/`）由 `.gitattributes` 与 Biome 基线校验（`npm run lint` / `npm run format:check`）。

## 1. 架构与宿主约束

- **对齐 Zotero 原生主题**：UI 表面色、边框、文字、强调色与字体优先使用 Zotero 7+ 原生语义变量与系统字体；仅在独立 iframe/弹窗无宿主变量时提供亮/暗 fallback，避免硬编码独立品牌色系。
- **配置读写集中**：UI 组件统一通过共享配置封装层读写 pref，避免散落裸字符串 pref key。
- **跨上下文安全**：`addon/content/` 面向 Zotero/Gecko 运行环境，新增 DOM/IPC 交互需明确处理空节点与权限/沙箱边界。
- **宿主样式隔离**：注入 Zotero 主窗口的样式（如 `tokens.css`）必须限定在插件类作用域（如 `:root.gl-tokens`），不得污染裸 `:root`；`ui.css` 仅限 `chat.html` / `settings.html` 引入，避免与主窗口 `panel.css` 的 `.gl-btn` 等类名冲突。
- **内部事件成对校验**：新增通知事件（如 `annotation-updated` / `annotation-deleted`）须确认存在真实消费者，避免发出无人监听的死事件。

## 2. 类型约束

- 全仓启用 TypeScript 全量最严格模式：`strict: true`（含 `noImplicitAny: true`）、`noImplicitReturns`、`noFallthroughCasesInSwitch`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitOverride`、`allowUnreachableCode: false`、`allowUnusedLabels: false`、`noPropertyAccessFromIndexSignature`、`exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax` 与 `noUncheckedSideEffectImports`。公共契约和模块边界须显式标注类型，简单局部辅助函数可依赖 TypeScript 推断。
- `src/`、`test/` 与 `typings/` 保持 0 处显式 `any`：Biome（纳入 `typings/`）强制启用 `noExplicitAny: "error"`（`npm run lint`），[scripts/check-standards.mjs](./scripts/check-standards.mjs) 通过 TypeScript AST 校验 `src/`、`test/` 与 `typings/` 下全部 `.ts` / `.tsx` 文件上限为 0（`npm run check`）。

## 3. 注释与简洁性

- 注释只解释非显而易见的意图、Zotero 宿主 quirk 或约束，避免复述代码行为。
- 涉及历史权衡或难以回滚的决策，写入 `docs/adr/`。
- **Anti-slop**：避免猜测未来需求的抽象、无意义的包装和冗余防御分支。将变通方案的注释视为重构信号，避免用注释长期掩盖问题。

## 4. 纯净审计（PR 前必扫）

PR 合入前对本次改动范围执行一次纯净审计，确保代码与文档读起来像“第一次写的”，无历史包袱与冗余残留：

- **A. 溯源残留**：
  - 标签式溯源：小节/括号不带版本或事件标签（如 `vX 新增` / `已观测` / `保留`）。
  - 正文嵌版本号：正文只陈述当前事实，不写“自 vX 起 / 之前是 X 现改为 Y”（演进归 git log 与 ADR）。
  - 按批次分组：删除溯源词后仍应按主题维度组织，而非按加入时间线分组。
- **B. 装饰与冗余**：
  - 装饰性 diagram / 注释：删掉后读者理解不减少的图或注释一律删除。
  - benchmark 角标当卖点：除非驱动当前决策，否则不堆砌排名/分数。
  - 重复 / 冗余：同一规则或常量单点定义、链式引用（如共享 `AI_ASSIST_TAG`），避免跨文件复制。
  - 特例 guard：避免用 `除非` / `注意` / `例外` / `HACK` 补丁数据结构，优先将分支纳入类型或字段定义。
- **C. 死内容**：
  - 死指令：声称“统一 / 一律 / 必须”的规则须确认全仓实际做到。
  - 死链接 / 过时引用：已删符号、旧类名、失效链接及时清理。
  - 死字段 / 死参数：全仓无消费者的配置、字段或参数及时删除。
- **D. doc/impl 裂隙**：
  - 校验项与动作不对应：每个校验项有真实产出源，每个关键动作有对应校验。
  - 产物路径与清单不同步：文档清单、ADR 索引与实际文件保持同步。
  - 跨实例共享结构 drift：多处共享同一接口/标题/顺序时命名一致。
  - 章节 / 编号跳号：编号连续无跳号或复用旧号。
- **E. 语言与平台残留**：
  - 语言混用：正文与 UI 叙述语言保持一致（代码标识符、枚举值、专有名词除外）。
  - 平台实现痕迹：特定工具/CI/平台的私有细节留在实现处，不混入通用规则与接口。
