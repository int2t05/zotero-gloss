import type { ContextTracker } from "./context";
import { getAnnotations, getItem, getMainAttachment, getPaperText } from "./paper";
import { findReader, getCurrentPageIndex } from "./reader-utils";

export class ReadingAccess {
  constructor(private context: ContextTracker) {}

  private async target() {
    this.context.refresh();
    const ctx = this.context.get();
    if (!ctx) throw new Error("请先打开论文");
    const attachment = ctx.attachmentID
      ? Zotero.Items.get(ctx.attachmentID)
      : await getMainAttachment(getItem(ctx.ref));
    if (
      ctx !== this.context.get() ||
      !attachment ||
      attachment.deleted ||
      attachment.libraryID !== ctx.ref.libraryID ||
      (attachment.parentItem || attachment).key !== ctx.ref.itemKey
    ) {
      throw new Error("未找到当前论文附件");
    }
    return { ctx, attachment };
  }

  async page(number?: number) {
    const { attachment } = await this.target();
    const pdf = await getPaperText(attachment);
    const reader = findReader(attachment.id);
    const current = reader ? getCurrentPageIndex(reader) : null;
    if (!pdf.pages.length) throw new Error("此附件没有可读取的正文");
    const index = Math.max(0, Math.min(pdf.pages.length - 1, number ? number - 1 : (current ?? 0)));
    return { text: pdf.pages[index] ?? "", number: index + 1, total: pdf.pages.length };
  }

  async annotations() {
    return getAnnotations((await this.target()).attachment);
  }

  async edit(key: string, previous: string, comment: string) {
    const { attachment } = await this.target();
    const ann = attachment.getAnnotations().find((a: any) => a.key === key);
    if (!ann?.isEditable() || ann.annotationIsExternal) throw new Error("该批注不可编辑");
    if ((ann.annotationComment || "") !== previous) throw new Error("批注已变化，请刷新后重试");
    ann.annotationComment = comment;
    await ann.saveTx();
  }

  async remove(keys: string[]) {
    const { attachment } = await this.target();
    const selected = new Set(keys);
    const items = attachment.getAnnotations().filter((a: any) => selected.has(a.key));
    if (
      !items.length ||
      items.length !== selected.size ||
      items.some((a: any) => !a.isEditable() || a.annotationIsExternal)
    ) {
      throw new Error("选择包含已变化或不可编辑的批注，请刷新");
    }
    if (
      !Zotero.getMainWindow().confirm(
        "永久删除当前附件选中的 " + items.length + " 条批注及评论？此操作无法撤销。",
      )
    )
      return false;
    if ((await this.target()).attachment.id !== attachment.id) throw new Error("当前论文已变化");
    await Zotero.DB.executeTransaction(async () => {
      for (const item of items) await item.erase();
    });
    return true;
  }
}
