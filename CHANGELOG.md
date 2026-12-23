# Changelog

本项目重要变更按版本记录于此。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.5.0] - 2026-12-23

### Added
- 独立 Gloss（笺注）标识：`gloss@gloss.local`、`extensions.gloss.*`、`.gl-*` / `.glo-*` 与 Zotero 7–10 原生亮暗主题自适应。
- 文章脉络（Outline）接入 Zotero 阅读器原生左侧边栏，兼容茉莉花（Jasminum）大纲节点。
- 划词按钮支持自定义排序，并改为后台新建独立会话（`activate: false`）。
- 结论抽屉支持来源标识、手动重新生成/清空、固定工具栏、独立滚动与「展开 / 还原」。
- 设置页支持 300ms 防抖自动保存与 Windows Codex CLI 路径检测。
- 图表放大查看器改为 `transform` 自由平移缩放。
- 批注软删除工具（`delete_annotation`）与分层提示词/工具契约校验。
- 隔离 Profile GUI 冒烟 CLI（支持 Windows 与 Linux `Xvfb` 无头多场景截图验收）。
- CI、代码规范检查（`check-standards.mjs`）、独立双轴 Review 与发布自动化（`release.yml`）。

### Fixed
- 补回 Zotero 10 强制要求的 `applications.zotero.update_url`。
- 修复 Gecko 140 跨 docgroup `SecurityError`、原生侧栏切换同步（`#sidebarToggle`）与 `MutationObserver` 自触发循环。
- 统一脉络输入预算、超长论文抽页与重试反馈，修复结论公式渲染与异步竞态覆写问题。
