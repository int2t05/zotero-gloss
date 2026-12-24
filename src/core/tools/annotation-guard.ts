/**
 * 批注操作作用域校验、重叠检测、语义提醒与审计汇总纯函数。
 */
import { COMMENT_TARGET_LENGTH, visibleLength } from "../../shared/note-format.ts";
import {
  colorRoles,
  normalizeTag,
  ZOTERO_COLORS,
  type ColorKey,
} from "../../shared/reading-colors.ts";

export interface AnnotationLike {
  deleted?: boolean;
  annotationIsExternal?: boolean;
  parentID?: number;
  parentItem?: { parentID?: number };
  isAnnotation?(): boolean;
  isEditable?(): boolean;
}

export interface PaperTargetLike {
  id: number;
  isAttachment(): boolean;
}

/** 校验批注属于当前论文且可编辑，否则抛出明确错误。 */
export function assertEditablePaperAnnotation(
  ann: AnnotationLike | null | undefined,
  target: PaperTargetLike,
  action: "修改" | "删除",
): void {
  const belongsToTarget = target.isAttachment()
    ? ann?.parentID === target.id
    : ann?.parentItem?.parentID === target.id;
  if (
    !ann?.isAnnotation?.() ||
    ann.deleted ||
    ann.annotationIsExternal ||
    !ann.isEditable?.() ||
    !belongsToTarget
  ) {
    throw new Error(`仅可${action}当前论文的可编辑批注`);
  }
}

export interface ViewAnnotationLike {
  deleted?: boolean;
  annotationPosition?: string;
  parentItem?: {
    id?: number;
    deleted?: boolean;
    parentID?: number;
    parentItem?: { key?: string };
    isPDFAttachment?(): boolean;
  };
  isAnnotation?(): boolean;
}

/** 校验批注存在、未删除、归属目标论文/附件，并安全解析页码与区域坐标。 */
export function parseAnnotationViewport(
  ann: ViewAnnotationLike | null | undefined,
  target: { id?: number; key?: string; isAttachment(): boolean },
  annotationKey: string,
): {
  attachment: NonNullable<ViewAnnotationLike["parentItem"]>;
  pageIndex: number;
  rect: number[] | null;
} {
  if (!ann || ann.deleted || !ann.isAnnotation?.()) {
    throw new Error(`找不到批注 ${annotationKey}`);
  }
  const attachment = ann.parentItem;
  if (!attachment || attachment.deleted) {
    throw new Error(`批注 ${annotationKey} 的所属附件不存在或已删除`);
  }
  const belongsToTarget = target.isAttachment()
    ? attachment.id === target.id
    : attachment.parentID === target.id ||
      (Boolean(target.key) && attachment.parentItem?.key === target.key);
  if (!belongsToTarget) {
    throw new Error(`批注 ${annotationKey} 不属于当前论文，无法查看`);
  }
  let pos: unknown;
  try {
    pos = JSON.parse(String(ann.annotationPosition ?? ""));
  } catch {
    throw new Error(`批注 ${annotationKey} 的位置信息无效，无法解析`);
  }
  const pageIndex = (pos as { pageIndex?: unknown } | null)?.pageIndex;
  if (typeof pageIndex !== "number" || !Number.isInteger(pageIndex) || pageIndex < 0) {
    throw new Error(`批注 ${annotationKey} 的位置信息缺少有效页码`);
  }
  const rects = (pos as { rects?: unknown } | null)?.rects;
  const rect = Array.isArray(rects) && Array.isArray(rects[0]) ? (rects[0] as number[]) : null;
  return { attachment, pageIndex, rect };
}

export type NormalizedRect = [number, number, number, number];

export interface AnnotationOverlapSummary {
  key: string;
  pageLabel: string;
  text: string;
}

export interface OverlapCandidateLike {
  key?: string;
  deleted?: boolean;
  annotationText?: string;
  annotationPageLabel?: string;
  annotationPosition?: string;
  isAnnotation?(): boolean;
}

function toNormalizedRect(raw: unknown): NormalizedRect | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const [x1, y1, x2, y2] = raw;
  if (
    typeof x1 !== "number" ||
    typeof y1 !== "number" ||
    typeof x2 !== "number" ||
    typeof y2 !== "number" ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/** 安全解析批注位置 JSON 或对象中的页码与规范化矩形列表；无效时返回 null。 */
export function parsePositionRects(
  position: string | { pageIndex?: unknown; rects?: unknown } | null | undefined,
): { pageIndex: number; rects: NormalizedRect[] } | null {
  if (position === null || position === undefined) return null;
  let parsed: unknown = position;
  if (typeof position === "string") {
    try {
      parsed = JSON.parse(position);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const pageIndex = (parsed as { pageIndex?: unknown }).pageIndex;
  if (typeof pageIndex !== "number" || !Number.isInteger(pageIndex) || pageIndex < 0) return null;
  const rawRects = (parsed as { rects?: unknown }).rects;
  if (!Array.isArray(rawRects)) return null;
  const rects: NormalizedRect[] = [];
  for (const r of rawRects) {
    const norm = toNormalizedRect(r);
    if (norm) rects.push(norm);
  }
  return rects.length ? { pageIndex, rects } : null;
}

/** 判断两个轴对齐矩形是否严格重叠（仅边界相贴不算重叠）。 */
export function rectsOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
  return Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1]);
}

