/**
 * 文章脉络（Paper outline）数据模型、常量、JSON 流式解析规范化与 Markdown 导出。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 * 输入抽页与 Prompt 构建见 ./outline-prompt.ts；锚点校验见 ./outline-anchor.ts。
 */
// .ts extension: this module is also loaded directly by node --test
import { EVIDENCE_TAGS } from "../shared/reading-colors.ts";

export type PaperKind = "research" | "survey";
export type EvidenceTag = (typeof EVIDENCE_TAGS)[number];

/** Where a node lives in the paper. `page` is 1-based. */
export interface OutlineAnchor {
  page: number;
  /** Verbatim phrase from the paper (validated against the page text). */
  quote?: string;
  /** 与该处原文对应的独立解读，旧缓存可缺省。 */
  comment?: string;
  /** "Figure 3" / "Table 2" / "Eq. 4" */
  figure?: string;
  /** Start of the figure / table caption as it appears in the text (for locating). */
  caption?: string;
}

export interface OutlineNode {
  id: string;
  title: string;
  summary: string;
  /** Survey timeline stages: year or period ("2017", "2019–2021"). */
  period?: string;
  /** 原文章节编号映射（如 "IV.A" / "3.2"）。 */
  sectionRef?: string;
  /** 节点论据的证据来源标签（复用三轴正交标签词表）。 */
  evidenceType?: EvidenceTag;
  anchors: OutlineAnchor[];
  children: OutlineNode[];
}

export interface OutlineSection extends OutlineNode {
  key: string;
}

export type RelationType =
  "evolves" | "improves" | "combines" | "complements" | "tradeoffs" | "addresses";

export interface OutlineRelation {
  from: string;
  to: string;
  type: RelationType;
  label?: string;
}

/** 综述顶层方法学核查（对齐 08-综述阅读通用方法论）。 */
export interface SurveyAudit {
  reviewType: "narrative" | "systematic";
  searchScope: string;
  biasNote: string;
}

/** 综述必读原文献条目（3–8 篇，规范化上限为 8）。 */
export interface ReadingListItem {
  citation: string;
  reason: string;
  priority: "high" | "medium" | "low";
}

/** 研究论文 5C 核查要素。 */
export interface FiveCCheck {
  category?: string;
  context?: string;
  correctness?: string;
  contributions?: string;
  clarity?: string;
}

/** 研究论文顶层精读核查（对齐 02-文献检索三遍精读与选题）。 */
export interface ReadingCheck {
  fiveC: FiveCCheck;
  sixQuestions: string[];
}

export interface PaperOutline {
  version: 1;
  kind: PaperKind;
  oneLine: string;
  sections: OutlineSection[];
  relations: OutlineRelation[];
  /** 综述方法学核查（仅 survey）。 */
  surveyAudit?: SurveyAudit;
  /** 综述必读原文献清单（仅 survey，上限 8 条）。 */
  readingList?: ReadingListItem[];
  /** 研究论文精读核查（仅 research）。 */
  readingCheck?: ReadingCheck;
  model: string;
  created: number;
}

export interface SectionDef {
  key: string;
  title: string;
  hint: string;
}

/** Role labels for the abstract breakdown (children of the "abstract" section use these as titles). */
export const ABSTRACT_ROLES = {
  research: ["背景", "问题", "已有方法", "Gap", "方法", "实验", "结果", "结论"],
  survey: ["领域", "动机", "范围", "分类框架", "主要发现", "挑战与展望"],
};

export const RESEARCH_SECTIONS: SectionDef[] = [
  {
    key: "abstract",
    title: "摘要拆解",
    hint: `the abstract broken down in the same logic — one child per role the abstract covers, in order, child title EXACTLY one of: ${ABSTRACT_ROLES.research.join(" / ")}; summary paraphrases that part; anchor quotes the matching abstract sentence verbatim`,
  },
  { key: "background", title: "任务背景", hint: "the task / problem setting and why it matters" },
  {
    key: "traditional",
    title: "传统方法及问题",
    hint: "classic / earlier approaches and their shortcomings",
  },
  {
    key: "related",
    title: "近期工作",
    hint: "recent lines of work (related work) — one child per line of work: what it tries, and what problem remains",
  },
  { key: "gap", title: "核心 Gap", hint: "the precise gap / open question this paper targets" },
  {
    key: "method",
    title: "本文方法",
    hint: "the proposed method — children = key components / ideas",
  },
  {
    key: "experiment",
    title: "实验设置",
    hint: "datasets / environments, baselines, metrics, protocol",
  },
  {
    key: "results",
    title: "数据结果",
    hint: "main quantitative results with key numbers, ablations",
  },
  { key: "conclusion", title: "结论", hint: "conclusions, limitations, future work" },
];

