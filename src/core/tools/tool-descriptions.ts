/**
 * 工具描述纯函数（无 Zotero 运行时依赖，供单测直接验证）。
 */

/** 按当前配置的搜索引擎生成准确的 web_search 描述，避免非 DeepSeek 引擎下误导操作符用法。 */
export function webSearchDescription(searchEngine?: string): string {
  if (searchEngine === "deepseek") {
    return "Search the web (DeepSeek search). Supports operators: site:, -site:, \"exact phrase\", -term, lang:zh,en, after:2025-01-01, before:2026. Returns titles, URLs and summaries; use web_fetch to read a page.";
  }
  return "Search the web using the configured search engine. Returns titles, URLs and summaries; use web_fetch to read a page.";
}

export const PAPER_OVERVIEW_DESCRIPTION =
  "Get a paper's metadata, abstract, page count, detected section headings (with page numbers) and annotation/session counts. Call this first before reading a paper; the full text is not in your context. Note: when included, the outline (文章脉络) is an AI-generated reference summary, not the PDF's original table of contents.";
