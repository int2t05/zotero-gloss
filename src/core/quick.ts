/**
 * Selection quick actions from the reader popup: translate (fast, tool-less
 * stream) or agent actions (explain / summarize / ask) that run in an isolated
 * background session so they do not pollute the chat panel's active session.
 */
import { buildOrthogonalTags, colorRoles } from "../shared/reading-colors";
import { quotePrompt, translationPrompt } from "./selection-prompt";
import { getSettings, type QuickAction } from "./config";
import { saveReadingFile } from "./ui/save-file";
import { Emitter } from "./events";
import { streamText } from "./llm";
import { refFromItem, type PaperRef } from "./paper";
import type { SessionManager } from "./sessions";
import { saveImageAnnotation, saveSelectionAsHighlight } from "./annotate";
import { markdownToComment } from "../shared/note-format";
import type { RenderedRegion } from "./vision";
import { toImageContent } from "./vision";

export const IMAGE_ACTIONS = [
  {
    id: "explain",
    label: "解释这张图",
    prompt:
      "请结合论文上下文解释这张截图（第 {page} 页）：它展示了什么，关键信息、趋势或结论是什么，在论文论证中起什么作用。必要时查阅论文相关段落。",
  },
  {
    id: "transcribe",
    label: "转写内容",
    prompt:
      "请准确转写这张截图中的内容：公式用 LaTeX（$$...$$），表格用 Markdown 表格，文字原样输出；最后用一两句话说明它的含义。",
  },
];

export interface Selection {
  text: string;
  position: any;
  sortIndex?: string;
  pageLabel?: string;
}

export interface QuickJob {
  id: number;
  kind: "translate" | "agent" | "ask" | "image";
  label: string;
  selection: Selection;
  attachmentID: number;
  paper: PaperRef;
  status: "input" | "running" | "done" | "error";
  output: string;
  preference?: string;
  language?: string;
  error?: string;
  sessionId?: string;
  startIndex?: number;
  savedAnnotationKey?: string;
  /** Rendered region for image jobs. */
  image?: RenderedRegion;
  /** Existing image annotation this job was started from. */
  annotationKey?: string;
}

export class QuickService {
  readonly changes = new Emitter<QuickJob | null>();
  job: QuickJob | null = null;
  private seq = 0;
  private abortCtrl: AbortController | null = null;

  constructor(private sessions: SessionManager) {}

  private set(job: QuickJob | null) {
    this.job = job;
    this.changes.emit(job ? { ...job } : null);
  }

  private patch(p: { [K in keyof QuickJob]?: QuickJob[K] | undefined }) {
    if (!this.job) return;
    const defined: Partial<QuickJob> = {};
    for (const [k, v] of Object.entries(p) as [
      keyof QuickJob,
      QuickJob[keyof QuickJob] | undefined,
    ][]) {
      if (v === undefined) delete this.job[k];
      else Object.assign(defined, { [k]: v });
    }
    Object.assign(this.job, defined);
    this.changes.emit({ ...this.job });
  }

  /**
   * Stop the running job without announcing "no job": the card for the new job is already
   * open, and a null event would close it (the 2nd quick action showed nothing).
   */
  private abortCurrent(): void {
    this.abortCtrl?.abort();
    this.abortCtrl = null;
  }

  async start(
    action: QuickAction | { id: "ask"; label: string; mode: "ask"; prompt: "" },
    attachmentID: number,
    selection: Selection,
  ): Promise<QuickJob | null> {
    this.abortCurrent();
    const att = Zotero.Items.get(attachmentID);
    const paper = att && refFromItem(att);
    if (!paper) return null;
    const kind =
      action.mode === "translate" ? "translate" : action.mode === "ask" ? "ask" : "agent";
    const job: QuickJob = {
      id: ++this.seq,
      kind,
      label: action.label,
      preference: action.prompt,
      selection,
      attachmentID,
      paper,
      status: kind === "ask" ? "input" : "running",
      output: "",
    };
    this.set(job);
    if (kind === "translate") void this.translate(job);
    else if (kind === "agent") await this.runAgent(job, quotePrompt(selection, action.prompt));
    return job;
  }

