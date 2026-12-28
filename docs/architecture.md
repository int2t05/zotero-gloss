# Gloss 架构说明

> 面向开发者与维护者，概述 `src/core`、`src/web` 与 `src/shared` 的分层、数据流与核心边界。

## 1. 分层结构

```mermaid
flowchart LR
  subgraph Web["src/web (Preact UI)"]
    chat["chat.tsx / reading.tsx / quick.tsx"]
    components["components.tsx + components/* + ui/*"]
    manager["sessions.tsx (会话管理)"]
    settings["settings.tsx + settings/* (6 组 11 Section)"]
  end
  subgraph Shared["src/shared (纯函数 / 协议)"]
    protocol["protocol.ts (GlossApi)"]
    sharedCore["api-models / chat-suggestions / reading-colors / note-format / question / markdown / selection-toolbar / local-commands / thinking-levels / tool-access / error-message / message-text"]
  end
  subgraph Core["src/core (Zotero 沙箱)"]
    platform["platform/* (index / config / context / events / db / json / reader-utils / navigation-tools / dev / polyfill* / ui/*)"]
    runtime["runtime/* (llm.ts / agents/* / mcp/{bridge,protocol}.ts)"]
    pdf["pdf/* (paper / paper-tools / text / mineru* / vision*)"]
    outline["outline/* (outline* / sdt-jump / ui/*)"]
    annotation["annotation/* (annotate / annotation-guard / annotation-tools)"]
    selection["selection/* (quick / quickcard / reader-hooks / region-select / selection-prompt / docked-toolbar)"]
    sessions["sessions/* (sessions.ts / store.ts / export.ts / prediction.ts)"]
    memory["memory/* (memory.ts / memory-tools.ts)"]
    integrations["integrations/* (index / common / library / web / local)"]
    prompts["prompts/* (index.ts / sections.ts)"]
  end
  Web -->|"GlossApi (Zotero.Gloss)"| platform
  platform --> runtime
  platform --> sessions
  sessions --> runtime
  sessions --> memory
  sessions --> integrations
  sessions --> prompts
  sessions --> platform
  selection --> annotation
  selection --> sessions
  selection --> pdf
  selection --> runtime
  outline --> pdf
  integrations --> pdf
  integrations --> annotation
  integrations --> memory
  integrations --> platform
  Core --> Shared
  Web --> Shared
```

- **构建入口**（`scripts/build.mjs`）：`src/core/platform/index.ts` → `addon/content/core.js`，`src/web/chat.tsx` → `addon/content/chat.js`，`src/web/settings.tsx` → `addon/content/settings.js`，`src/web/sessions.tsx` → `addon/content/sessions.js`。另有未打包静态页面/脚本 `addon/content/diagram.html` 与 `addon/content/diagram.js`（独立 Mermaid 图表查看器，支持自由平移、缩放与复制源码，由 `src/web/mermaid.ts` 打开；`scripts/build.mjs` 直接复制并仅对 HTML 本地引用追加 `?v=`）。
- **底座层**：
  - `src/core/platform/`：插件生命周期与组合根入口 `index.ts`（`GlossAddon` 实现 `GlossApi`）、平铺配置 `config.ts`（`extensions.gloss.*`）、论文上下文 `context.ts`、事件总线 `events.ts`、SQLite 连接与共享 `kv` 表 `db.ts`、JSON 提取 `json.ts`、阅读器查找/翻页 `reader-utils.ts` 与 `navigation-tools.ts`（`go_to_page`）、开发端点 `dev.ts`、运行时垫片 `polyfill.ts` / `polyfill-install.ts`，以及宿主 UI 壳 `ui/`（`dom.ts`（含 `showNotice`）、`icons.ts`、`mark.ts`、`panel.ts`、`pointer-drag.ts`、`save-file.ts`、`sessions-tab.ts`）。
  - `src/shared/`：无 Zotero 运行时依赖的纯逻辑与共享契约（`protocol.ts`、`api-models.ts`、`chat-suggestions.ts`、`reading-colors.ts`、`note-format.ts`、`question.ts`、`markdown.ts`、`selection-toolbar.ts`、`local-commands.ts`、`thinking-levels.ts`、`tool-access.ts`、`error-message.ts`（统一 `errorMessage` 纯函数）、`message-text.ts`（统一 `messageText` 纯函数））。其中 `protocol.ts` 仅含类型定义（构建时完全擦除）。
  - `src/core/runtime/`：模型目录与调用 `llm.ts`、统一会话包装与本地 CLI 适配器 `agents/`（`engine-session.ts`、`engine-types.ts`、`engine.ts`、`event-translator.ts`、`parsers.ts`、`proc.ts`、`providers.ts`、`runner.ts`、`agy.ts`、`workspace.ts`），以及仅向外部 CLI 暴露的入站本地 MCP 桥 `mcp/`（`bridge.ts`、`protocol.ts`）。
