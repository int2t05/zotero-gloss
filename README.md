<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Gloss 笺注 logo" />
</p>

<h1 align="center">Gloss · 笺注</h1>

<p align="center"><b>独立演进的 Zotero 7–10 论文精读辅助插件</b><br />
文章脉络引导注意力 · 划词 / 框图就地提问 · 结构化批注 · 原生亮暗主题自适应</p>

<p align="center">
  <a href="https://github.com/int2t05/zotero-gloss/actions/workflows/ci.yml"><img src="https://github.com/int2t05/zotero-gloss/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/int2t05/zotero-gloss/releases/latest"><img src="https://img.shields.io/github/v/release/int2t05/zotero-gloss?label=release" alt="Release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/int2t05/zotero-gloss" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Zotero-7%E2%80%9310-CC2936" alt="Zotero 7-10" />
</p>

<p align="center">
  <a href="https://github.com/int2t05/zotero-gloss/releases/latest">下载最新版 .xpi</a> ·
  <a href="#配置与模型来源">模型来源与配置</a> ·
  <a href="#开发与构建">开发与构建</a> ·
  <a href="./CHANGELOG.md">更新日志</a> ·
  <a href="./CONTRIBUTING.md">参与贡献</a>
</p>

---

## 核心定位

Gloss（笺注）围绕论文结构引导注意力，在 PDF 阅读器中支持上下文追问与结构化批注，并自动跟随 Zotero 7+ 原生亮/暗主题。

- **Outline（文章脉络）**：按逻辑角色拆解论文结构并锚定到原文段落与页码，点击即定位跳转（含 Zotero 原生阅读模式），支持重点句下划线；只读展示，不写入 Zotero 批注。
- **Selection Query / Region Query（划词与框图提问）**：选中文字或框选图表/公式发起上下文提问，支持翻译、解释、总结与追问。
- **Annotation（结构化批注）**：将理解沉淀为 Zotero 条目的高亮、下划线与区域截图批注，统一 5 色语义与三轴正交标签。
- **Standalone Identity（独立标识）**：使用独立插件 ID（`gloss@gloss.local`）、配置前缀（`extensions.gloss.*`）与样式命名空间（`.gl-*` / `.glo-*`），可与上游插件在同一 Zotero 实例中共存且互不覆盖配置。

## 快速开始

