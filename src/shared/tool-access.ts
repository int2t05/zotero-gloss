export const writeToolLabels = {
  create_highlight: "创建高亮",
  update_annotation_comment: "修改批注评论",
  delete_annotation: "将批注移入回收站",
  change_annotations: "批量改色、替换标签、合并或重建批注（可将来源移入回收站）",
  memory_write: "写入论文记忆",
  edit: "新建或覆盖本机文件",
  bash: "执行本机预设命令",
};

/** 仅在本机工具挂载时才会暴露的写工具。 */
export const LOCAL_WRITE_TOOLS: ReadonlySet<string> = new Set<keyof typeof writeToolLabels>([
  "edit",
  "bash",
]);

/** 按当前会话是否挂载本机工具返回可用写工具名列表。 */
export function availableWriteToolNames(localTools = true): string[] {
  return Object.keys(writeToolLabels).filter((name) => localTools || !LOCAL_WRITE_TOOLS.has(name));
}

export function selectedWriteTools(value: unknown): string[] {
  const names = typeof value === "string" ? value.split(",") : [];
  return Object.keys(writeToolLabels).filter((name) => names.includes(name));
}