/** 规范化并截断批注文本摘要，用于工具返回与重叠告警。 */
export function summarizeText(text: unknown, limit = 80): string {
  const cleaned = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
}

/** 查找同页中与目标矩形重叠的未删除批注摘要。 */
export function findOverlappingAnnotations(
  target: { pageIndex: number; rects: readonly (readonly number[])[] },
  existing: readonly OverlapCandidateLike[],
  excludeKey?: string,
): AnnotationOverlapSummary[] {
  const targetRects: NormalizedRect[] = [];
  for (const r of target.rects) {
    const norm = toNormalizedRect(r);
    if (norm) targetRects.push(norm);
  }
  if (!targetRects.length) return [];

  const overlaps: AnnotationOverlapSummary[] = [];
  for (const ann of existing) {
    if (!ann || ann.deleted) continue;
    if (excludeKey && ann.key === excludeKey) continue;
    if (ann.isAnnotation && !ann.isAnnotation()) continue;
    const pos = parsePositionRects(ann.annotationPosition);
    if (!pos || pos.pageIndex !== target.pageIndex) continue;
    const hit = targetRects.some((tr) => pos.rects.some((er) => rectsOverlap(tr, er)));
    if (hit) {
      overlaps.push({
        key: String(ann.key ?? ""),
        pageLabel: ann.annotationPageLabel || String(pos.pageIndex + 1),
        text: summarizeText(ann.annotationText),
      });
    }
  }
  return overlaps;
}

/** 生成创建或删除批注时的重叠提示文案。 */
export function formatOverlapWarning(
  overlaps: readonly AnnotationOverlapSummary[],
  context: "create" | "delete",
): string {
  if (!overlaps.length) return "";
  const list = overlaps
    .map((o) => `[${o.key}] (p.${o.pageLabel})${o.text ? ` "${o.text}"` : ""}`)
    .join("; ");
  return context === "create"
    ? `警告：该位置与已有同页批注重叠，请核对是否重复创建：${list}`
    : `警告：同页仍存在重叠批注，请核对后再决定是否继续删除：${list}`;
}

const COLOR_HEX_TO_KEY = new Map<string, ColorKey>(
  Object.entries(ZOTERO_COLORS).map(([k, v]) => [v.toLowerCase(), k as ColorKey]),
);

const COLOR_SYNONYM_TAGS = new Set<string>([
  ...Object.keys(colorRoles).map((k) => k.toLowerCase()),
  ...Object.values(colorRoles),
]);

function resolveColorKey(raw: string | undefined): ColorKey | "unknown" {
  const c = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!c) return "unknown";
  if (Object.hasOwn(colorRoles, c)) return c as ColorKey;
  return COLOR_HEX_TO_KEY.get(c) ?? "unknown";
}

const EXPERIMENT_CLUE_RE =
  /(\d|%|表|图|实验|数据|指标|基线|提升|下降|涨|降|倍|精度|准确率|召回|延迟|吞吐|开销|成本|评分|得分|p\s*=|acc|f1|bleu|rouge|loss|epoch|dataset|benchmark|table|fig|eq|ablation|sota)/i;
const SPECULATIVE_RE = /(推断|可能|猜测|大概|似乎|或许|未见数据|未给出实验|缺乏实验|推测)/;

export interface AnnotationSemanticInput {
  color?: string;
  style?: string;
  tags?: readonly string[];
  comment?: string;
}

/**
 * 检测颜色、样式、标签与评论之间的高频语义冲突（非阻塞提醒，不阻断写入）。
 */
