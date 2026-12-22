# CODING_STANDARDS.md

供 `code-review` 的 Standards 轴读取。不重复 `code-review` 内置的通用坏味道基线，也不重复 `tsconfig.json` 已强制开启的规则。

## 1. 工具暂未拦住的硬规则

- **独立命名空间**：禁止新增 `coread`、`zoteropi`、`zotero-pi-agent`、`.zp-*`、`--zp-*`、`.zpo-*`、`--zpo-*`、`.zpi-*` 或 `coread.doosam.uk` 标识（MIT `LICENSE` 版权行除外）。新代码统一使用 `gloss` / `extensions.gloss.*` / `.gl-*` / `--gl-*`（文章脉络为 `.glo-*` / `--glo-*`）。
- **对齐 Zotero 原生主题**：UI 表面色、边框、文字、强调色与字体优先使用 Zotero 7+ 原生语义变量与系统字体；仅在独立 iframe/弹窗无宿主变量时提供亮/暗 fallback，禁止硬编码独立品牌紫蓝渐变色系。
- **配置读写集中**：不要在 UI 组件里散落裸字符串 pref key，统一通过共享配置封装层读写。
- **跨上下文安全**：`addon/content/` 面向 Zotero/Gecko 运行环境，新增 DOM/IPC 交互需明确处理空节点与权限/沙箱边界。

## 2. 棘轮清单（存量不一次重写，仅禁新增）

- **隐式 `any`**：`tsconfig.json` 当前为 `noImplicitAny: false`（存量保留，后续逐步收紧）。**新增函数参数、返回值与公共接口必须显式标注类型，禁止新增无理由的 `any` 或 `as any`。**
- **硬编码主题色**：UI 主题中的紫色系硬编码（`#6d5bd0`、`#a497ff`）已清理完毕，禁止重新引入（Zotero 原生批注色 `#a28ae5` 等语义色常量除外）。

## 3. 注释底线

- 不写解释“做了什么”的冗余注释；注释只解释非显而易见的意图、Zotero 宿主 quirk 或约束。
- 不拿注释当临时 workaround 遮羞布；涉及历史权衡或难以回滚的决策，写入 `docs/adr/`。
