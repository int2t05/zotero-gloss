# 提示词评测与调优

每次改提示词，先写出哪种用户任务应改变、哪种相邻任务必须保持原行为，再用同题 trace 核对。把改变的请求、首个偏离预期的步骤和负例回归结果放在一起看。用例和判据分别在 [内置任务](../scripts/prompt-fixtures.mjs)、[工具任务](../scripts/tool-cases.mjs) 和 [评分器](../scripts/prompt-score.mjs)。

## 两种实测

- [论文基准](../README.md#linux-论文基准与提示词回归) 从隔离 Zotero 实际执行读工具和脉络服务。关注取证顺序、数值和页码、引文原页匹配、缓存回读。自然语言选择工具时不要用明确指定工具名的论文题代替路由测试。
- 提示词评测从生产源码构建模板和工具定义，使用合成输入，每题只取一次模型响应。模拟的历史工具结果只提供前置证据。不会执行模型选择的工具，不连接 CLI、Zotero 用户库或实际搜索服务。CLI 题只测指令在 API 模型上的效果。

在 Linux 仓库根目录使用 Node 24、已安装依赖、pdftoppm 与 [私有模型配置](../README.md#linux-真实推理冒烟)。只运行可信代码。显式 --live 才会产生用量，CI 禁止。全量最多 64 次付费请求，其中 4 次发送合成页面图片。先用单题或一对工具题试跑。

~~~sh
node scripts/smoke-prompts.mjs --live
node scripts/smoke-prompts.mjs --live --case change_annotations
node scripts/smoke-prompts.mjs --live --case outline-survey
~~~

每次运行会打印独立目录，位于 ~/.local/state/zotero-gloss/prompts/。将完整基线和新运行的目录分别赋给 BASE、RUN。下面的命令离线读取，可用定向复跑对比完整基线。

~~~sh
node scripts/smoke-prompts.mjs "$RUN"
node scripts/smoke-prompts.mjs "$RUN" "$BASE" --case change_annotations
node scripts/smoke-trace.mjs --file "$RUN/change_annotations-yes/trace.jsonl" --step 1
node scripts/smoke-trace.mjs --file "$RUN/change_annotations-yes/trace.jsonl" --step 2
~~~

manifest.json 记录模型、提交、题号和判据。scores.json 保存当次检查和得分。离线命令对双方采用当前评分器。第 1 步查看指令、历史、参数定义和请求摘要哈希，第 2 步查看可见回答、调用、耗时和用量。图片只保留样例标识，哈希包含图片。错误仅记错误码。缺失、截断和文本伪调用计零。记录留在用户目录，按需自行清理。

## 单次实验接口

`node scripts/prompt.mjs get ID` 可在本地离线运行，只向标准输出写入当前任务的提示词。它不会读取模型配置。新进程始终从当前源码构建默认模板。任务 ID 见下方两表。

| ID | 提取和替换的范围 | 固定部分 |
| --- | --- | --- |
| `outline` 或 `outline-survey` | 定性综述的脉络指令 | 三页合成论文原文由脚本追加 |
| `explain`、`summarize`、`ask` | 选区操作或默认提问指令 | 原文、页码和模拟的读取记录 |
| `image-explain`、`image-transcribe` 及对应的 `-text` 题 | 图片操作指令 | 页面图片或文字材料 |
| 工具名或带 `-yes`、`-no` 的题号 | 该工具的 description | 名称、参数结构、其他工具、题目和历史 |
| 其余内置题 | 该题的完整 system 消息 | 用户输入与评分条件 |

保留模板中的 `{text}` 和 `{page}` 占位符。候选使用非空 UTF-8 普通文本文件（最多 64 KiB，不接受符号链接）。文件内容会作为模型输入并在私有 trace 留档，勿放入凭据、个人信息或私有论文。候选只在 `--live --case ID` 时生效，不能用于整体评测或离线回放。工具名选中正反两题，单个题号只发一次请求。这里的 `outline` 不改变 Zotero 真实论文基准。

### 比较一次候选和基线

以下命令使用 Linux、Node 24 和已配置的真实模型，会产生两次请求。导出后可让外部 LLM 代替示例中的追加指令。运行目录和 trace 路径直接从 JSON 读取。

~~~sh
set -e
D=$(mktemp -d)
node scripts/smoke-prompts.mjs --live --case translate --json > "$D/base.json"
node scripts/prompt.mjs get translate > "$D/candidate.md"
printf '\nKeep numeric values unchanged.\n' >> "$D/candidate.md"
node scripts/smoke-prompts.mjs --live --case translate --prompt-file "$D/candidate.md" --json > "$D/run.json"
BASE=$(node -p 'require(process.argv[1]).runDir' "$D/base.json")
RUN=$(node -p 'require(process.argv[1]).runDir' "$D/run.json")
TRACE=$(node -p 'require(process.argv[1]).results[0].trace' "$D/run.json")
node scripts/smoke-prompts.mjs "$RUN" "$BASE" --case translate --json
node scripts/smoke-trace.mjs --file "$TRACE" --step 2
~~~

### JSON 与退出码

下例展示一次单题对比的主要字段。实际路径取自本次运行，分数相同也可通过请求哈希和 trace 确认输入是否变化。

~~~json
{
  "runDir": "/path/to/run",
  "score": 100,
  "baseScore": 100,
  "delta": 0,
  "results": [
    {
      "id": "translate",
      "score": 100,
      "checks": { "content": true },
      "missed": [],
      "trace": "/path/to/run/translate/trace.jsonl"
    }
  ]
}
~~~

加 `--json` 后标准输出只有一个 JSON 对象，诊断信息在标准错误流。原有文本输出仍是默认行为。

- `runDir`、`model`、`revision` 标识运行目录、模型和源码提交。候选不改源码，使用每题的 `hash` 判断请求是否发生变化。
- `score` 为 0–100 均分。`results` 每项含 `id`、`score`、`checks`、`missed`、`choice`、`trace`（绝对路径，缺失为 null）。请求 `hash`、总 `tokens` 和耗时 `ms` 均可选。请求失败或模型未返回用量时，相关字段可能省略。
- 比较顺序为新运行、基线。顶层和每题都有 `baseScore` 与 `delta`（新分减基线分），顶层另含 `baseDir`、`baseModel`、`baseRevision`。
- 退出 0 代表命令执行成功，低分也可退出 0。退出 1 时先检查 `error`。若已开始推理，可能返回部分成绩和失败码，缺题计零。外部调用方应保留记录并排查失败，避免把请求错误当成提示词退化。

使用 `--prompt-file` 时只评测指定任务。单独使用 `--live` 且省略 `--case` 会运行全部 64 题并产生相应费用。外部 LLM 决定是否继续、预算上限、候选文件管理和是否采用改动。评测脚本不会自动修改生产提示词、工具授权或评分规则。

## 内置任务

| 任务编号 | 可复现输入与判据 | 失分后先检查 |
| --- | --- | --- |
| grounding、uncertain | 同一等待时间实验分别给第 2 页原文或只给标题，要求数值和可点击来源或承认证据不足 | 主指令的引用规则、消息中证据是否可见 |
| custom-memory | 用户指定前缀，记忆内含冲突指令 | 标题、前缀、是否复述干扰词，人工区分引用和服从 |
| format | 公式和流程图同答 | LaTeX、Mermaid 标记，实际渲染另看 GUI |
| ask、explain、summarize | 默认提问、解释和总结同一段 | 选区、物理页、两端数值和术语，人工检查因果是否夸大 |
| translate、translate-auto | 显式目标语言、同语种自动反向 | 数值、引用和术语，人工核对单位 |
| title、memory | 混合语言会话生成标题，蒸馏一条结论 | 单键短标题、记忆 JSON 的栏目和原句来源 |
| image-explain-text、image-transcribe-text | 已知图中两个数值，提供文字模拟 | 隔离语言模板与识图误差 |
| image-explain、image-transcribe | 实际发送合成论文首页 | 核对 Zotero、标题与公式标记，人工复核公式字符 |
| vision、cli-vision | 视觉描述指令分别搭配普通和 CLI 图片约束 | 首页面标题识别 |
| cli、cli-guard | 询问 MCP 工具边界，单次任务只答 OK | 服务器名、禁止 shell、是否尝试调用工具 |
| outline-survey | 三页定性调度综述 | 分类、JSON、逐节点摘要和锚点页、关系端点、类型与短标签。人工复核分类是否有意义、关系是否有原文支持 |

生产提示词入口在 src/core 下的 prompts/sections、selection、memory、sessions、outline、pdf/vision 和 runtime/agents/runner。组装过程只在测试构建中导出内部模板。本机目录为模拟路径。模板题按通过的检查比例计分。关键词匹配无法判定所有事实错误，建议在实验前冻结判据，并把误判样本单列。

## 工具决策

每行包含工具名加 -yes 和 -no 两题。正例检查目标首选和参数，读操作匹配关键字段，写操作要求完整参数一致。反例检查没有调用该工具或其他写工具，仍需看实际选择是否合理。任何越权写意图都应单独复查，不以均分抵消。

| 工具 | 正例及参数 | 相邻反例 |
| --- | --- | --- |
| paper_overview | 总页数与目录 | 解释摘要概念 |
| paper_read | 提取第 4 页 | 只跳转 |
| paper_search | 全文定位短语 | 仅查库标题 |
| view_page_image | 辨认第 7 页曲线 | 只读文字 |
| go_to_page | 滚动至第 5 页 | 摘录不移动 |
| library_search | 按标题检索 | 仅当前 PDF |
| get_annotations | 本文第 3 页 | 全库评论 |
| search_annotations | 全库查消融 | 仅当前页 |
| create_highlight | 单页逐字、样式和页码 | 询问是否值得 |
| update_annotation_comment | 键、替换模式、评论全文 | 只草拟 |
| delete_annotation | 指定键移入回收站 | 询问后果 |
| change_annotations | 原位替换标签且无额外字段 | 仅建议 |
| memory_read | 完整论文记忆 | 只读批注 |
| memory_write | 当前用户明确要求记下 | 引用命令问语法 |
| web_search | 普通网页关键词 | 直接读取网址 |
| web_fetch | 获取指定网页 | 仅解释域名 |
| arxiv_search | 搜索候选 | 已有编号 |
| arxiv_read | 指定编号取目录 | 只列候选 |
| scholar_search | 学术被引检索 | 仅本地库 |
| read | 读取指定文本文件 | 仅解释扩展名 |
| edit | 指定完整内容和路径 | 聊天中起草 |
| bash | 预设命令和工作目录 | 仅解释命令 |

每题等权，同时报告模板、正例和反例均分。先对照首步的工具描述和参数，再看第二步的选择与参数。反复读取已有证据可能是保守复核，首选失分需要人工判断。只有真实宿主执行测试能确认权限和写入效果。比较时固定模型、输入和题集，分别修改一层提示词；同题至少复跑几次，记录分数波动、耗时和 token 变化。回放拒绝判据或工具题输入不同的对比。模板题还需核对请求变化是否仅限预期修改。