export const SURVEY_SECTIONS: SectionDef[] = [
  {
    key: "abstract",
    title: "摘要拆解",
    hint: `the abstract broken down — one child per role the abstract covers, in order, child title EXACTLY one of: ${ABSTRACT_ROLES.survey.join(" / ")}; summary paraphrases that part; anchor quotes the matching abstract sentence verbatim`,
  },
  {
    key: "scope",
    title: "领域与范围",
    hint: "the field, scope of the survey, and how it organizes the literature (taxonomy criteria)",
  },
  {
    key: "evolution",
    title: "发展脉络",
    hint: "chronological stages of the field — one child per stage with `period` (year range), the driving idea and representative works",
  },
  {
    key: "taxonomy",
    title: "研究分支",
    hint: "the taxonomy — one child per research branch (core idea + main limitation), grandchildren = sub-branches / representative methods",
  },
  {
    key: "comparison",
    title: "评测与对比",
    hint: "benchmarks, datasets, metrics and the survey's comparison findings",
  },
  { key: "challenges", title: "开放问题", hint: "open challenges and future directions" },
  { key: "conclusion", title: "结论", hint: "the survey's overall conclusions" },
];

export function sectionDefs(kind: PaperKind): SectionDef[] {
  return kind === "survey" ? SURVEY_SECTIONS : RESEARCH_SECTIONS;
}

export const RELATION_LABELS: Record<RelationType, string> = {
  evolves: "演进",
  improves: "改进",
  combines: "融合",
  complements: "互补",
  tradeoffs: "权衡",
  addresses: "应对",
};

const RELATION_TYPES = Object.keys(RELATION_LABELS) as RelationType[];
const FIVE_C_KEYS = ["category", "context", "correctness", "contributions", "clarity"] as const;
const REVIEW_TYPES = ["narrative", "systematic"] as const;
const READING_PRIORITIES = ["high", "medium", "low"] as const;

// ---------------------------------------------------------------------------
// Parsing & normalization

// 校验上限故意宽于提示词目标值（如标题 12 字 / 摘要 40 字 / 子节点 6），容忍模型轻微超出而不丢内容。
const TITLE_MAX = 28;
const SUMMARY_MAX = 140;
const MAX_CHILDREN = 8;
const MAX_DEPTH = 3;
const MAX_ANCHORS = 3;
const SECTION_REF_MAX = 24;
const MAX_READING_LIST = 8;
const MAX_SIX_QUESTIONS = 6;
const AUDIT_TEXT_MAX = 160;
const READING_CITATION_MAX = 140;
const READING_REASON_MAX = 120;
const FIVE_C_TEXT_MAX = 160;
const QUESTION_TEXT_MAX = 180;

function isEvidenceTag(value: unknown): value is EvidenceTag {
  return typeof value === "string" && (EVIDENCE_TAGS as readonly string[]).includes(value);
}

function normSurveyAudit(raw: unknown): SurveyAudit | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const reviewType = obj["reviewType"];
  if (typeof reviewType !== "string" || !(REVIEW_TYPES as readonly string[]).includes(reviewType)) {
    return undefined;
  }
  const searchScope =
    typeof obj["searchScope"] === "string" ? clipText(obj["searchScope"], AUDIT_TEXT_MAX) : "";
  const biasNote =
    typeof obj["biasNote"] === "string" ? clipText(obj["biasNote"], AUDIT_TEXT_MAX) : "";
  if (!searchScope && !biasNote) return undefined;
  return {
    reviewType: reviewType as SurveyAudit["reviewType"],
    searchScope,
    biasNote,
  };
}

