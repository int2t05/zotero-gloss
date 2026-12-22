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