export function checkAnnotationSemantics(input: AnnotationSemanticInput): string[] {
  const warnings: string[] = [];
  const colorKey = resolveColorKey(input.color);
  const style = (input.style || "highlight").trim().toLowerCase();
  const tags = (input.tags ?? []).map((t) => normalizeTag(t)).filter(Boolean);
  const comment = String(input.comment ?? "").trim();

  if (/^\s*\[分类\]/.test(comment) && colorKey === "yellow") {
    warnings.push("分类框架批注建议使用 purple（方法与机制），而非 yellow（核心结论）");
  }
  if (/^\s*\[机制\]/.test(comment) && style === "underline") {
    warnings.push("关键机制建议优先使用 highlight；underline 适用于术语、定义与引用");
  }
  if (/^\s*\[核查\]/.test(comment) && tags.includes("作者原文")) {
    warnings.push("核查/存疑类批注不宜标为「作者原文」，建议改用「待核实」或「我的推断」");
  }
  if (tags.includes("实验事实") && comment) {
    if (SPECULATIVE_RE.test(comment) || !EXPERIMENT_CLUE_RE.test(comment)) {
      warnings.push(
        "标注为「实验事实」但评论缺乏明显实验/数据线索，请确认是否应改用「我的推断」或「作者原文」",
      );
    }
  }
  return warnings;
}

/** 格式化非阻塞语义提醒文案；无冲突返回空字符串。 */
export function formatSemanticWarning(warnings: readonly string[]): string {
  if (!warnings.length) return "";
  return `语义提醒（非阻塞）：${warnings.join("；")}`;
}

export interface AnnotationAuditItem {
  type: string;
  color: string;
  text: string;
  comment: string;
  tags: readonly string[];
}

export interface AnnotationAuditSummary {
  total: number;
  colors: Record<ColorKey | "unknown", number>;
  styles: Record<string, number>;
  maxCommentLength: number;
  overTarget50: number;
  nonStandardTags: string[];
  duplicateQuotes: { quote: string; count: number }[];
}

/** 判断单个标签是否属于非标准标签（含 `#` 前缀、旧「脉络」标签或颜色同义词）。 */
function isNonStandardTag(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return true;
  if (trimmed === "脉络") return true;
  return COLOR_SYNONYM_TAGS.has(trimmed.toLowerCase());
}

/** 基于完整未删除批注集合生成确定性审计汇总。 */
export function summarizeAnnotations(anns: readonly AnnotationAuditItem[]): AnnotationAuditSummary {
  const colors: Record<ColorKey | "unknown", number> = {
    yellow: 0,
    blue: 0,
    purple: 0,
    green: 0,
    red: 0,
    unknown: 0,
  };
  const styles: Record<string, number> = {};
  let maxCommentLength = 0;
  let overTarget50 = 0;
  const nonStandardSet = new Set<string>();
  const quoteCounts = new Map<string, { sample: string; count: number }>();

  for (const a of anns) {
    const ck = resolveColorKey(a.color);
    colors[ck] += 1;

    const st = (a.type || "unknown").trim().toLowerCase() || "unknown";
    styles[st] = (styles[st] ?? 0) + 1;

    const len = visibleLength(a.comment || "");
    if (len > maxCommentLength) maxCommentLength = len;
    if (len > COMMENT_TARGET_LENGTH) overTarget50 += 1;

    for (const tag of a.tags || []) {
      if (isNonStandardTag(tag)) nonStandardSet.add(tag);
    }

    const normQuote = String(a.text || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (normQuote) {
      const existing = quoteCounts.get(normQuote);
      if (existing) existing.count += 1;
      else {
        quoteCounts.set(normQuote, {
          sample: summarizeText(a.text, 60),
          count: 1,
        });
      }
    }
  }

  const duplicateQuotes: { quote: string; count: number }[] = [];
  for (const entry of quoteCounts.values()) {
    if (entry.count >= 2) {
      duplicateQuotes.push({ quote: entry.sample, count: entry.count });
    }
  }

  return {
    total: anns.length,
    colors,
    styles,
    maxCommentLength,
    overTarget50,
    nonStandardTags: [...nonStandardSet],
    duplicateQuotes,
  };
}

/** 将确定性审计汇总格式化为 `get_annotations` 顶部文本块。 */
export function formatAnnotationSummaryHeader(summary: AnnotationAuditSummary): string {
  const colorParts = [
    ...Object.keys(colorRoles).map((k) => `${k}=${summary.colors[k as ColorKey]}`),
    ...(summary.colors.unknown ? [`unknown=${summary.colors.unknown}`] : []),
  ];
  const styleParts = Object.entries(summary.styles).map(([k, v]) => `${k}=${v}`);
  const lines = [
    `[Annotation Summary (all non-deleted)] total=${summary.total} | colors: ${colorParts.join(", ")} | styles: ${styleParts.join(", ") || "none"}`,
    `commentLength: max=${summary.maxCommentLength}, over${COMMENT_TARGET_LENGTH}=${summary.overTarget50} | nonStandardTags: ${summary.nonStandardTags.length ? summary.nonStandardTags.join(", ") : "none"} | duplicateQuotes: ${summary.duplicateQuotes.length ? summary.duplicateQuotes.map((d) => `"${d.quote}" (x${d.count})`).join("; ") : "none"}`,
  ];
  return lines.join("\n");
}