- **业务模块**：
  - `src/core/pdf/`：原始 PDF 正文与图像渲染唯一通道（`paper.ts`、`paper-tools.ts`、`text.ts`（含 `charsText`）、`mineru.ts`、`mineru-parser.ts`、`vision.ts`、`vision-tools.ts`），不包含批注、脉络与会话聚合。
  - `src/core/outline/`：只读 AI 文章脉络（`outline.ts`、`outline-schema.ts`、`outline-prompt.ts`、`outline-anchor.ts`、`outline-geometry.ts`、原生阅读模式跳转反查 `sdt-jump.ts`）及侧栏视图 `ui/`（10 个文件）。
  - `src/core/annotation/`：Zotero 批注读写与软删除唯一入口（`annotate.ts`、`annotation-guard.ts`、`annotation-tools.ts`，含划词浮卡图片批注追加评语 `appendPaperAnnotationComment`）。
  - `src/core/selection/`：阅读器侧交互编排（`quick.ts`、`quickcard.ts`、`reader-hooks.ts`、`region-select.ts`、`selection-prompt.ts`、`docked-toolbar.ts`（窄屏停靠时调整阅读器工具栏 `#numPages` 与左组间距样式）），仅支持 PDF 区域框选。
  - `src/core/sessions/`：聊天会话持久化 `store.ts`（`gloss.sqlite` 的 `sessions` / `messages` 表，提供跨论文计数与检索 `countSessionsForPapers` / `searchSessions`）、输入补全请求构造 `prediction.ts`（`PredictionJob`、`userText` 与 `predictionInput`）与流式运行时编排 `sessions.ts`（`SessionRuntime` / `SessionManager`，负责单空会话复用与自动生成标题，提供 `listAll` / `removeMany` / `removeEmpty` / `exportMarkdown`，由 `export.ts` 序列化会话 Markdown；文章脉络导出 `outlineToMarkdown` 位于 `src/core/outline/outline-schema.ts`）。
  - `src/core/memory/`：按论文隔离的 Markdown 记忆读写与后台沉淀（`memory.ts`、`memory-tools.ts`）。
  - `src/core/integrations/`：薄工具注册表 `index.ts`（`buildTools()` 校验重名并在执行时检查[工具权限](./adr/0013-tool-access.md)）与共享类型 `common.ts`，下辖 `library/`（`library-tools.ts`）、`web/`（`web.ts`、`academic.ts`、出站 HTTP/SSE MCP 客户端 `web-client.ts`、`web-tools.ts`）与 `local/`（`local-tools.ts`、`local-process.ts`）。
  - `src/core/prompts/`：分层系统提示词装配（`index.ts`、`sections.ts`）。
