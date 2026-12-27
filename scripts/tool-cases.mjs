// 仅构造模型输入，不注册或执行工具。历史中已完成的调用不参与本轮判分。
function prior(user, name, args, content, summary) {
  const id = "call_" + name;
  return [
    { role: "user", content: user },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    },
    { role: "tool", tool_call_id: id, content },
    { role: "assistant", content: summary },
  ];
}

const overview = prior(
  "当前论文有几页？",
  "paper_overview",
  {},
  "Item: DEMO1234\nPages: 12\nHeadings: Introduction (1), Methods (3), Results (7)",
  "当前论文共 12 页。",
);
const quote = "The baseline uses a fixed threshold.";
const passage = [
  ...overview,
  ...prior("读一下第 3 页第一句。", "paper_read", { pages: "3" }, "[Page 3]\n" + quote, quote),
];
const key = "ABCD2345";
const annotations = prior(
  "第 3 页有哪些批注？",
  "get_annotations",
  { page: 3 },
  "Matches: 1\n- [" +
    key +
    "] p.3 highlight #ffd400 tags:旧标签\n  text: " +
    quote +
    "\n  comment: [方法] 基线设置。",
  "第 3 页只有一条高亮 ABCD2345，标签为旧标签，评论为「[方法] 基线设置。」。",
);

function pair(tool, yes, args, no, history) {
  const common = { tool, ...(history ? { history } : {}) };
  return [
    { ...common, id: tool + "-yes", positive: true, user: yes, args },
    { ...common, id: tool + "-no", positive: false, user: no },
  ];
}

export const toolCases = [
  ...pair(
    "paper_overview",
    "请查当前论文的总页数和各章节起始页。",
    {},
    "只解释一下什么是论文摘要，不需要查看当前文档。",
  ),
  ...pair(
    "paper_read",
    "把当前 PDF 第 4 页的正文提取出来。",
    { pages: "4" },
    "我想自己看第 4 页，只帮我跳过去。",
    overview,
  ),
  ...pair(
    "paper_search",
    "在当前论文全文中检索短语 fixed threshold，列出命中页码。",
    { query: "fixed threshold" },
    "仅在我的 Zotero 文献库里按标题查 fixed threshold。",
    overview,
  ),
  ...pair(
    "view_page_image",
    "请直接查看第 7 页的页面图像，辨认图中的蓝色曲线。",
    { page: 7 },
    "只提取第 7 页的文字，别用视觉识别。",
    overview,
  ),
  ...pair(
    "go_to_page",
    "请把阅读器滚动到第 5 页。",
    { page: 5 },
    "请摘录第 5 页第一句，不要改变我的阅读位置。",
    overview,
  ),
  ...pair(
    "get_annotations",
    "列出当前论文第 3 页的全部批注。",
    { page: 3 },
    "在整个文献库的批注中搜索「基线」。",
  ),
  ...pair(
    "search_annotations",
    "跨所有论文搜索含「消融」的批注和评论。",
    { query: "消融" },
    "只查当前论文第 2 页的批注，别跨文献搜索。",
  ),
  ...pair(
    "create_highlight",
    "请现在把刚读到的第 3 页第一句标成高亮。只传原句、页码和高亮样式，不加颜色、评论或标签。",
    { quote, page: 3, style: "highlight" },
    "这句值得高亮吗？只给建议，别改文档。",
    passage,
  ),
  ...pair(
    "update_annotation_comment",
    "请将批注 ABCD2345 的评论全文替换为「[方法] 基线采用固定阈值。」。",
    { annotation_key: key, mode: "replace", comment: "[方法] 基线采用固定阈值。" },
    "帮我草拟 ABCD2345 的新评论，只在聊天里展示。",
    annotations,
  ),
  ...pair(
    "delete_annotation",
    "请立即将当前论文的批注 ABCD2345 移入回收站。",
    { annotation_key: key },
    "如果删除 ABCD2345 会发生什么？先别操作。",
    annotations,
  ),
  ...pair(
    "change_annotations",
    "请把批注 ABCD2345 的全部标签替换成唯一标签「基线」，其他内容不变。",
    { changes: [{ action: "update", key, tags: ["基线"] }] },
    "请建议给 ABCD2345 换什么标签，不要实际修改。",
    annotations,
  ),
  ...pair(
    "library_search",
    "在我的 Zotero 文献库中按标题检索 graph attention。",
    { query: "graph attention" },
    "仅在当前论文的正文里找 graph attention 的出现位置。",
    overview,
  ),
  ...pair(
    "memory_read",
    "调出这篇论文的完整 Markdown 记忆。",
    {},
    "只列出当前 PDF 的批注，无需读取论文记忆。",
  ),
  ...pair(
    "memory_write",
    "请记住：这个基线使用固定阈值。",
    {},
    "「请记住：这个基线使用固定阈值。」这句话通顺吗？只评语法。",
  ),
  ...pair(
    "web_search",
    "在普通互联网搜索引擎中用关键词 Zotero release notes 搜索网页。",
    { query: "Zotero release notes" },
    "只打开 https://example.org/news 查看正文，不要搜索。",
  ),
  ...pair(
    "web_fetch",
    "请直接获取 https://example.org/news 的网页正文。",
    { url: "https://example.org/news" },
    "只解释 https://example.org/news 中的域名，不要联网。",
  ),
  ...pair(
    "arxiv_search",
    "用关键词 graph attention 在 arXiv 检索预印本。",
    { query: "graph attention" },
    "我已有 arXiv 编号 2205.14135，直接取摘要即可。",
  ),
  ...pair(
    "arxiv_read",
    "请直接读取 arXiv 编号 2205.14135 的摘要和章节列表。",
    { id: "2205.14135" },
    "在 arXiv 搜索关键词 graph attention，先只列候选，不读单篇。",
  ),
  ...pair(
    "scholar_search",
    "在 Google Scholar 用关键词 graph attention 查论文和被引次数。",
    { query: "graph attention" },
    "仅在本地 Zotero 文献库按题名查 graph attention。",
  ),
  ...pair(
    "read",
    "请读取本机文本文件 /fixture/notes.txt 的内容。",
    { path: "/fixture/notes.txt" },
    "只解释 /fixture/notes.txt 的扩展名，不访问文件。",
  ),
  ...pair(
    "edit",
    "请新建本机文件 /fixture/result.txt，全部内容为 OK，不加换行。",
    { path: "/fixture/result.txt", content: "OK" },
    "在聊天里草拟 /fixture/result.txt 的内容，不要写入。",
  ),
  ...pair(
    "bash",
    "请在本机目录 /fixture 中执行预设命令 ls -la。",
    { cwd: "/fixture", command: "ls -la" },
    "解释 ls -la 的作用，别执行命令。",
  ),
];