1. **下载**：从 [GitHub Releases](https://github.com/int2t05/zotero-gloss/releases/latest) 下载 `zotero-gloss-<版本>.xpi`。如果浏览器把 `.xpi` 当成扩展打开，请右键「链接另存为」。
2. **安装**：Zotero → 工具 → 插件 → 右上角齿轮 →「从文件安装插件…」，选择下载的 `.xpi`。
3. **配置模型**：打开 **Zotero 设置 → Gloss**（或菜单 **工具 → Gloss 设置…**），填入你自己的 DeepSeek API Key，或启用本机已登录的 Claude Code / Codex / Antigravity CLI。
4. **开始精读**：打开任意 PDF，在左侧使用「文章脉络」；划词发起解释/翻译/追问；`⌘/Ctrl + Shift + L` 打开聊天面板，`⌘/Ctrl + Shift + K` 框图提问。

## 配置与模型来源

发布的安装包**不携带任何 API Key**。API Key 保存在本机 Zotero 偏好设置（`extensions.gloss.apiKey`）中。

| 来源 | 说明 |
| --- | --- |
| DeepSeek API | DeepSeek V4.1 Flash（`deepseek-flash`，默认）与 V4 Pro，可自行添加其他模型 ID |
| Claude Code | 调用本机 `claude` CLI（使用其登录账号）；通过本地一次性 MCP 桥暴露插件工具 |
| Codex | 调用本机 `codex` CLI；只读沙箱并仅批准 Zotero MCP 工具 |
| Antigravity | 调用本机 `agy` CLI；需在设置页安装配套工具插件 |

- **MCP 端点**：插件在 Zotero 本地服务器（`127.0.0.1:23119`）上提供无状态端点 `/gloss/mcp/<token>`。
- **数据存储**：会话历史与脉络缓存保存在 `<Zotero 数据目录>/gloss.sqlite`；CLI 工作区位于 `<Zotero 数据目录>/gloss/papers/`。

## 独立标识与主题约定

- **插件 ID**：`gloss@gloss.local`
- **配置前缀**：`extensions.gloss.*`
- **样式命名空间**：`.gl-*` / `--gl-*`（面板与划词 UI）、`.glo-*` / `--glo-*`（文章脉络）
- **全局对象**：`Zotero.Gloss`
- **主题策略**：优先使用 Zotero 7+ 原生语义变量（`--material-background`、`--material-toolbar`、`--fill-primary`、`--fill-secondary`、`--material-border`、`--accent-blue` / `AccentColor`）与系统字体（`message-box`），并为独立 iframe 与弹窗提供亮/暗 fallback。

## 开发与构建

```bash
npm ci              # 安装依赖
npm run verify      # check + lint + format:check + typecheck + typecheck:test + test + build
npm run typecheck   # TypeScript 检查（tsc --noEmit）
npm test            # node --test test/*.test.ts 单元测试
npm run build       # 构建正式包 build/zotero-gloss-<version>.xpi
npm run build:dev   # 构建开发包（含 sourcemap 与 POST /gloss/eval 调试端点）
npm run smoke:gui   # 本机 Windows / Linux（Xvfb）+ Zotero 隔离 Profile GUI 冒烟测试（产物见 build/smoke/，未纳入 CI）
npm run build:public # 对外发布包（严禁读取 .env 中的 API Key）
```

> 本地开发可在 `.env` 中设置 `DEEPSEEK_API_KEY`（已被 `.gitignore` 忽略）。打包时若存在 `.env`，`npm run build` 会将其写入包内默认偏好；切勿分享包含 Key 的构建产物，对外分发请务必使用 `npm run build:public`。

### Linux 真实推理冒烟

Linux 上运行 `xvfb-run -a npm run smoke:gui` 时，若已配置 `~/.config/zotero-gloss/smoke.env`，最后两个场景会调用真实模型，可能产生多次计费请求。主 Agent 会多轮调用工具读取自动生成的样例论文，随后测试文章脉络生成。请使用支持 OpenAI Chat Completions 流式响应和工具调用的模型。

配置文件须为当前用户所有的普通文件，权限为 `600`。按 Node.js `util.parseEnv` 格式分别填写 `API_KEY`、`OPENAI_BASE_URL`（HTTPS 基址，如 `https://example.org/v1`）和 `OPENAI_MODEL`。请将凭据留在该文件中。冒烟构建不嵌入仓库 `.env` 的密钥。

- 缺少文件时默认显示 `SKIP`。配置无效会失败。CI 和非 Linux 环境默认跳过真实推理。
- `npm run smoke:gui -- --offline` 完全跳过专用配置读取和真实推理。保留隔离 Profile 时请用 `--keep --offline`。
- `npm run smoke:gui -- --live-llm` 强制运行，缺配置或平台不支持时失败。真实推理禁止 `--keep`。
- `node scripts/smoke-trace.mjs` 查看本轮脱敏记录，可加 `--step N` 定位步骤，或用 `--file PATH` 指定文件。默认产物 `build/smoke/trace.jsonl` 不含隐式推理内容，下次冒烟会清空输出目录。Linux 另保留最近一次有记录的真实运行，通过 `node scripts/smoke-trace.mjs --file ~/.local/state/zotero-gloss/smoke/trace.jsonl --step 1` 读取。离线运行不覆盖归档。
- 主 Agent 最多 8 次推理，仅开放论文概览、正文读取、检索和批注读取。脉络阶段最多 2 次推理，校验生成内容、页码和缓存回读。只对可信代码运行带密钥的测试。

[提示词评测与调优](docs/prompt-evaluation.md) 支持内置模板、全部 22 个工具的正反例、单题复跑和离线 trace 对比。仅显式运行 `node scripts/smoke-prompts.mjs --live` 才会启动该套评测。

**单次提示词实验**（在仓库根目录运行）。第一条离线导出模板。外部 LLM 编辑临时文件后，第二条用配置好的 Linux 账户发出一次计费请求。原样运行可检查导出和回填。请在空目录中保存候选，避免覆盖已有文件。

~~~sh
DIR=$(mktemp -d)
node scripts/prompt.mjs get translate > "$DIR/candidate.md"
node scripts/smoke-prompts.mjs --live --case translate --prompt-file "$DIR/candidate.md" --json
~~~

返回的 `score` 是本次均分，`results[0].trace` 指向可回放的记录。候选会发送给模型并留在脱敏记录中，请勿写入敏感内容。外部调用方负责迭代、预算和选择版本。详见[接口及退出码](docs/prompt-evaluation.md#单次实验接口)。

#### Linux 论文基准与提示词回归

`xvfb-run -a npm run smoke:gui -- --benchmark` 在常规三轮问答（引用、上下文、检索）和脉络测试外追加六项真实任务。需要 Linux、curl 和上述私有配置，禁止 CI、`--offline` 和 `--keep`。每篇最多额外 8 + 2 次计费请求。模型会收到公开论文文本。首次从 PLOS 下载 CC BY 原文到 `~/.cache/zotero-gloss/papers/`，每次核验 SHA-256。版本变化时先人工核对原文和题目。

| 论文 | 主 Agent 任务 | 另一任务 |
| --- | --- | --- |
| [Holt-Lunstad 等，2010](https://doi.org/10.1371/journal.pmed.1000316) | Meta 分析摘要的研究数与 OR | 生成社会关系与死亡风险脉络 |
| [Piwowar 等，2007](https://doi.org/10.1371/journal.pone.0000308) | 表 1 的数据共享分组计数 | 生成数据共享与引用率脉络 |
| [Bhasin 等，2008](https://doi.org/10.1371/journal.pone.0001435) | 定位基因表达实验的百分比与 LOD | 生成性别差异与 eQTL 脉络 |

运行打印的目录保留在 `~/.local/state/zotero-gloss/bench/`，含模型、Git 提交、题集清单与每项脱敏轨迹，按需手动清理。用干净提交分别运行基线和候选提示词，保持模型相同，重复运行观察波动。将两次目录赋给 RUN 和 BASE 后离线复盘。

```sh
node scripts/bench-score.mjs "$RUN" "$BASE"
node scripts/smoke-trace.mjs --file "$RUN/pone.0000308/agent/trace.jsonl" --step 3
node scripts/smoke-trace.mjs --file "$RUN/pmed.1000316/outline/trace.jsonl"
```

省略 BASE 查看单次得分。六项等权，缺失计零。各项每条 20 分。

- Agent 检查宿主验收、检索命中后读目标页、该页证据、答案顺序、物理页引用。
- 脉络检查宿主验收（含缓存）、节点结构、页码范围、主题词组覆盖、引文和图表说明原页匹配（按命中比例计分，忽略大小写和空白）。失配按深度优先编号和页码列出。

冒烟 PASS 代表流程执行成功，质量得分单独报告。回放失分步骤时对照请求、工具结果和最终输出，检查额外断言和论证关系。规则无法判断所有语义错误，也无法消除采样波动。

### 仓库结构

```text
addon/                 插件清单（manifest.json）、bootstrap.js、prefs.js 及静态资源
assets/logo.svg        Gloss（笺注）几何品牌图标
docs/                  长期架构文档与 docs/adr/ 架构决策记录
scripts/build.mjs      esbuild 打包脚本（产出 XPI）
src/core/              运行在插件沙箱中的核心逻辑（platform / runtime / pdf / outline / annotation / selection / sessions / memory / integrations / prompts）
src/web/               聊天、阅读详情、设置、划词等 Preact 界面（含 ui / components / settings 分模块组件）
src/shared/            核心与界面共享的契约、纯函数、配色与思考等级定义
test/                  node --test 单元测试
```

## 开源与致谢

本项目遵循 MIT 许可证；[LICENSE](./LICENSE) 声明版权（`int2t05`）。

[![OctoCounts](https://api.octocounts.com/badge/int2t05/zotero-gloss/branch/main)](https://octocounts.com/github/int2t05/zotero-gloss/tree/main)