  /** 框图 / image annotation: show the image with action choices. */
  startImage(attachmentID: number, image: RenderedRegion, annotationKey?: string): QuickJob | null {
    this.abortCurrent();
    const att = Zotero.Items.get(attachmentID);
    const paper = att && refFromItem(att);
    if (!paper) return null;
    const job: QuickJob = {
      id: ++this.seq,
      kind: "image",
      label: "框图提问",
      selection: {
        text: "",
        position: { pageIndex: image.pageIndex, rects: [image.rect] },
        pageLabel: image.pageLabel,
      },
      attachmentID,
      paper,
      status: "input",
      output: "",
      image,
      ...(annotationKey !== undefined ? { annotationKey } : {}),
    };
    this.set(job);
    return job;
  }

  /** Run an image action (or free question) on the current image job. */
  async runImage(prompt: string): Promise<void> {
    const job = this.job;
    if (!job?.image) return;
    if (job.sessionId) return this.runAgent(job, prompt);
    const label = job.annotationKey ? "图片批注 " + job.annotationKey : "框选区域";
    const text = prompt.replace("{page}", job.image.pageLabel);
    return this.runAgent(job, text + "\n\n（" + label + "，第 " + job.image.pageLabel + " 页）");
  }

  /** For "ask": the user typed a question about the selection. */
  async submitAsk(question: string): Promise<void> {
    const job = this.job;
    if (!job || !question.trim()) return;
    if (job.kind === "translate") {
      if (job.status !== "done") return;
      const context = quotePrompt(job.selection, "以下是论文原文及其译文。");
      const { savedAnnotationKey: _saved, ...rest } = job;
      const next: QuickJob = {
        ...rest,
        id: ++this.seq,
        kind: "agent",
        status: "running",
        output: "",
      };
      this.set(next);
      return this.runAgent(
        next,
        context + "\n\n译文：\n> " + job.output.replace(/\n/g, "\n> ") + "\n\n" + question.trim(),
      );
    }
    if (job.kind === "image") return this.runImage(question.trim());
    return this.runAgent(
      job,
      job.sessionId ? question.trim() : quotePrompt(job.selection, question.trim()),
    );
  }

  /** 首次发送附上选区并后台新建独立会话（不覆盖面板活跃会话），追问复用原会话，已关闭的卡片不再发起请求。 */
  private async runAgent(job: QuickJob, prompt: string): Promise<void> {
    this.patch({ status: "running", error: undefined });
    const isNew = !job.sessionId;
    let createdId: string | null = null;
    const discardCreated = async () => {
      if (createdId) await this.sessions.remove(createdId).catch(() => {});
    };
    try {
      let sessionId = job.sessionId;
      if (!sessionId) {
        createdId = (await this.sessions.create(job.paper, { activate: false })).id;
        sessionId = createdId;
      }
      if (!sessionId) return;
      if (this.job?.id !== job.id) {
        await discardCreated();
        return;
      }
      const rt = await this.sessions.open(sessionId);
      if (this.job?.id !== job.id) {
        await discardCreated();
        return;
      }
      if (isNew) {
        job.sessionId = sessionId;
        this.patch({ sessionId, startIndex: 0 });
      }
      const images = isNew && job.image ? [toImageContent(job.image)] : [];
      const startIndex = await rt.send(prompt, images, job.attachmentID);
      if (this.job?.id === job.id && isNew && startIndex !== 0) this.patch({ startIndex });
    } catch (e: any) {
      if (!job.sessionId) await discardCreated();
      if (this.job?.id === job.id) this.patch({ status: "error", error: String(e?.message || e) });
    }
  }

