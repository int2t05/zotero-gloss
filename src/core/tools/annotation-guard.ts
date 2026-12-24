/**
 * 批注操作作用域校验纯函数：确保仅修改或软删除当前论文的可编辑批注。
 */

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
