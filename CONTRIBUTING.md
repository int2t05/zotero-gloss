# 贡献指南

感谢关注 **Gloss（笺注）**！提交改动前请先阅读仓库根目录的 [AGENTS.md](./AGENTS.md) 与 [CODING_STANDARDS.md](./CODING_STANDARDS.md)。

## 本地开发与验证

```bash
npm ci               # 安装依赖
npm run verify       # check + lint + format:check + typecheck + typecheck:test + test + build
npm run build:public # 对外发布构建（严禁读取 .env 中的 API Key）
```

新克隆仓库后运行 `git config core.hooksPath .githooks` 以启用 `pre-push` 校验。

## 提交流程

1. 从 `main` 切出临时分支（请勿直推 `main`）。
2. 提交前确保 `npm run verify` 全绿；涉及 UI/阅读器改动时，建议运行 `npm run smoke:gui` 并检查全部输出截图。
3. 提交 PR 时按 [.github/pull_request_template.md](./.github/pull_request_template.md) 填写 `Summary` / `Evidence` / `Merge Danger`，并关联 Issue（`Closes #<id>`）。
4. 切勿在提交、Issue 或 PR 中粘贴任何 API Key 或个人隐私数据。

## 开源协议

本项目基于 `sdyzjx/zotero-coread-ai` 独立演进，遵循 MIT 许可证；详见 [LICENSE](./LICENSE)。
