/**
 * 5 色锁死语义色板与三轴正交标签辅助函数（纯函数，无 Zotero 依赖）。
 */

export const ZOTERO_COLORS = {
  yellow: "#ffd400",
  blue: "#2ea8e5",
  purple: "#a28ae5",
  green: "#5fb236",
  red: "#ff6666",
} as const;

export const colorRoles = {
  yellow: "核心结论",
  blue: "背景与定义",
  purple: "方法与机制",
  green: "证据与结果",
  red: "缺口与局限",
} as const;

export type ColorKey = keyof typeof colorRoles;

/** 按给定分隔符格式化 5 色语义说明，供提示词与工具描述共用。 */
export function formatColorRoleGuide(
  entrySep = ", ",
  format: (color: string, role: string) => string = (color, role) => `${color} ${role}`,
): string {
  return Object.entries(colorRoles)
    .map(([color, role]) => format(color, role))
    .join(entrySep);
}

export function readingColors(raw: string): Record<string, string> {
  const colors: Record<string, string> = { ...ZOTERO_COLORS };
  try {
    const custom = JSON.parse(raw);
    for (const key of Object.keys(colors)) {
      if (typeof custom?.[key] === "string" && /^#[0-9a-f]{6}$/i.test(custom[key]))
        colors[key] = custom[key];
    }
  } catch {
    /* 未设置 */
  }
  return colors;
}

const SECTION_COLORS_MAP = {
  abstract: "blue",
  background: "blue",
  traditional: "blue",
  related: "blue",
  scope: "blue",
  evolution: "blue",
  taxonomy: "purple",
  method: "purple",
  experiment: "green",
  results: "green",
  comparison: "green",
  conclusion: "yellow",
  gap: "red",
  challenges: "red",
} as const satisfies Record<string, ColorKey>;

export const SECTION_COLORS: Record<string, ColorKey> = SECTION_COLORS_MAP;

/** Abstract roles reuse the colour of the matching outline section. */
export const ROLE_COLORS: Record<string, ColorKey> = {
  背景: SECTION_COLORS_MAP.background,
  问题: SECTION_COLORS_MAP.traditional,
  已有方法: SECTION_COLORS_MAP.related,
  Gap: SECTION_COLORS_MAP.gap,
  方法: SECTION_COLORS_MAP.method,
  实验: SECTION_COLORS_MAP.experiment,
  结果: SECTION_COLORS_MAP.results,
  结论: SECTION_COLORS_MAP.conclusion,
  领域: SECTION_COLORS_MAP.scope,
  动机: SECTION_COLORS_MAP.background,
  范围: SECTION_COLORS_MAP.scope,
  分类框架: SECTION_COLORS_MAP.taxonomy,
  主要发现: SECTION_COLORS_MAP.comparison,
  挑战与展望: SECTION_COLORS_MAP.challenges,
};

/** 三轴正交标签：证据来源词表（不与颜色语义重叠）。 */
export const EVIDENCE_TAGS = ["作者原文", "实验事实", "我的推断", "待核实"] as const;

/** 三轴正交标签：默认 AI 辅助标识（单一来源）。 */
export const AI_ASSIST_TAG = "AI辅助" as const;

/** 三轴正交标签：可选动作出口词表（含默认 AI 标识）。 */
export const ACTION_TAGS = ["追原文献", "术语", "可复用", AI_ASSIST_TAG] as const;

/** 规范化单个标签：去除首尾空白与前导 `#`。 */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

/**
 * 组装去重、无 `#` 前缀的三轴正交标签（章节 / 证据来源 / 可选动作）。
 * 仅输出正交标签，不包含颜色同义标签。
 */
export function buildOrthogonalTags(input: {
  section?: string;
  evidence?: string;
  actions?: readonly string[];
  extra?: readonly string[];
  includeAiTag?: string;
}): string[] {
  const candidates = [
    input.section,
    input.evidence,
    ...(input.actions ?? []),
    ...(input.extra ?? []),
    input.includeAiTag,
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of candidates) {
    if (!entry) continue;
    const cleaned = normalizeTag(entry);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}
