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