function normReadingList(raw: unknown): ReadingListItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ReadingListItem[] = [];
  for (const item of raw) {
    if (out.length >= MAX_READING_LIST) break;
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const citation =
      typeof obj["citation"] === "string" ? clipText(obj["citation"], READING_CITATION_MAX) : "";
    const reason =
      typeof obj["reason"] === "string" ? clipText(obj["reason"], READING_REASON_MAX) : "";
    const priority = obj["priority"];
    if (
      !citation ||
      !reason ||
      typeof priority !== "string" ||
      !(READING_PRIORITIES as readonly string[]).includes(priority)
    ) {
      continue;
    }
    out.push({
      citation,
      reason,
      priority: priority as ReadingListItem["priority"],
    });
  }
  return out.length ? out : undefined;
}

function normReadingCheck(raw: unknown): ReadingCheck | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const fiveC: FiveCCheck = {};
  const rawFiveC = obj["fiveC"];
  if (rawFiveC && typeof rawFiveC === "object") {
    const fc = rawFiveC as Record<string, unknown>;
    for (const key of FIVE_C_KEYS) {
      const value = fc[key];
      if (typeof value === "string") {
        const cleaned = clipText(value, FIVE_C_TEXT_MAX);
        if (cleaned) fiveC[key] = cleaned;
      }
    }
  }
  const sixQuestions = Array.isArray(obj["sixQuestions"])
    ? obj["sixQuestions"]
        .filter((q): q is string => typeof q === "string")
        .map((q) => clipText(q, QUESTION_TEXT_MAX))
        .filter(Boolean)
        .slice(0, MAX_SIX_QUESTIONS)
    : [];
  if (!Object.keys(fiveC).length && !sixQuestions.length) return undefined;
  return { fiveC, sixQuestions };
}

export function extractJson(text: string): any {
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

/** Scan JSON text: whether it ends inside a string and the stack of open containers. */
function scanJson(s: string): {
  inString: boolean;
  escaped: boolean;
  stack: string[];
  strStart: number;
} {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let strStart = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      strStart = i;
    } else if (c === "{" || c === "[") stack.push(c);
    else if (c === "}" || c === "]") stack.pop();
  }
  return { inString, escaped, stack, strStart };
}

/**
 * Parse the prefix of a streamed JSON object: close an open string, drop a dangling key /
 * comma, and close open containers. Returns null when the prefix isn't parseable yet.
 */
