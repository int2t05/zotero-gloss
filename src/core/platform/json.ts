/**
 * 从模型回复中提取并解析 JSON 对象（容忍 Markdown 代码块围栏与尾随逗号）。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 */
export function extractJson(text: string): unknown {
  let s = String(text || "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) s = fence[1].trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("模型没有返回 JSON");
  const body = s.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    // Common slip: trailing commas
    return JSON.parse(body.replace(/,\s*([}\]])/g, "$1"));
  }
}
