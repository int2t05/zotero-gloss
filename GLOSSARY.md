# Gloss

Gloss（笺注）是一款独立演进的 Zotero 论文精读辅助插件，围绕论文结构引导注意力，支持上下文提问与结构化批注。

## Language

**Gloss**:
本 Zotero 插件的唯一产品名与独立标识（中文名：笺注），与上游项目完全隔离。
_Avoid_: CoRead AI, 伴读, Zotero Pi

**Outline**:
围绕论文结构生成的只读注意力引导脉络，固定嵌入 Zotero 原生左侧栏，用于定位核心论点、显示原文重点下划线并跳转至对应页面（含 Zotero 原生阅读模式）；只读展示，不写入 Zotero 批注。
_Avoid_: 文章导航, 思维导图

**Selection Query**:
基于 PDF 中选中文本发起的上下文追问。
_Avoid_: 伴读提问

**Region Query**:
基于 PDF 中框选图像、公式或表格区域发起的上下文追问。
_Avoid_: 截图问答

**Annotation**:
由插件写回 Zotero 条目的结构化高亮或下划线，遵循统一 5 色语义（黄结论、蓝定义/边界、紫机制/方法、绿证据/结果、红缺口/局限）与三轴 `Orthogonal Tags`，评语采用 `[前缀] 一句话` 短评。
_Avoid_: AI 备注, 彩虹批注

**Orthogonal Tags**:
与颜色语义正交、互不重复的三轴纯文本批注标签：章节（如 `S1-2`）、证据来源（`作者原文` / `实验事实` / `我的推断` / `待核实`）、可选动作出口（`追原文献` / `术语` / `可复用` / `AI辅助`）。
_Avoid_: 脉络标签, 颜色同义标签

**Standalone Identity**:
独立于上游插件的产品名、插件 ID、配置前缀、样式命名空间与分发渠道组合，确保可与原版共存。
_Avoid_: 复用原 ID

**Memory**:
按单篇论文严格隔离的极简持久化 Markdown 文件（Zotero 数据目录下的 `gloss/memory/<itemKey>.md`，群组库为 `gloss/memory/<libraryID>/<itemKey>.md`，不写入 Zotero 数据库），由后台异步沉淀子代理增量合并维护，仅保留已确认结论、已核查事实/疑点与待跟进问题。
_Avoid_: 会话总结, 子笔记, 全局记忆

**Toolsets**:
按职责分组的工具暴露模型：始终启用精简的 Core 深模块工具集（论文本体、看图、批注/导航、文献库与记忆），联网增强与 MinerU 解析等扩展能力以可拔插 MCP 插件按需开启，避免每轮请求注入无关工具 schema。
_Avoid_: 全量工具平铺