  retranslate(id: number, language: string): void {
    if (this.job?.id !== id || this.job.kind !== "translate") return;
    this.abortCurrent();
    const { error: _err, savedAnnotationKey: _saved, ...rest } = this.job;
    const next: QuickJob = { ...rest, id: ++this.seq, language, status: "running", output: "" };
    this.set(next);
    void this.translate(next);
  }

  copyText(id: number, text: string): boolean {
    if (this.job?.id !== id || !text.trim()) return false;
    if (this.job.kind === "translate" && this.job.status !== "done") return false;
    Zotero.Utilities.Internal.copyTextToClipboard(text);
    return true;
  }

  private async translate(job: QuickJob): Promise<void> {
    const s = getSettings();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    try {
      const result = await streamText(
        {
          systemPrompt: translationPrompt(
            job.language || s.targetLanguage,
            job.preference || "",
            !!job.language,
          ),
          messages: [{ role: "user", content: job.selection.text, timestamp: Date.now() }],
        },
        { model: s.quickModel, signal: ctrl.signal },
        (ev) => {
          if (this.job?.id === job.id && ev.type === "text") this.patch({ output: ev.text });
        },
      );
      if (ctrl.signal.aborted || this.job?.id !== job.id) return;
      if (!result.trim()) throw new Error("模型未返回译文");
      this.patch({ status: "done", output: result.trim() });
    } catch (e: any) {
      if (this.job?.id === job.id && !ctrl.signal.aborted)
        this.patch({ status: "error", error: String(e?.message || e) });
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  async saveImage(id: number): Promise<void> {
    const image = this.job?.id === id && this.job.image;
    if (!image) return;
    const bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
    await saveReadingFile(
      "Gloss-p" + (image.pageIndex + 1),
      image.mimeType === "image/jpeg" ? "jpg" : "png",
      bytes,
    );
  }

  /** Save the selection as a highlight with the given comment (e.g. the translation). */
  async saveAsAnnotation(
    markdown: string,
    expectedId?: number,
    role = "",
    labels = "",
  ): Promise<string | null> {
    const job = this.job;
    if (!job || (expectedId !== undefined && job.id !== expectedId)) return null;
    const att = Zotero.Items.get(job.attachmentID);
    if (!att || att.deleted) throw new Error("原附件不存在或已被删除");
    if (job.kind === "image" && job.image) {
      if (job.annotationKey) {
        const ann = Zotero.Items.getByLibraryAndKey(att.libraryID, job.annotationKey);
        if (ann) {
          // Zotero comments only render b / i / sub / sup: convert markdown + LaTeX
          const comment = markdownToComment(markdown);
          ann.annotationComment = ann.annotationComment
            ? `${ann.annotationComment}\n\n${comment}`
            : comment;
          await ann.saveTx();
          if (this.job?.id === job.id) this.patch({ savedAnnotationKey: job.annotationKey });
          return job.annotationKey;
        }
      }
      if (job.image.selection) {
        const key = await saveSelectionAsHighlight(
          att,
          job.image.selection,
          markdown,
          undefined,
          markdown.trim() ? undefined : { type: "highlight", tags: [] },
        );
        if (this.job?.id === job.id) this.patch({ savedAnnotationKey: key });
        return key;
      }
      const key = await saveImageAnnotation(att, job.image, markdown);
      if (this.job?.id === job.id) this.patch({ savedAnnotationKey: key, annotationKey: key });
      return key;
    }
    const hasColor = Boolean(role && Object.hasOwn(colorRoles, role));
    const tags = buildOrthogonalTags({
      extra: labels.split(/[,，]/),
      includeAiTag: getSettings().annotationTag,
    });
    const key = await saveSelectionAsHighlight(
      att,
      job.selection,
      markdown,
      hasColor ? role : undefined,
      { type: "highlight", tags },
    );
    if (this.job?.id === job.id) this.patch({ savedAnnotationKey: key });
    return key;
  }

  cancel(): void {
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    if (this.job) this.set(null);
  }
}