- **Web UI（`src/web/`）**：运行在独立 iframe/dialog 中的 Preact 界面，经强类型 `getApi(): GlossApi` 与核心通信。
  - 主界面与共享逻辑：`api.ts`、`chat.tsx`、`chat-sessions-sync.ts`、`prediction.ts`（600 ms 输入补全防抖调度与首行/长度过滤）、`reading.tsx`（`正文` 只读 / `批注` 检索、编辑与软删除标签页）、`quick.tsx`、`markdown.tsx`、`mermaid.ts`、`session-hooks.ts`、`theme.ts`、`turn-groups.ts`。
  - 组件库：`ui/`（`Button`、`Chip`、`Collapsible`、`Dropdown`、`Icon`、`Menu`、`Notice`、`index.ts`）、`components/`（`Composer.tsx`、`tool-meta.ts`）与重导出入口 `components.tsx`。
  - 会话管理页：工具菜单「Gloss 会话管理」与侧栏更多菜单「管理全部会话」均可进入。`GlossAddon.openSessions()` 调用 `src/core/platform/ui/sessions-tab.ts`（`SessionsTab.open()`）创建或复用独立标签页，在 iframe 中加载 `sessions.html`。`sessions.tsx` 通过 `context.last()` 获取最近文献，`sessions-logic.ts` 处理筛选和选择状态。行内「打开」调用 `openSession(id)`，先校验文献并激活会话，再复用阅读器或打开主 PDF；无 PDF 或打开失败时定位文库条目。刷新上下文并显示侧栏后发送 `open-session`。侧栏收到 `sessions-changed` 后刷新列表，当前会话被删除时回退到其他会话或空态。
  - 设置页：`settings.tsx` 薄外壳将 `settings/` 下的 11 个独立 Section 组件组织为 6 个分组（模型与引擎：`ModelsSection`；对话与回答：`ChatSection`；文章脉络：`OutlineSection`；划词与批注：`AnnotationSection`、`SelectionSection`；外部增强：`MinerSection`、`WebMcpSection`、`WebSearchSection`；工具权限与工作区：`ToolAccessSection`、`LocalToolsSection`、`WorkspaceSection`），共享辅助为 `controls.tsx` 与 `sources.ts`。
- **单向依赖与工具集**：`src/core` 不依赖 `src/web`，`selection` 不依赖 `outline`，`pdf` 不依赖 `annotation`/`outline`/`sessions`/`memory`，`memory` 不依赖 `sessions`/`store`/`ui`，`outline` 零依赖 `annotation` 且零批注写入，全仓无文件级循环依赖；`src/core/platform/index.ts` 承担插件组合根角色，`.saveTx(` / `.erase(` 写口仅限 `src/core/annotation/annotate.ts`（硬禁边、零环与单点写口均由 `scripts/check-standards.mjs` AST 守卫校验；注：上方 Mermaid 图仅示主业务调用方向，`integrations/common.ts` 等共享契约存在目录级复用，`selection` → `sessions` 为纯类型依赖，`sessions` → `platform/ui/save-file.ts` 为单向叶子 UI 复用）。`buildTools()` 默认注册 19 个内置工具（`paper` 3、`vision` 1、`annotation` 6、`navigation` 1、`library` 1、`memory` 2、`web` 5），按需挂载 `local` 工具集 3 个工具（`read`、`edit`、`bash`），共 22 个。
- **类型与静态检查**：全仓启用 TypeScript 全量严格模式（含 `verbatimModuleSyntax` 与 `noUncheckedSideEffectImports`）与 Biome 严格规则集（含 `noExplicitAny: "error"`，纳入 `typings/`），配合 `scripts/check-standards.mjs`（`SCAN_DIRS` 含 `typings/`）对 `src/`、`test/`、`typings/` 与 `scripts/*.d.mts` 执行 AST 显式 `any` 零上限校验，保持 0 处显式 `any`。

## 2. 双引擎会话模型

OpenAI 兼容 API 沿用来源 ID `deepseek` 和原偏好键。默认地址 `https://api.deepseek.com`（含留空或尾斜杠）且未填写模型列表时提供内置模型。自定义地址只展示用户填写或点选的 ID。任一地址显式配置列表后，按填写顺序去重，远端目录只提供候选。设置页保存原始偏好，运行时只使用有效选择。已移除的 API 默认值解析到首个可选项，失效的会话模型优先跟随有效 API 默认值。自定义网关未选择模型时禁止 API 推理请求，CLI 选择独立保留。

