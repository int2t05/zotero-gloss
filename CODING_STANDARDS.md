# CODING_STANDARDS.md

供 `code-review` 的 Standards 轴读取。机械规则（旧命名空间/品牌色禁词、`docs/` 过程性文档拦截、`src/` 显式 `any` 棘轮、`src/web/` 禁 `window.alert()`、`chat.tsx`/`quick.tsx` 禁原生 `<select>`/`<details>`）已下沉至 [scripts/check-standards.mjs](./scripts/check-standards.mjs)（`npm run check`），代码格式与 LF 换行由 `.gitattributes` 与 Biome 强制基线校验（`npm run format:check`）。

## 1. 架构与宿主约束

- **对齐 Zotero 原生主题**：UI 表面色、边框、文字、强调色与字体优先使用 Zotero 7+ 原生语义变量与系统字体；仅在独立 iframe/弹窗无宿主变量时提供亮/暗 fallback，避免硬编码独立品牌色系。
- **配置读写集中**：UI 组件统一通过共享配置封装层读写 pref，避免散落裸字符串 pref key。
- **跨上下文安全**：`addon/content/` 面向 Zotero/Gecko 运行环境，新增 DOM/IPC 交互需明确处理空节点与权限/沙箱边界。
- **宿主样式隔离**：注入 Zotero 主窗口的样式（如 `tokens.css`）必须限定在插件类作用域（如 `:root.gl-tokens`），不得污染裸 `:root`；`ui.css` 仅限 `chat.html` / `settings.html` 引入，避免与主窗口 `panel.css` 的 `.gl-btn` 等类名冲突。
- **内部事件成对校验**：新增通知事件（如 `annotation-updated` / `annotation-deleted`）须确认存在真实消费者，避免发出无人监听的死事件；存量清理见 `#67`。

## 2. 类型棘轮（存量保留，仅禁新增）

- 全仓启用 TypeScript 全量最严格模式：`strict: true`（含 `noImplicitAny: true`）、`noImplicitReturns`、`noFallthroughCasesInSwitch`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitOverride`、`allowUnreachableCode: false`、`allowUnusedLabels: false`、`noPropertyAccessFromIndexSignature`、`exactOptionalPropertyTypes` 与 `noUncheckedIndexedAccess`。公共契约和模块边界须显式标注类型，简单局部辅助函数可依赖 TypeScript 推断。
- `npm run check` 用 TypeScript AST 逐文件统计 `src/` 下所有 `.ts` / `.tsx` 的显式 `any`，未列入基线的文件上限为 0，存量减少时同步下调上限。

## 3. 注释与简洁性

- 注释只解释非显而易见的意图、Zotero 宿主 quirk 或约束，避免复述代码行为。
- 涉及历史权衡或难以回滚的决策，写入 `docs/adr/`。
- **Anti-slop**：避免猜测未来需求的抽象、无意义的包装和冗余防御分支。将变通方案的注释视为重构信号，避免用注释长期掩盖问题。
