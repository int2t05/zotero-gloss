/**
 * Paper outline service: generates the 文章脉络 with the LLM (one paper at a
 * time, in the background), caches it in the plugin database, and resolves
 * outline anchors to regions on PDF pages.
 */
import { getSettings } from "../platform/config";
import { Emitter } from "../platform/events";
import { extractJson } from "../platform/json";
import { getModel, pickThinking, streamText } from "../runtime/llm";
import {
  normalizeOutline,
  parsePartialJson,
  type OutlineAnchor,
  type PaperOutline,
} from "./outline-schema";
import { buildOutlineInput, buildOutlinePrompt, OUTLINE_INPUT_BUDGET } from "./outline-prompt";
import { parseFigureLabel, validateAnchors } from "./outline-anchor";
import { figureRegion, paragraphRange, unionRects, type Rect } from "./outline-geometry";
import {
  getItem,
  getMainAttachment,
  getPaperText,
  paperKey,
  paperMetadata,
  refFromItem,
  topLevelItem,
  type PaperRef,
} from "../pdf/paper";
import { getPageData } from "../platform/reader-utils";
import { charsText } from "../annotation/annotate";
import { kvDelete, kvGet, kvSet } from "../platform/db";
import {
  buildCharIndex,
  findQuote,
  getRangeRects,
  hasMultipleMatches,
  normalizeForMatch,
} from "../pdf/text";

export type OutlineState =
  | { status: "idle" }
  /** `partial`: the outline streamed so far (the tree grows as it arrives); `rev` bumps on each update. */
  | {
      status: "loading";
      stage: string;
      started: number;
      partial?: PaperOutline;
      rev?: number;
      thinking?: string;
    }
  | { status: "ready"; outline: PaperOutline }
  | { status: "error"; message: string };

export interface OutlineChange {
  key: string;
  state: OutlineState;
}

const KV_PREFIX = "outline:v1:";

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

function legacyOutlineCacheKey(att: ZoteroItem | null): string | null {
  const parent = att?.parentItem;
  if (!parent || !att?.isPDFAttachment?.()) return null;
  const pdfs = Zotero.Items.get(parent.getAttachments()).filter(
    (a) => !a.deleted && a.isPDFAttachment?.(),
  );
  if (pdfs.length !== 1 || pdfs[0]?.id !== att.id) return null;
  const parentRef = refFromItem(parent);
  return parentRef ? KV_PREFIX + paperKey(parentRef) : null;
}

/** 解析脉络缓存的唯一权威键（PDF 优先绑定附件键，避免多附件串读；否则回退到 ref）。 */
async function resolveOutlineCacheKey(
  ref: PaperRef,
): Promise<{ att: ZoteroItem | null; cacheKey: string }> {
  const item = getItem(ref);
  const att = (await getMainAttachment(item)) as ZoteroItem | null;
  const target: PaperRef = att?.isPDFAttachment?.()
    ? { libraryID: att.libraryID, itemKey: att.key }
    : ref;
  return { att, cacheKey: KV_PREFIX + paperKey(target) };
}

export class OutlineService {
  readonly changes = new Emitter<OutlineChange>();
  private states = new Map<string, OutlineState>();
  private queue: PaperRef[] = [];
  private running = false;
  private disposed = false;
  private current: { key: string; ctrl: AbortController } | null = null;

  state(ref: PaperRef): OutlineState {
    return this.states.get(paperKey(ref)) || { status: "idle" };
  }

  private set(ref: PaperRef, state: OutlineState): void {
    const key = paperKey(ref);
    this.states.set(key, state);
    this.changes.emit({ key, state });
  }

  /** Load a cached outline (memory → database). */
  async load(ref: PaperRef): Promise<OutlineState> {
    const cur = this.state(ref);
    if (cur.status !== "idle") return cur;
    const outline = await loadCachedOutline(ref);
    if (outline && this.state(ref).status === "idle") this.set(ref, { status: "ready", outline });
    return this.state(ref);
  }

  generate(ref: PaperRef, force = false): void {
    const key = paperKey(ref);
    if (this.queue.some((q) => paperKey(q) === key)) return;
    const st = this.state(ref);
    if (st.status === "loading" || (st.status === "ready" && !force)) return;
    this.set(ref, {
      status: "loading",
      stage: this.running ? "排队中…" : "读取全文…",
      started: Date.now(),
    });
    // The paper the user is looking at goes first
    this.queue.unshift(ref);
    void this.pump();
  }