`SessionRuntime`（`src/core/sessions/sessions.ts`）通过 `EngineSession`（`src/core/runtime/agents/engine-session.ts`）与统一 `AgentEngine` 接口（`src/core/runtime/agents/engine-types.ts`）解耦具体后端实现：

- **API 引擎（pi Agent）**：通过 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 调用 DeepSeek API，工具直接进程内执行。
- **CLI 引擎（Claude Code / Codex / Antigravity）**：`CliAgentEngine`（`src/core/runtime/agents/engine.ts`）实现 `AgentEngine` 接口，拉起本机 CLI 子进程并经 `src/core/runtime/mcp/bridge.ts`（`127.0.0.1:<httpServer.port || 23119>/gloss/mcp/<token>`）暴露工具集。
- **状态与快照**：`extractEngineSnapshot()` 与 `filterVisibleMessages()` 为纯函数，由 `test/agent-engine.test.ts` 覆盖。
- **中途切换 / 延迟建会话 / 附件锁定**：流式回答期间禁止在 API 与 CLI 引擎间切换，仅同类型引擎内的模型可原地更新；浏览文献时延迟建会话依赖 UI 显式传入 `createIfMissing = false`（`SessionManager.activeSessionId` 底层默认值为 `true`），在首次发送或主动选择模型/思考档位时才创建会话；每轮工具调用锁定在当前附件，会话自动生成标题，长期精读结论统一沉淀至论文记忆。

### 待发消息

每个 SessionRuntime 独立保存内存队列。入队时固定文本、图片和附件目标，切换会话或关闭面板后仍按原会话顺序发送。停止只中断当前轮，立即发送会把选中项移到队首并中断当前轮，等待引擎退出后再发送。引擎未接收的失败项留在队首，用户可重试或移除。删除会话或退出 Zotero 后不保留待发项。

### 撤销用户消息

用户确认撤销后，当前会话删除所选用户消息及其后的全部消息，包括助手回答和工具结果。若该会话仍有待发消息，须先处理待发项。撤销期间暂停接收新消息与队列调度，先中止当前回答，等待引擎退出和此前的持久化写入完成。

截断历史、更新消息数和清除该会话的 `cli:<sessionId>` 绑定在同一数据库事务内完成。提交成功后更新内存历史，下次使用 CLI 时根据保留的历史重建原生会话。输入框保留已有草稿，在末尾追加被撤销的用户消息原文（含文本引用），不回填图片。若已切换会话，不向其他会话回填。

撤销取消尚未完成的自动标题生成，并清空该会话全部待沉淀和待重试的记忆轮次，包括截断点之前的轮次。已写入的会话标题和论文记忆保持不变。

### 论文记忆

`MemoryDistiller`（`src/core/memory/memory.ts`）按会话暂存新增文本问答，每轮最多保留问题前 4000 个字符、回答前 8000 个字符（按 UTF-16 代码单元计）。队列最多保留 16 轮，超出时移除最早一轮。个人库使用 Zotero 数据目录下的 `gloss/memory/<itemKey>.md`，群组库使用 `gloss/memory/<libraryID>/<itemKey>.md`，避免同名条目串读。记忆不写入 Zotero 数据库。API 和 Claude Code 在每次请求时把非空记忆加入系统提示。Codex 和 Antigravity 缺少可安全追加系统指令且保留原生续聊的已验证途径，仅提供显式记忆工具，不把记忆写入 CLI 工作区或拼接进用户消息。临时只读共享不提供记忆工具。

当新增两轮问答、切换论文、新建前台会话或点击「沉淀记忆」时，后台防抖后用原轮次模型额外发起无工具的文本请求，可能产生费用。仅 API 和支持原生禁用工具的 Claude Code 可自动沉淀。Codex 和 Antigravity 跳过沉淀，不改用其他模型。请求只包含整理指令、当前记忆与同一模型的新增问答文本（含用户引用），不附图片、思考过程、工具结果或历史会话。配置变更或会话销毁时取消待处理任务。后台仅接受能在新增问答中逐字找到的摘录，写入前复查文件内容，避免覆盖并发记录。单独授权 `memory_write` 或开启 Turbo 后，手动记录可发送「请记住：具体结论」。

