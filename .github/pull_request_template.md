## Summary

<用最小视图说明改动：tree / diff-sketch / call-tree / pseudocode / Mermaid，使用 `GLOSSARY.md` 术语>

Closes #

## Evidence

- **Before:** <修复前现象 / 失败输出 / 截图>
- **After:** <修复后输出 / 截图>

自动验证：
- [ ] `npm run check`
- [ ] `npm run lint`
- [ ] `npm run format:check`
- [ ] `npm run typecheck`
- [ ] `npm run typecheck:test`
- [ ] `npm test`
- [ ] `npm run build`

GUI Smoke Check（主平台：Linux 服务器 `Xvfb`，未在真实 GUI 验证时保持未勾选并说明原因）：
- [ ] `npm run smoke:gui`（Linux `Xvfb`）全场景 PASS
- [ ] 已逐张用 `read_file` 查看全部 `*.png` 截图（无裁切 / 错位 / 重叠 / 重复按钮 / 对比度异常）
- 逐图结论：

## Merge Danger

**Door:** <two-way | one-way>

**Blast Radius:** <低且可控 / 高 / 不明，简述影响范围>

`one-way`、影响范围高/不明，或涉及权限、向模型传递数据、批注清理、宿主注入时，标记 `needs-human`，禁止自动合入。

## Code Review（PR 前必审）

- [ ] Standards 轴（对照 [CODING_STANDARDS.md](../CODING_STANDARDS.md)）
- [ ] 纯净审计（对照 [CODING_STANDARDS.md](../CODING_STANDARDS.md) 第 4 节 A–E；无溯源/冗余/死内容/裂隙/混用残留）
- [ ] Spec 轴（对照关联 Issue）
- [ ] ADR / 长期文档同步（若涉及架构/契约/持久化/发布/测试基建决策或术语变化，已提议并同步 `docs/adr/`、`GLOSSARY.md` 或 `docs/architecture.md`；否则注明「不涉及」）
- 跳过任何必需审查或 GUI 检查时，标记 `needs-human`，禁止自动合入。注明跳过项及原因：
