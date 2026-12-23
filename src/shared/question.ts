/** 将多行选区文本格式化为 Markdown 引用块，保留换行与公式内容。 */
export function formatBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => "> " + line)
    .join("\n");
}

/** 引文和图片可以同时发送。保留段落和公式，避免拼接时遗漏来源。 */
export function composeQuestion(
  question: string,
  quote: { text: string; pageLabel: string } | null,
  images: { pageLabel: string }[],
): string {
  const parts: string[] = [];
  if (quote) {
    parts.push(formatBlockquote(quote.text));
    if (quote.pageLabel) parts.push("（第 " + quote.pageLabel + " 页）");
  }
  const pages = [...new Set(images.map((image) => image.pageLabel).filter(Boolean))];
  if (pages.length) parts.push("（图片来自第 " + pages.join("、") + " 页）");
  parts.push(question.trim() || "请结合论文解释所选内容。");
  return parts.join("\n\n");
}
