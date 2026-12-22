export const ZOTERO_COLORS = {
  yellow: "#ffd400",
  red: "#ff6666",
  green: "#5fb236",
  blue: "#2ea8e5",
  purple: "#a28ae5",
  magenta: "#e56eee",
  orange: "#f19837",
  gray: "#aaaaaa",
};

export const colorRoles = {
  blue: "背景与定义", red: "缺口与局限", purple: "方法", yellow: "实验",
  orange: "结果", green: "结论", magenta: "相关工作", gray: "补充信息",
};

export function readingColors(raw: string): Record<string, string> {
  const colors: Record<string, string> = { ...ZOTERO_COLORS };
  try {
    const custom = JSON.parse(raw);
    for (const key of Object.keys(colors)) {
      if (typeof custom?.[key] === "string" && /^#[0-9a-f]{6}$/i.test(custom[key])) colors[key] = custom[key];
    }
  } catch { /* 未设置 */ }
  return colors;
}

export const SECTION_COLORS: Record<string, keyof typeof colorRoles> = {
  abstract: "gray",
  background: "blue",
  traditional: "gray",
  related: "magenta",
  gap: "red",
  method: "purple",
  experiment: "yellow",
  results: "orange",
  conclusion: "green",
  scope: "blue",
  evolution: "magenta",
  taxonomy: "purple",
  comparison: "orange",
  challenges: "red",
};

/** Abstract roles reuse the colour of the matching outline section. */
export const ROLE_COLORS: Record<string, keyof typeof colorRoles> = {
  背景: SECTION_COLORS.background,
  问题: SECTION_COLORS.traditional,
  已有方法: SECTION_COLORS.related,
  Gap: SECTION_COLORS.gap,
  方法: SECTION_COLORS.method,
  实验: SECTION_COLORS.experiment,
  结果: SECTION_COLORS.results,
  结论: SECTION_COLORS.conclusion,
  领域: SECTION_COLORS.scope,
  动机: SECTION_COLORS.background,
  范围: SECTION_COLORS.scope,
  分类框架: SECTION_COLORS.taxonomy,
  主要发现: SECTION_COLORS.comparison,
  挑战与展望: SECTION_COLORS.challenges,
};
