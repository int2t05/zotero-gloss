/**
 * 文章脉络（Paper outline）数据模型、常量、JSON 流式解析规范化与 Markdown 导出。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 * 输入抽页与 Prompt 构建见 ./outline-prompt.ts；锚点校验见 ./outline-anchor.ts。
 */
// .ts extension: this module is also loaded directly by node --test
import { EVIDENCE_TAGS } from "../../shared/reading-colors.ts";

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

export interface PaperOutline {
  version: 1;
  kind: PaperKind;
  oneLine: string;
  sections: OutlineSection[];
  relations: OutlineRelation[];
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

// ---------------------------------------------------------------------------
// Parsing & normalization

// 校验上限故意宽于提示词目标值（如标题 12 字 / 摘要 40 字 / 子节点 6），容忍模型轻微超出而不丢内容。
const TITLE_MAX = 28;
const SUMMARY_MAX = 140;
const MAX_CHILDREN = 8;
const MAX_DEPTH = 3;
const MAX_ANCHORS = 3;
const SECTION_REF_MAX = 24;

function isEvidenceTag(value: unknown): value is EvidenceTag {
  return typeof value === "string" && (EVIDENCE_TAGS as readonly string[]).includes(value);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isRelationType(value: unknown): value is RelationType {
  return typeof value === "string" && (RELATION_TYPES as readonly string[]).includes(value);
}

/**
 * Parse the prefix of a streamed JSON object: close an open string, drop a dangling key /
 * comma, and close open containers. Returns null when the prefix isn't parseable yet.
 */
export function parsePartialJson(
  text: string,
  opts: { completeStringsOnly?: boolean } = {},
): Record<string, unknown> | null {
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
    const parsed: unknown = JSON.parse(closed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function clipText(s: unknown, n: number): string {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function normAnchor(a: unknown, totalPages: number): OutlineAnchor | null {
  if (!isRecord(a)) return null;
  const page = Math.round(Number(a["page"]));
  const out: OutlineAnchor = { page: page >= 1 && page <= Math.max(1, totalPages) ? page : 0 };
  const quote = a["quote"];
  const comment = a["comment"];
  const figure = a["figure"];
  const caption = a["caption"];
  if (typeof quote === "string" && quote.trim()) out.quote = quote.trim().slice(0, 300);
  if (out.quote && typeof comment === "string" && comment.trim())
    out.comment = clipText(comment, 240);
  if (typeof figure === "string" && figure.trim()) out.figure = clipText(figure, 24);
  if (typeof caption === "string" && caption.trim()) out.caption = caption.trim().slice(0, 200);
  if (!out.page && !out.quote && !out.figure) return null;
  return out;
}

/** `partial`: a streamed prefix — no error for missing sections. */
export function normalizeOutline(
  raw: unknown,
  totalPages: number,
  model = "",
  partial = false,
): PaperOutline {
  if (!isRecord(raw)) throw new Error("脉络格式无效");
  const kind: PaperKind = raw["kind"] === "survey" ? "survey" : "research";
  const defs = sectionDefs(kind);
  const used = new Set<string>();
  let auto = 0;
  const uniqueId = (id: unknown): string => {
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
  const node = (n: unknown, depth: number): OutlineNode | null => {
    if (!isRecord(n)) return null;
    const title = clipText(n["title"], TITLE_MAX);
    const summary = clipText(n["summary"], SUMMARY_MAX);
    if (!title && !summary) return null;
    const rawAnchors: unknown[] = Array.isArray(n["anchors"]) ? n["anchors"] : [];
    const anchors = rawAnchors
      .map((a) => normAnchor(a, totalPages))
      .filter((a): a is OutlineAnchor => a !== null)
      .slice(0, MAX_ANCHORS);
    const rawChildren: unknown[] = Array.isArray(n["children"]) ? n["children"] : [];
    const children =
      depth < MAX_DEPTH
        ? rawChildren
            .map((c) => node(c, depth + 1))
            .filter((c): c is OutlineNode => c !== null)
            .slice(0, MAX_CHILDREN)
        : [];
    const out: OutlineNode = {
      id: uniqueId(n["id"]),
      title: title || clipText(summary, 14),
      summary,
      anchors,
      children,
    };
    const period = n["period"];
    if (period) out.period = clipText(period, 16);
    const sectionRef = n["sectionRef"];
    if (typeof sectionRef === "string") {
      const ref = clipText(sectionRef, SECTION_REF_MAX);
      if (ref) out.sectionRef = ref;
    }
    const evidenceType = n["evidenceType"];
    if (typeof evidenceType === "string") {
      const tag = evidenceType.trim();
      if (isEvidenceTag(tag)) out.evidenceType = tag;
    }
    return out;
  };

  const rawSections: unknown[] = Array.isArray(raw["sections"]) ? raw["sections"] : [];
  const sections: OutlineSection[] = [];
  for (const def of defs) {
    const r = rawSections.find(
      (s): s is Record<string, unknown> =>
        isRecord(s) && String(s["key"]).toLowerCase() === def.key,
    );
    if (!r) continue;
    const n = node({ ...r, id: `sec:${def.key}`, title: r["title"] || def.title }, 1);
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
  const rawRelations: unknown[] = Array.isArray(raw["relations"]) ? raw["relations"] : [];
  const relations: OutlineRelation[] = rawRelations
    .filter(
      (r): r is Record<string, unknown> =>
        isRecord(r) &&
        ids.has(String(r["from"])) &&
        ids.has(String(r["to"])) &&
        String(r["from"]) !== String(r["to"]) &&
        isRelationType(r["type"]),
    )
    .map((r) => ({
      from: String(r["from"]),
      to: String(r["to"]),
      type: r["type"] as RelationType,
      ...(r["label"] ? { label: clipText(r["label"], 12) } : {}),
    }))
    .slice(0, 20);

  const outline: PaperOutline = {
    version: 1,
    kind,
    oneLine: clipText(raw["one_line"] ?? raw["oneLine"], 120),
    sections,
    relations: kind === "survey" ? relations : [],
    model,
    created: Date.now(),
  };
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
