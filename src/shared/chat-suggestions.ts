export type Suggestions = ReadonlyArray<readonly [string, string]>;
const DEFAULT_SUGGESTIONS: Suggestions = [
  ["概括全文", "按研究问题、方法、主要结论和局限简要概括全文，附页码。"],
  ["解释当前页", "读取我正在看的这一页，结合上下文解释核心概念和公式。"],
  ["梳理批注", "读取全部批注，按主题归纳要点，区分原文和我的评论，附页码。"],
];
export function suggestQuestions({
  title,
  abstract,
  itemType,
}: {
  title: string;
  abstract: string;
  itemType: string;
}): Suggestions {
  if (!abstract.trim()) return DEFAULT_SUGGESTIONS;
  if (itemType === "thesis")
    return [
      ["梳理论证", "这篇学位论文各章如何逐步回答研究问题？附页码。"],
      ["提炼创新", "作者声称的创新点分别有哪些证据支持？附页码。"],
      ["答辩追问", "针对论文的关键假设提出三个答辩问题，说明依据并附页码。"],
    ];
  if (itemType === "book")
    return [
      ["章节导读", "梳理本书各章的主题及其联系，附页码。"],
      ["核心概念", "列出本书的核心概念和首次定义的页码。"],
      ["阅读顺序", "根据章节之间的知识依赖，推荐阅读顺序并附页码。"],
    ];
  if (/综述|述评|\b(survey|review)\b/i.test(title + " " + abstract))
    return [
      ["梳理流派", "按研究路线归纳综述中的代表工作，附页码。"],
      ["比较路线", "比较各路线的假设、优势和局限，附页码。"],
      ["研究空白", "作者指出了哪些尚未解决的问题？附页码。"],
    ];
  if (
    /实验|方法|算法|\b(experiments?|experimental|methods?|algorithms?)\b/i.test(
      title + " " + abstract,
    )
  )
    return [
      ["解释方法", "分步骤解释论文的方法和关键假设，附页码。"],
      ["实验设计", "论文如何选择数据、对照组和评价指标？附页码。"],
      ["核对结论", "哪些结果支持主要结论？还有哪些局限？附页码。"],
    ];
  return DEFAULT_SUGGESTIONS;
}