### 聊天输入补全

「设置 → 对话与回答 → 输入补全」默认开启。聊天侧栏在非空草稿末尾停顿 600 毫秒后，向当前已配置的 API 模型发送一次无工具请求，可能产生费用。请求包含补全指令、未发送草稿末尾 500 个字符、当前文献标题前 300 个字符与摘要前 1200 个字符，以及本会话最近 4 条用户或助手消息各自末尾 600 个文本字符（含历史消息中的引用，均按 UTF-16 代码单元计）。不附加当前引用片、图片、思考过程、工具结果、论文记忆或其他会话。CLI、未配置模型或密钥、组合输入和流式回答期间均跳过，不切换到其他模型。

输入变化、失焦、切换会话或配置变化时取消预测并丢弃过期结果。Tab 采纳候选，Esc 忽略。预测失败时保持普通输入，候选不会自动发送或写入会话。

## 3. PDF 正文、文章脉络与批注

- **PDF 正文**：论文工具与文章脉络共用 `src/core/pdf/paper.ts#getPaperText`，读取本身不会上传。开启 MinerU 时先查 `gloss.sqlite` 的 `kv`（`src/core/platform/db.ts`），以 `mineru:<libraryID>/<attachmentKey>` 定位分页 Markdown，以文件修改时间和大小校验。缺失、失效或读取失败时使用内置提取。章节与搜索按物理页索引，缺页保留空位。清理只删除该前缀下的正文缓存，容量统计按记录值字节数计算。
- **解析与上传**：默认关闭。用户在工具菜单手动上传当前 PDF，或另行开启首次选中阅读器时的无缓存自动上传。`src/core/pdf/mineru-parser.ts` 使用 [官方 v4 批量接口](https://mineru.net/doc/docs/index_en.html) 的签名上传与 ZIP 分页 JSON，密钥仅用于任务接口。自部署服务使用 `POST /file_parse` 和 `results.paper.content_list`，仅支持 HTTPS 或本机回环 HTTP。取消与超时中止本地请求，不能撤回已发送的数据。
- **只读文章脉络**：`src/core/outline/outline.ts` 按附件维度缓存到 `kv`，流式解析 `outline-schema.ts`；侧栏固定在 Zotero 原生左侧栏（不支持原生侧栏时回退左侧停靠），通过 `sdt-jump.ts` 提供跳转 Zotero 原生阅读模式所需的最小结构树反查，不写入 Zotero 批注。重点下划线是否显示由偏好 `outlineMarksVisible` 决定，开启时逐条定位、逐条绘制；计数与各锚点的定位状态随图层保存，侧栏重建后据此补回，移除图层即取消定位。切换「重点」不重建顶栏和脉络树。侧栏实现位于 `src/core/outline/ui/`（`index.ts` 薄协调器、`reader-view.ts` 视图适配、`overlay.ts` SVG 叠加层、`outline-svg.ts` 仅提供 `makeSvgEl` 元素创建辅助、`tree-view.ts` 按文档生命周期创建的树视图（含关系曲线 `drawArcs`）、`native-sidebar.ts`、`menus.ts`、`types.ts`、`geometry-helpers.ts`（含 `evenodd` 挖洞路径计算 `buildEvenOddHolePath`）、`dom-helpers.ts`（含弹窗挖洞遮罩 `cutHoles` 与查看器背景/SDT 范围辅助））；纯几何/挖洞路径函数由 `test/outline-helpers.test.ts` 覆盖。
- **AI 批注授权与写入顺序**：系统提示与写工具描述要求只处理当轮明确授权的操作和对象。分析问题只读，简短确认仅指向紧邻的待执行清单，已完成批次不继承授权。自然语言授权由模型判断。高亮创建限制在当前论文内。代码对已有批注校验当前库、论文或附件归属、删除状态、外部来源与可编辑性。共享附件只暴露当前附件的批注读取。
- **批注变更**：`change_annotations` 原位修改颜色或替换标签。合并先核对同附件目标并补齐来源信息，切换高亮与下划线时先重建并核验新批注。两者均在核对来源未变化后才软删除。批次遇错停止，逐项返回成功、失败和未执行，已保存的目标不回滚。
- **批注与划词边界**：批注读写、归属校验与软删除均经 `src/core/annotation/` 完成（`annotation-guard.ts` 校验当前论文归属与可编辑性，`annotate.ts` 执行写入、图片批注追加评语与软删除）。阅读器侧划词工具栏、就地卡片与 PDF 区域框选由 `src/core/selection/` 编排，单向依赖 `annotation`、`sessions`（type-only）、`pdf` 与 `runtime`。
- **统一语义色**：`src/shared/reading-colors.ts` 定义锁定的 5 种标准色（黄 核心结论 / 蓝 背景与定义 / 紫 方法与机制 / 绿 证据与结果 / 红 缺口与局限）与三轴正交标签（章节 / 证据来源 / 可选动作，含单一来源 `AI_ASSIST_TAG`），贯穿脉络、划词、手动批注与 AI 批注。

## 4. 构建与测试

```bash
npm run verify       # check + lint + format:check + typecheck + typecheck:test + test + build
npm run typecheck    # TypeScript 严格检查
npm test             # 纯逻辑单元测试（node --test）
npm run build        # 构建正式包
npm run build:dev    # 开发构建（含 sourcemap 与 /gloss/eval）
npm run smoke:gui    # 本机 Windows / Linux（Xvfb）+ Zotero 隔离 Profile GUI 冒烟测试（产物见 build/smoke/，不进 CI）
npm run build:public # 公开分发包（不包含 .env API Key）
```

Linux GUI 冒烟在截图场景后追加主 Agent 多轮读论文和文章脉络生成。Node 主进程按需读取用户私有的 `smoke.env`，经本机回环转发器访问 HTTPS 模型服务。Zotero 隔离 Profile 使用临时凭据和合成样例。显式传入 `--benchmark` 时再导入哈希固定的开放论文，每篇按任务独立归档脱敏轨迹。两个场景分别报告 PASS、FAIL 或 SKIP，脱敏事件写入输出目录的 `trace.jsonl`，不记录隐式推理。配置与回放命令见 [README](../README.md#linux-真实推理冒烟)。

## 5. 架构决策记录（ADR）

长期架构边界与权衡统一沉淀在 [docs/adr/](./adr/)：

- [0001 — Standalone Gloss identity](./adr/0001-standalone-gloss-identity.md)
- [0002 — Dual-engine AgentEngine & local MCP bridge](./adr/0002-dual-engine-agent-and-mcp-bridge.md)
- [0003 — Outline in native left sidebar & in-place DOM](./adr/0003-outline-native-sidebar-and-in-place-dom.md)
- [0004 — GlossApi contract in runtime-free `src/shared`](./adr/0004-gloss-api-and-runtime-free-shared.md)
- [0005 — Scoped annotation guards & soft-delete](./adr/0005-scoped-annotation-guards-and-soft-delete.md)
- [0006 — GitHub Releases `updates.json` update channel](./adr/0006-github-releases-updates-json.md)
- [0007 — In-house UI primitives & design tokens](./adr/0007-in-house-ui-primitives-and-tokens.md)
- [0008 — Isolated Profile + Linux `Xvfb` GUI smoke testing](./adr/0008-isolated-xvfb-gui-smoke-testing.md)
- [0009 — Pluggable enhancements and scoped fs](./adr/0009-pluggable-enhancements-and-scoped-fs.md)
- [0010 — Five-color orthogonal tags and methodology-driven Outline](./adr/0010-five-color-orthogonal-tags-and-methodology-outline.md)
- [0011 — Per-paper Markdown Memory and Toolsets](./adr/0011-per-paper-md-memory-and-toolsets.md)
- [0012 — Module boundaries and read-only Outline](./adr/0012-module-boundaries-and-read-only-outline.md)（当前模块边界与只读脉络基准）
- [0013 — Gloss 内置工具执行授权](./adr/0013-tool-access.md)
