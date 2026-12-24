import { useEffect, useRef, useState } from "preact/hooks";
import { clone, getApi } from "./api";
import { Markdown } from "./markdown";
import {
  CONCLUSION_SOURCE_META,
  type AnnotationInfo,
  type ConclusionSource,
} from "../shared/protocol";

const api = getApi();
type Page = { text: string; number: number; total: number };

export function Reading({
  libraryID,
  quote,
  conclusion,
  conclusionSource,
  annotationsVersion = 0,
  onRegenerateConclusion,
  onClearConclusion,
  onClose,
}: {
  libraryID: number;
  conclusion: string;
  conclusionSource?: ConclusionSource | null;
  annotationsVersion?: number;
  onRegenerateConclusion?: (() => Promise<void> | void) | undefined;
  onClearConclusion?: (() => Promise<void> | void) | undefined;
  quote: (text: string, pageLabel: string) => void;
  onClose?: () => void;
}) {
  const [view, setView] = useState("正文");
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const [items, setItems] = useState<AnnotationInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [busyConclusion, setBusyConclusion] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const seq = useRef(0);
  const lastAnnotationsVersion = useRef(annotationsVersion);
  const editInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editingKey) editInputRef.current?.focus();
  }, [editingKey]);

  useEffect(() => {
    if (!conclusion && view === "结论") void load("正文");
  }, [conclusion, view]);
  useEffect(() => {
    void load("正文");
  }, []);
  useEffect(() => {
    if (annotationsVersion === lastAnnotationsVersion.current) return;
    lastAnnotationsVersion.current = annotationsVersion;
    if (view === "批注") void load("批注", undefined, true);
  }, [annotationsVersion, view]);

  async function load(next: string, number?: number, silent = false) {
    const id = ++seq.current;
    setView(next);
    if (!silent) {
      setSelected([]);
      setEditingKey(null);
      setMessage(next && next !== "结论" ? "正在读取…" : "");
      setItems([]);
      setPage(null);
    }
    if (!next || next === "结论") return;
    try {
      if (next === "正文") {
        const data = clone(await api.reading.page(number));
        if (id !== seq.current) return;
        setPage(data);
      } else {
        const data = clone(await api.reading.annotations());
        if (id !== seq.current) return;
        setItems(data);
        if (silent) {
          const validKeys = new Set(data.map((a) => a.key));
          setSelected((prev) => prev.filter((k) => validKeys.has(k)));
        }
      }
      setMessage("");
    } catch (e) {
      if (id === seq.current) setMessage(String(e));
    }
  }

  function startEdit(item: AnnotationInfo) {
    setEditingKey(item.key);
    setDraftComment(item.comment);
  }

  function cancelEdit() {
    setEditingKey(null);
    setDraftComment("");
  }

  async function saveEdit(item: AnnotationInfo) {
    if (savingEdit) return;
    if (draftComment === item.comment) {
      cancelEdit();
      return;
    }
    setSavingEdit(true);
    try {
      await api.reading.edit(item.key, item.comment, draftComment);
      cancelEdit();
      await load("批注", undefined, true);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setSavingEdit(false);
    }
  }

  async function remove() {
    try {
      if (await api.reading.remove(selected)) await load("批注", undefined, true);
    } catch (e) {
      setMessage(String(e));
    }
  }

  async function regenerateConclusion() {
    if (!onRegenerateConclusion || busyConclusion) return;
    setBusyConclusion(true);
    setMessage("");
    try {
      await onRegenerateConclusion();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusyConclusion(false);
    }
  }

  async function clearConclusion() {
    if (!onClearConclusion || busyConclusion) return;
    setBusyConclusion(true);
    setMessage("");
    try {
      await onClearConclusion();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusyConclusion(false);
    }
  }

  const tabs = conclusion ? ["正文", "批注", "结论"] : ["正文", "批注"];
  const sourceMeta = CONCLUSION_SOURCE_META[conclusionSource ?? "legacy"];
  const visible = items.filter((a) =>
    [a.text, a.comment, a.color, ...a.tags]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );

  return (
    <div class={expanded ? "reading-wrap is-expanded" : "reading-wrap"}>
      <div class="reading-tabs" role="tablist" aria-label="论文内容">
        {tabs.map((name) => (
          <button
            type="button"
            class="reading-tab"
            role="tab"
            aria-selected={name === view}
            onClick={() => load(name)}
          >
            {name}
          </button>
        ))}
        <button
          class="reading-expand"
          type="button"
          title={expanded ? "还原高度" : "展开阅读"}
          aria-label={expanded ? "还原高度" : "展开阅读"}
          aria-pressed={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "还原" : "展开"}
        </button>
        {onClose && (
          <button
            type="button"
            class="reading-close"
            title="收起"
            aria-label="收起"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      {message && (
        <div class="reading-info" role="status">
          {message}
        </div>
      )}
      {view && (
        <section
          class={view === "结论" ? "reading-panel reading-panel--summary" : "reading-panel"}
          key={view + (page?.number ?? "")}
        >
          {view === "结论" && (
            <>
              <div class="reading-toolbar reading-conclusion-bar">
                <span
                  class={`reading-source-badge is-${conclusionSource ?? "legacy"}`}
                  title={sourceMeta.title}
                >
                  {sourceMeta.label}
                </span>
                <span class="reading-conclusion-actions">
                  {onRegenerateConclusion && (
                    <button
                      type="button"
                      class="reading-btn"
                      disabled={busyConclusion}
                      onClick={() => void regenerateConclusion()}
                    >
                      {busyConclusion ? "生成中…" : "重新生成"}
                    </button>
                  )}
                  {onClearConclusion && (
                    <button
                      type="button"
                      class="reading-btn"
                      disabled={busyConclusion}
                      onClick={() => void clearConclusion()}
                    >
                      清空
                    </button>
                  )}
                </span>
              </div>
              <div class="reading-scroll">
                <div class="reading-summary">
                  <Markdown text={conclusion} />
                </div>
              </div>
            </>
          )}
          {view === "正文" && page && (
            <>
              <div class="reading-toolbar">
                <div class="reading-pager">
                  <button
                    type="button"
                    class="reading-btn"
                    disabled={page.number === 1}
                    onClick={() => load(view, page.number - 1)}
                  >
                    上一页
                  </button>
                  <span class="reading-page-num">
                    {page.number} / {page.total}
                  </span>
                  <button
                    type="button"
                    class="reading-btn"
                    disabled={page.number === page.total}
                    onClick={() => load(view, page.number + 1)}
                  >
                    下一页
                  </button>
                </div>
                <button
                  type="button"
                  class="reading-btn accent"
                  disabled={!page.text}
                  onClick={() => quote(page.text, String(page.number))}
                >
                  引用本页
                </button>
              </div>
              <div class="reading-scroll">
                <div class="reading-text">{page.text || "此页没有可提取的文字"}</div>
              </div>
            </>
          )}
          {view === "批注" && (
            <>
              <div class="reading-toolbar">
                <input
                  class="reading-search"
                  type="search"
                  placeholder="搜原文、评论或标签"
                  aria-label="搜索批注"
                  value={query}
                  onInput={(e) => {
                    setQuery(e.currentTarget.value);
                    setSelected([]);
                  }}
                />
                <span class="reading-count">{visible.length} 条</span>
                {visible.length > 0 && (
                  <button
                    type="button"
                    class="reading-btn"
                    onClick={() => setSelected(selected.length ? [] : visible.map((a) => a.key))}
                  >
                    {selected.length ? "取消" : "全选"}
                  </button>
                )}
                {selected.length > 0 && (
                  <button type="button" class="reading-btn danger" onClick={remove}>
                    删除 {selected.length}
                  </button>
                )}
                <button type="button" class="reading-btn" onClick={() => load(view)}>
                  刷新
                </button>
              </div>
              <div class="reading-scroll">
                {!message && !visible.length && (
                  <div class="reading-info">{query ? "没有匹配的批注" : "当前附件暂无批注"}</div>
                )}
                <div class="reading-cards">
                  {visible.map((a) => (
                    <article class="reading-card" key={a.key} style={{ borderLeftColor: a.color }}>
                      <div class="reading-card-head">
                        <input
                          type="checkbox"
                          aria-label={"选择第 " + a.page + " 页批注"}
                          checked={selected.includes(a.key)}
                          onChange={() =>
                            setSelected((prev) =>
                              prev.includes(a.key)
                                ? prev.filter((k) => k !== a.key)
                                : [...prev, a.key],
                            )
                          }
                        />
                        <button
                          type="button"
                          class="reading-meta-btn"
                          onClick={() => api.openAnnotation(libraryID, a.key)}
                        >
                          第 {a.page} 页
                        </button>
                        {a.tags.length > 0 && (
                          <span class="reading-tags">{a.tags.join(" · ")}</span>
                        )}
                        <span class="reading-card-actions">
                          <button
                            type="button"
                            class="reading-meta-btn"
                            onClick={() => (editingKey === a.key ? cancelEdit() : startEdit(a))}
                          >
                            {editingKey === a.key ? "取消" : "编辑"}
                          </button>
                          {(a.text || a.comment) && (
                            <button
                              type="button"
                              class="reading-meta-btn"
                              onClick={() =>
                                quote(
                                  [a.text, a.comment].filter(Boolean).join("\n"),
                                  String(a.pageIndex == null ? a.page : a.pageIndex + 1),
                                )
                              }
                            >
                              引用
                            </button>
                          )}
                        </span>
                      </div>
                      {a.text && <div class="reading-quote">{a.text}</div>}
                      {editingKey === a.key ? (
                        <div class="reading-edit">
                          <textarea
                            ref={editInputRef}
                            class="reading-edit-input"
                            aria-label="编辑批注评论"
                            rows={3}
                            value={draftComment}
                            onInput={(e) => setDraftComment(e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                cancelEdit();
                              } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                e.preventDefault();
                                void saveEdit(a);
                              }
                            }}
                          />
                          <div class="reading-edit-actions">
                            <button
                              type="button"
                              class="reading-btn"
                              disabled={savingEdit}
                              onClick={cancelEdit}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              class="reading-btn accent"
                              disabled={savingEdit}
                              onClick={() => void saveEdit(a)}
                            >
                              {savingEdit ? "保存中…" : "保存"}
                            </button>
                          </div>
                        </div>
                      ) : (
                        a.comment && <div class="reading-comment">{a.comment}</div>
                      )}
                    </article>
                  ))}
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