  /** Stop a queued or running generation; the paper goes back to its cached outline (or idle). */
  cancel(ref: PaperRef): void {
    const key = paperKey(ref);
    this.queue = this.queue.filter((q) => paperKey(q) !== key);
    if (this.current?.key === key) this.current.ctrl.abort();
    this.states.delete(key);
    this.changes.emit({ key, state: { status: "idle" } });
    void this.load(ref);
  }

  async clear(ref: PaperRef): Promise<void> {
    const key = paperKey(ref);
    this.queue = this.queue.filter((q) => paperKey(q) !== key);
    if (this.current?.key === key) this.current.ctrl.abort();
    const { att, cacheKey } = await resolveOutlineCacheKey(ref);
    await kvDelete(cacheKey);
    const legacyKey = legacyOutlineCacheKey(att);
    if (legacyKey && legacyKey !== cacheKey) await kvDelete(legacyKey);
    this.set(ref, { status: "idle" });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const ref = this.queue.shift();
        if (!ref) break;
        const job = { key: paperKey(ref), ctrl: new AbortController() };
        this.current = job;
        try {
          const outline = await this.run(ref, job.ctrl.signal);
          if (job.ctrl.signal.aborted) continue;
          const { cacheKey } = await resolveOutlineCacheKey(ref);
          await kvSet(cacheKey, JSON.stringify(outline));
          this.set(ref, { status: "ready", outline });
        } catch (e: unknown) {
          if (this.disposed) return;
          if (job.ctrl.signal.aborted) continue; // cancelled: cancel() already reset the state
          Zotero.logError(e);
          this.set(ref, { status: "error", message: errorMessage(e) });
        } finally {
          this.current = null;
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async run(ref: PaperRef, signal: AbortSignal): Promise<PaperOutline> {
    const item = getItem(ref);
    if (!item) throw new Error("找不到该文献");
    const started = Date.now();
    const stage = (s: string) => {
      if (!signal.aborted) this.set(ref, { status: "loading", stage: s, started });
    };
    stage("读取全文…");
    const text = await getPaperText(item);
    if (!text.pages.some((p) => p.trim()))
      throw new Error("没有可读取的全文（需要带文字层的 PDF）");
    const top = topLevelItem(item) ?? item;
    const meta = paperMetadata(top);
    const settings = getSettings();
    const modelId = settings.outlineModel || settings.quickModel;
    const abstract = meta["abstract"];
    const prompt = buildOutlinePrompt({
      title: meta["title"] || "",
      ...(abstract !== undefined ? { abstract } : {}),
      language: settings.replyLanguage || "简体中文",
      text: buildOutlineInput(text.pages, text.headings, OUTLINE_INPUT_BUDGET),
    });
    const totalPages = text.totalPages || text.pages.length;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      stage(attempt ? "重新梳理…" : "思考中…");
      // 重试时附带上一次解析/校验失败原因，减少模型重复输出无效 JSON 的概率。
      const retryPrompt =
        attempt && lastErr
          ? `${prompt}\n\nPrevious attempt failed (${errorMessage(lastErr).slice(0, 200)}). Return ONLY a valid JSON object matching the schema.`
          : prompt;
      let rev = 0;
      let lastEmit = 0;
      let lastSize = 0;
      let lastThink = 0;
      let writing = false;
      let thinking = "";
      const reasoning = attempt
        ? undefined
        : pickThinking(getModel(modelId), settings.outlineThinking);
      const reply = await streamText(
        { messages: [{ role: "user", content: retryPrompt, timestamp: Date.now() }] },
        {
          model: modelId,
          // Default 中 (medium); models without it use the next lower level (DeepSeek Flash: low)
          ...(reasoning !== undefined ? { reasoning } : {}),
          signal,
          maxTokens: 16000,
        },
        (e) => {
          if (signal.aborted) return;
          if (e.type === "thinking") {
            // Show the reasoning while waiting (throttled; only the tail is kept)
            const now = Date.now();
            if (now - lastThink < 200) return;
            lastThink = now;
            thinking = e.thinking.slice(-3000);
            this.set(ref, { status: "loading", stage: "思考中…", started, thinking, rev });
            return;
          }
          if (!writing) {
            writing = true;
            thinking = e.thinking.slice(-3000);
            this.set(ref, { status: "loading", stage: "生成中…", started, thinking, rev });
          }
          // Re-parse the growing JSON a few times per second and publish the partial tree
          const now = Date.now();
          if (now - lastEmit < 160 || e.text.length === lastSize) return;
          lastEmit = now;
          lastSize = e.text.length;
          const raw = parsePartialJson(e.text, { completeStringsOnly: true });
          if (!raw) return;
          try {
            const partial = normalizeOutline(raw, totalPages, modelId, true);
            if (partial.sections.length)
              this.set(ref, {
                status: "loading",
                stage: "生成中…",
                started,
                partial,
                rev: ++rev,
                thinking,
              });
          } catch {
            // wait for more text
          }
        },
      );
      try {
        const outline = normalizeOutline(extractJson(reply), totalPages, modelId);
        stage("定位段落…");
        validateAnchors(outline, text.pages);
        return outline;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`脉络生成失败：${errorMessage(lastErr)}`);
  }

  dispose(): void {
    this.disposed = true;
    this.current?.ctrl.abort();
    this.queue = [];
    this.changes.clear();
  }
}

/** Cached outline without touching the service state (for agent tools). */
export async function loadCachedOutline(ref: PaperRef): Promise<PaperOutline | null> {
  try {
    const { att, cacheKey } = await resolveOutlineCacheKey(ref);
    let raw = await kvGet(cacheKey);
    // 旧缓存没有附件标识。仅在唯一 PDF 时迁移，避免附件排序变化导致旧脉络串到另一篇。
    if (!raw) {
      const legacyKey = legacyOutlineCacheKey(att);
      if (legacyKey && legacyKey !== cacheKey) {
        raw = await kvGet(legacyKey);
        if (raw) await kvSet(cacheKey, raw);
      }
    }
    const o = raw ? (JSON.parse(raw) as Partial<PaperOutline>) : null;
    return o?.version === 1 && Array.isArray(o.sections) ? (o as PaperOutline) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Locating anchors on the page

export interface AnchorRegion {
  ambiguous?: boolean;
  pageIndex: number;
  /** Box around the paragraph / figure (PDF user space), null = whole page. */
  box: Rect | null;
  /** Finer rects to emphasise inside the box (the quoted lines). */
  focus: Rect[];
  /** Text of the focus rects, its first char index on the page, and the page viewBox. */
  text?: string;
  start?: number;
  viewBox?: number[];
  /** Whether the anchor targets a figure / table rather than a prose quote. */
  isFigure?: boolean;
  /** Original quote / caption query for DOM fallback in Reading Mode. */
  query?: string;
}

const regionCache = new WeakMap<ZoteroReader, Map<string, AnchorRegion>>();

export async function resolveAnchor(
  reader: ZoteroReader,
  anchor: OutlineAnchor,
): Promise<AnchorRegion | null> {
  if (!anchor.page) return null;
  const pageIndex = anchor.page - 1;
  const key = `${pageIndex}|${anchor.quote || ""}|${anchor.figure || ""}|${anchor.caption || ""}`;
  let cache = regionCache.get(reader);
  if (!cache) {
    cache = new Map();
    regionCache.set(reader, cache);
  }
  const hit = cache.get(key);
  if (hit) return hit;

  const initialQuery = anchor.quote || anchor.caption;
  let region: AnchorRegion = {
    pageIndex,
    box: null,
    focus: [],
    isFigure: !!anchor.figure,
    ...(initialQuery !== undefined ? { query: initialQuery } : {}),
  };
  try {
    const data = await getPageData(reader, pageIndex);
    const chars = data.chars;
    if (chars.length) {
      const index = buildCharIndex(chars);
      const fig = anchor.figure ? parseFigureLabel(anchor.figure) : null;
      const cap = anchor.caption ? findQuote(chars, anchor.caption.slice(0, 60), index) : null;
      if (fig && cap) {
        const box = figureRegion(chars, cap[0], cap[1], fig.kind);
        if (box) {
          region = {
            pageIndex,
            box,
            focus: [],
            isFigure: true,
            ...(anchor.caption !== undefined ? { query: anchor.caption } : {}),
          };
        }
      } else if (anchor.quote) {
        const query = normalizeForMatch(anchor.quote);
        if (hasMultipleMatches(index.text, query)) {
          return { ...region, ambiguous: true };
        }
        const m = findQuote(chars, anchor.quote, index);
        if (m) {
          const [ps, pe] = paragraphRange(chars, m[0], m[1]);
          const lines = getRangeRects(chars, ps, pe);
          region = {
            pageIndex,
            box: unionRects(lines),
            focus: getRangeRects(chars, m[0], m[1]),
            text: charsText(chars, m[0], m[1]),
            start: m[0],
            viewBox: data.viewBox,
            isFigure: false,
            query: anchor.quote,
          };
        }
      }
    }
  } catch (e) {
    Zotero.debug(`[Gloss] outline anchor: ${e}`);
  }
  if (region.box) cache.set(key, region);
  return region;
}
