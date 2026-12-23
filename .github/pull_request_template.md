## Summary

<用最小视图说明改动：tree / diff-sketch / call-tree / pseudocode / Mermaid，使用 `GLOSSARY.md` 术语>

Closes #

## Evidence

- **Before:** <修复前现象 / 失败输出 / 截图>
- **After:** <修复后输出 / 截图>

自动验证：
- [ ] `npm run check`
- [ ] `npm run lint`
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

**Blast Radius:** <影响范围简述>

## Code Review（PR 前必审）

- [ ] Standards 轴（对照 [CODING_STANDARDS.md](../CODING_STANDARDS.md)）
- [ ] Spec 轴（对照关联 Issue）
- [ ] ADR / 长期文档同步（若涉及架构/契约/持久化/发布/测试基建决策或术语变化，已提议并同步 `docs/adr/`、`GLOSSARY.md` 或 `docs/architecture.md`；否则注明「不涉及」）
- 若因客观原因跳过，注明未审查项及原因：