export function parsePartialJson(
  text: string,
  opts: { completeStringsOnly?: boolean } = {},
): any | null {
  let s = String(text || "");
  const fence = s.indexOf("```");
  if (fence !== -1 && s.indexOf("{") > fence) s = s.slice(s.indexOf("{"));
  const start = s.indexOf("{");
  if (start === -1) return null;
  s = s.slice(start).replace(/```\s*$/, "");
  const first = scanJson(s);
  if (first.inString) {
    if (opts.completeStringsOnly) {
      // Drop the unfinished string so text only ever appears whole (no typewriter jitter)
      s = s.slice(0, first.strStart);
    } else {
      if (first.escaped) s = s.slice(0, -1);
      s += '"';
    }
  }
  // Trailing junk: dangling `"key":`, `"key"` right after { or , (an unfinished key), or a comma
  for (let k = 0; k < 4; k++) {
    const before = s;
    s = s
      .replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, "")
      .replace(/([{,])\s*"(?:[^"\\]|\\.)*"\s*$/, "$1")
      .replace(/,\s*$/, "")
      .replace(/:\s*$/, "");
    if (s === before) break;
  }
  const { stack } = scanJson(s);
  const closed =
    s +
    stack
      .reverse()
      .map((c) => (c === "{" ? "}" : "]"))
      .join("");
  try {
    return JSON.parse(closed);
  } catch {
    return null;
  }
}

function clipText(s: any, n: number): string {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function normAnchor(a: any, totalPages: number): OutlineAnchor | null {
  if (!a || typeof a !== "object") return null;
  const page = Math.round(Number(a.page));
  const out: OutlineAnchor = { page: page >= 1 && page <= Math.max(1, totalPages) ? page : 0 };
  if (typeof a.quote === "string" && a.quote.trim()) out.quote = a.quote.trim().slice(0, 300);
  if (out.quote && typeof a.comment === "string" && a.comment.trim())
    out.comment = clipText(a.comment, 240);
  if (typeof a.figure === "string" && a.figure.trim()) out.figure = clipText(a.figure, 24);
  if (typeof a.caption === "string" && a.caption.trim())
    out.caption = a.caption.trim().slice(0, 200);
  if (!out.page && !out.quote && !out.figure) return null;
  return out;
}

/** `partial`: a streamed prefix — no error for missing sections. */
export function normalizeOutline(
  raw: any,
  totalPages: number,
  model = "",
  partial = false,
): PaperOutline {
  if (!raw || typeof raw !== "object") throw new Error("脉络格式无效");
  const kind: PaperKind = raw.kind === "survey" ? "survey" : "research";
  const defs = sectionDefs(kind);
  const used = new Set<string>();
  let auto = 0;
  const uniqueId = (id: any): string => {
    let s = String(id ?? "")
      .trim()
      .slice(0, 24);
    if (!s || used.has(s)) {
      do s = `n${++auto}`;
      while (used.has(s));
    }
    used.add(s);
    return s;
  };
  const node = (n: any, depth: number): OutlineNode | null => {
    if (!n || typeof n !== "object") return null;
    const title = clipText(n.title, TITLE_MAX);
    const summary = clipText(n.summary, SUMMARY_MAX);
    if (!title && !summary) return null;
    const anchors = (Array.isArray(n.anchors) ? n.anchors : [])
      .map((a: any) => normAnchor(a, totalPages))
      .filter(Boolean)
      .slice(0, MAX_ANCHORS) as OutlineAnchor[];
    const children =
      depth < MAX_DEPTH && Array.isArray(n.children)
        ? (n.children.map((c: any) => node(c, depth + 1)).filter(Boolean) as OutlineNode[]).slice(
            0,
            MAX_CHILDREN,
          )
        : [];
    const out: OutlineNode = {
      id: uniqueId(n.id),
      title: title || clipText(summary, 14),
      summary,
      anchors,
      children,
    };
    if (n.period) out.period = clipText(n.period, 16);
    if (typeof n.sectionRef === "string") {
      const ref = clipText(n.sectionRef, SECTION_REF_MAX);
      if (ref) out.sectionRef = ref;
    }
    if (typeof n.evidenceType === "string") {
      const tag = n.evidenceType.trim();
      if (isEvidenceTag(tag)) out.evidenceType = tag;
    }
    return out;
  };

  const rawSections: any[] = Array.isArray(raw.sections) ? raw.sections : [];
  const sections: OutlineSection[] = [];
  for (const def of defs) {
    const r = rawSections.find((s) => s && String(s.key).toLowerCase() === def.key);
    if (!r) continue;
    const n = node({ ...r, id: `sec:${def.key}`, title: r.title || def.title }, 1);
    if (!n) continue;
    n.title = def.title;
    sections.push({ ...n, key: def.key });
  }
  if (!sections.length && !partial) throw new Error("模型没有返回任何章节");

  const ids = new Set<string>();
  const walk = (n: OutlineNode) => {
    ids.add(n.id);
    n.children.forEach(walk);
  };
  sections.forEach(walk);
  const relations: OutlineRelation[] = (Array.isArray(raw.relations) ? raw.relations : [])
    .filter(
      (r: any) =>
        r &&
        ids.has(String(r.from)) &&
        ids.has(String(r.to)) &&
        String(r.from) !== String(r.to) &&
        RELATION_TYPES.includes(r.type),
    )
    .map((r: any) => ({
      from: String(r.from),
      to: String(r.to),
      type: r.type as RelationType,
      ...(r.label ? { label: clipText(r.label, 12) } : {}),
    }))
    .slice(0, 20);

  const outline: PaperOutline = {
    version: 1,
    kind,
    oneLine: clipText(raw.one_line ?? raw.oneLine, 120),
    sections,
    relations: kind === "survey" ? relations : [],
    model,
    created: Date.now(),
  };
  if (kind === "survey") {
    const audit = normSurveyAudit(raw.surveyAudit);
    if (audit) outline.surveyAudit = audit;
    const list = normReadingList(raw.readingList);
    if (list) outline.readingList = list;
  } else {
    const check = normReadingCheck(raw.readingCheck);
    if (check) outline.readingCheck = check;
  }
  return outline;
}

/** All nodes in display order with their depth (for search / navigation). */
export function flattenOutline(
  outline: PaperOutline,
): { node: OutlineNode; depth: number; section: string }[] {
  const out: { node: OutlineNode; depth: number; section: string }[] = [];
  const walk = (n: OutlineNode, depth: number, section: string) => {
    out.push({ node: n, depth, section });
    n.children.forEach((c) => {
      walk(c, depth + 1, section);
    });
  };
  for (const s of outline.sections) walk(s, 0, s.key);
  return out;
}

/** Compact markdown rendering of the outline (for the agent / export). */
export function outlineToMarkdown(
  outline: PaperOutline,
  includeSources = false,
  branch?: OutlineNode,
): string {
  const lines: string[] = [
    `**${outline.kind === "survey" ? "综述" : "研究"}** · ${outline.oneLine}`,
  ];
  const included = new Set<string>();
  const walk = (n: OutlineNode, depth: number, num: string) => {
    const pages = [...new Set(n.anchors.map((a) => a.page).filter(Boolean))]
      .map((p) => `p.${p}`)
      .join(", ");
    const sectionTag = n.sectionRef ? ` §${n.sectionRef}` : "";
    const evidenceTag = n.evidenceType ? ` [${n.evidenceType}]` : "";
    const head = `${"  ".repeat(depth)}- ${num} ${n.title}${n.period ? ` (${n.period})` : ""}${sectionTag}${evidenceTag}`;
    lines.push(`${head}: ${n.summary}${pages ? ` [${pages}]` : ""}`);
    included.add(n.id);
    if (includeSources) {
      for (const anchor of n.anchors) {
        const source = [anchor.figure, anchor.caption, anchor.quote].filter(Boolean).join(" · ");
        if (source)
          lines.push(
            "  ".repeat(depth + 1) + "- " + (anchor.page ? "p." + anchor.page + " " : "") + source,
          );
        if (anchor.comment) lines.push("  ".repeat(depth + 2) + anchor.comment);
      }
    }
    n.children.forEach((c, i) => {
      walk(c, depth + 1, `${num}.${i + 1}`);
    });
  };
  if (branch) walk(branch, 0, "1");
  else {
    outline.sections.forEach((s, i) => {
      walk(s, 0, String(i + 1));
    });
    if (outline.surveyAudit) {
      const { reviewType, searchScope, biasNote } = outline.surveyAudit;
      lines.push("", "方法学核查：");
      lines.push(`- 类型：${reviewType}`);
      if (searchScope) lines.push(`- 检索范围：${searchScope}`);
      if (biasNote) lines.push(`- 偏倚说明：${biasNote}`);
    }
    if (outline.readingCheck) {
      const { fiveC, sixQuestions } = outline.readingCheck;
      lines.push("", "精读核查：");
      const fiveCLabels: Record<keyof FiveCCheck, string> = {
        category: "Category",
        context: "Context",
        correctness: "Correctness",
        contributions: "Contributions",
        clarity: "Clarity",
      };
      for (const key of FIVE_C_KEYS) {
        const val = fiveC[key];
        if (val) lines.push(`- ${fiveCLabels[key]}：${val}`);
      }
      if (sixQuestions.length) {
        lines.push("- 六问核查：");
        for (const q of sixQuestions) lines.push(`  - ${q}`);
      }
    }
    if (outline.readingList?.length) {
      lines.push("", "必读原文献：");
      for (const item of outline.readingList) {
        lines.push(`- [${item.priority}] ${item.citation} — ${item.reason}`);
      }
    }
  }
  const relations = outline.relations.filter((r) => included.has(r.from) && included.has(r.to));
  if (relations.length) {
    const title = new Map(flattenOutline(outline).map((f) => [f.node.id, f.node.title]));
    lines.push("", "关系：");
    for (const r of relations)
      lines.push(
        `- ${title.get(r.from)} →(${RELATION_LABELS[r.type]}${r.label ? `: ${r.label}` : ""}) ${title.get(r.to)}`,
      );
  }
  return lines.join("\n");
}
