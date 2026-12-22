import { QuickApp } from "./quick";
import { useGlobalEvents, useLinkHandler, useSession, useSettings, type Snap } from "./session-hooks";
import { composeQuestion } from "../shared/question";
import { Reading } from "./reading";
import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { clone, getApi, subscribe } from "./api";
import { ActivityBar, AutoScroll, Composer, MessageList, textOf } from "./components";

const api = getApi();
const params = new URLSearchParams(location.search);
const MODE = params.get("mode") === "quick" ? "quick" : "panel";

function fmtDate(t: number): string {
  const d = new Date(t);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toTimeString().slice(0, 5);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function ModelPicker({ snap, runtime, models }: { snap: Pick<Snap, "modelId" | "thinkingLevel">; runtime: any; models: any[] }) {
  const model = models.find((m) => m.id === snap.modelId);
  const thinkingLevels: string[] = model ? model.thinkingLevels : ["off", "high"];
  const labels: Record<string, string> = { off: "不思考", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最大" };
  const groups: [string, any[]][] = [];
  for (const m of models) {
    const g = groups.find(([name]) => name === (m.group || "模型"));
    if (g) g[1].push(m);
    else groups.push([m.group || "模型", [m]]);
  }
  return (
    <div class="picker">
      <select
        value={snap.modelId}
        onChange={(e) => {
          try {
            runtime.setModel((e.target as HTMLSelectElement).value);
          } catch (err: any) {
            (e.target as HTMLSelectElement).value = snap.modelId;
            window.alert(String(err?.message || err));
          }
        }}
        title="模型"
      >
        {groups.map(([group, list]) => (
          <optgroup label={group}>
            {list.map((m) => (
              <option value={m.id}>{m.name}</option>
            ))}
          </optgroup>
        ))}
        {!models.some((m) => m.id === snap.modelId) && <option value={snap.modelId}>{snap.modelId}</option>}
      </select>
      {thinkingLevels.length > 0 ? (
        <select value={snap.thinkingLevel} onChange={(e) => runtime.setThinking((e.target as HTMLSelectElement).value)} title="思考强度">
          {thinkingLevels.map((l: string) => (
            <option value={l}>思考：{labels[l] || l}</option>
          ))}
        </select>
      ) : (
        <span class="picker-fixed" title="该模型思考档位固定，无需传 effort 参数">
          思考：固定
        </span>
      )}
    </div>
  );
}

const SUGGESTIONS = [
  ["概括全文", "按研究问题、方法、主要结论和局限简要概括全文，附页码。"],
  ["解释当前页", "读取我正在看的这一页，结合上下文解释核心概念和公式。"],
  ["梳理批注", "读取全部批注，按主题归纳要点，区分原文和我的评论，附页码。"],
];

// ---------------------------------------------------------------- panel

function PanelApp() {
  const [ctx, setCtx] = useState<any>(() => clone(api.context.get()));
  const [sessions, setSessions] = useState<any[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ text: string; pageLabel: string } | null>(null);
  const [attachments, setAttachments] = useState<any[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [readingOpen, setReadingOpen] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const request = useRef(0);
  const [toast, setToast] = useState<{ text: string; key?: string; libraryID?: number } | null>(null);
  const { settings, models } = useSettings();
  const { snap, runtime } = useSession(activeId);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const onLink = useLinkHandler(() => ctxRef.current?.ref);

  useEffect(() => subscribe(api.context.changes, (c: any) => setCtx(clone(c))), []);

  const loadSessions = useCallback(async (c: any, pickActive: boolean) => {
    const seq = ++request.current;
    if (!c) {
      setSessions([]);
      setActiveId(null);
      return;
    }
    const list = clone(await api.sessions.list(c.ref));
    if (ctxRef.current !== c || request.current !== seq) return;
    setSessions(list);
    if (pickActive) {
      const id = await api.sessions.activeSessionId(c.ref, false);
      if (ctxRef.current === c && request.current === seq) {
        setActiveId(id);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setLoading(!!ctx);
    setSessions([]);
    setActiveId(null);
    setToast(null);
    setQuote(null);
    setReadingOpen(false);
    setAttachments([]);
    void loadSessions(ctx, true);
  }, [ctx]);

  useEffect(() => {
    setRenaming(false);
    if (menu.current) menu.current.open = false;
  }, [activeId, ctx]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  useGlobalEvents((e) => {
    const c = ctxRef.current;
    if (!c || e.libraryID !== c.ref.libraryID || e.itemKey !== c.ref.itemKey) return;
    if (e.type === "insert-quote") setQuote({ text: e.text, pageLabel: e.pageLabel });
    if (e.type === "open-session") setActiveId(e.sessionId);
    if (e.type === "sessions-changed") void loadSessions(c, loading || !activeId);
    if (e.type === "annotation-created") {
      setToast({ text: `已创建批注（第 ${e.page} 页）`, key: e.key, libraryID: e.libraryID });
    }
    if (e.type === "model-switched") {
      setToast({ text: `当前模型不能看图，已切换到 ${e.model}` });
    }
    if (e.type === "note-created") {
      setToast({ text: "已创建 Zotero 笔记" });
    }
  });

  const selectSession = async (id: string) => {
    setActiveId(id);
    if (ctx) await api.sessions.setActive(ctx.ref, id);
  };
  const newSession = async () => {
    if (!ctx || loading) return;
    const meta = await api.sessions.create(ctx.ref);
    if (ctxRef.current === ctx) setActiveId(meta.id);
  };
  const deleteSession = async () => {
    if (!activeId || !ctx) return;
    if (!window.confirm("删除当前会话？此操作不可撤销。")) return;
    try {
      await api.sessions.remove(activeId);
      if (ctxRef.current === ctx) await loadSessions(ctx, true);
    } catch (error) {
      window.alert("删除会话失败，" + String(error));
    }
  };
  const capture = async () => {
    if (ctx?.source !== "reader") {
      setToast({ text: "请先在阅读器中打开这篇论文的 PDF" });
      return;
    }
    try {
      const img = clone(await api.captureRegion());
      if (img && ctxRef.current === ctx) setAttachments((a) => [...a, img]);
    } catch (e: any) {
      setToast({ text: String(e?.message || e || "截图失败") });
    }
  };
  // 浏览文献只读历史，首次发送或主动选择模型时才建立会话。
  const ensureRuntime = async () => {
    if (runtime) return runtime;
    const id = activeId || await api.sessions.activeSessionId(ctx.ref);
    if (!id) return null;
    const rt = await api.sessions.open(id);
    if (ctxRef.current !== ctx) return null;
    setActiveId(id);
    return rt;
  };
  const draftModel = {
    setModel: (id: string) => ensureRuntime().then(rt => rt?.setModel(id)).catch(e => window.alert(String(e))),
    setThinking: (level: string) => ensureRuntime().then(rt => rt?.setThinking(level)).catch(e => window.alert(String(e))),
  };
  const send = async (text: string) => {
    try {
      const rt = await ensureRuntime();
      if (!rt || ctxRef.current !== ctx) return false;
      const content = composeQuestion(text, quote, attachments);
      const images = attachments.map(({ data, mimeType }) => ({ type: "image", data, mimeType }));
      await rt.send(content, images, ctx.attachmentID);
      if (ctxRef.current === ctx) {
        setAttachments([]);
        setQuote(null);
      }
      return true;
    } catch (e) {
      if (ctxRef.current === ctx) window.alert(String(e));
      return false;
    }
  };

  if (!api) return <div class="empty">插件核心未加载</div>;
  if (!ctx) {
    return (
      <div class="app">
        <div class="empty">
          <img class="empty-logo" src="icons/icon.svg" alt="Gloss" />
          <p>在阅读器中打开一篇论文，或在文库中选中一篇文献，即可开始文章级对话。</p>
          <button class="link-btn" onClick={() => api.openSettings()}>
            设置
          </button>
        </div>
      </div>
    );
  }

  const empty = (
    <div class="empty small">
      <div class="paper-title">{ctx.title}</div>
      <div class="suggestions">
        {SUGGESTIONS.map(([label, prompt]) => (
          <button class="suggestion" onClick={() => send(prompt)}>{label}</button>
        ))}
      </div>
    </div>
  );
  const active = sessions.find((s) => s.id === activeId) || snap?.meta;
  const conclusion = snap?.meta?.conclusion || active?.conclusion || "";

  return (
    <div class="app" onClick={onLink as any}>
      <div class="topbar">
        {renaming && active ? (
          <input
            class="rename"
            autoFocus
            defaultValue={active.title}
            onKeyDown={async (e) => {
              const v = (e.target as HTMLInputElement).value.trim();
              if (e.key === "Enter" && v) {
                await api.sessions.rename(active.id, v);
                setRenaming(false);
              } else if (e.key === "Escape") setRenaming(false);
            }}
            onBlur={() => setRenaming(false)}
          />
        ) : (
          <select disabled={!activeId} aria-label="当前会话" class="session-select" value={activeId || ""} onChange={(e) => selectSession((e.target as HTMLSelectElement).value)}>
            {!activeId && <option value="">新会话</option>}
            {sessions.map((s) => (
              <option value={s.id}>
                {s.title || "新会话"} · {fmtDate(s.updated)}
              </option>
            ))}
          </select>
        )}
        <button class="icon-btn" title="新建会话" disabled={loading || (!!activeId && !snap?.messages.length && !snap?.isStreaming)} onClick={newSession}>
          ＋
        </button>
        <details ref={menu} class="session-actions"
          onFocusOut={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.open = false; }}
          onKeyDown={e => {
            if (e.key === "Escape") {
              e.currentTarget.open = false;
              e.currentTarget.querySelector("summary")?.focus();
            }
          }}>
          <summary class="icon-btn" aria-label="会话操作" title="会话操作">⋯</summary>
          <div onClick={() => { if (menu.current) menu.current.open = false; }}>
            {active && <button onClick={() => setRenaming(true)}>重命名会话</button>}
            <button onClick={() => setReadingOpen((v) => !v)}>{readingOpen ? "收起正文与批注" : "正文与批注"}</button>
            <button onClick={() => api.openSettings()}>设置</button>
            {activeId && <button onClick={deleteSession}>删除会话</button>}
          </div>
        </details>
      </div>
      {readingOpen && (
        <Reading
          key={[ctx.ref.libraryID, ctx.ref.itemKey, ctx.attachmentID].join("/")}
          libraryID={ctx.ref.libraryID}
          quote={(text, pageLabel) => setQuote({ text, pageLabel })}
          conclusion={conclusion}
          onClose={() => setReadingOpen(false)}
        />
      )}
      {!settings.apiKey && (models.find((m) => m.id === (snap?.modelId || settings.model))?.source || "deepseek") === "deepseek" && (
        <div class="banner">
          使用 AI 前请配置模型。
          <button class="link-btn" onClick={() => api.openSettings()}>
            打开设置
          </button>
        </div>
      )}
      <AutoScroll dep={snap ? `${snap.version}:${textOf(snap.streaming).length}:${JSON.stringify(snap.streaming?.content?.length)}` : 0}>
        {snap ? (
          <MessageList
            messages={snap.messages}
            streaming={snap.streaming}
            pendingTools={snap.pendingTools}
            activeTools={snap.activeTools}
            isStreaming={snap.isStreaming}
            onRetry={() => runtime?.retry()}
            empty={empty}
          />
        ) : !loading && !activeId ? empty : (
          <div class="empty small">
            <span class="spinner" />
          </div>
        )}
      </AutoScroll>
      {toast && (
        <div class="toast" onClick={() => toast.key && toast.libraryID != null && api.openAnnotation(toast.libraryID, toast.key)}>
          {toast.text}
          {toast.key && <span class="muted"> · 点击查看</span>}
        </div>
      )}
      <ActivityBar snap={snap} />
      <Composer
        key={[ctx.ref.libraryID, ctx.ref.itemKey, ctx.attachmentID].join("/")}
        busy={!!snap?.isStreaming}
        onSend={send}
        onStop={() => runtime?.abort()}
        quote={quote}
        onClearQuote={() => setQuote(null)}
        autoFocus={!!quote || attachments.length > 0}
        attachments={attachments.map((a) => ({ dataUrl: a.dataUrl, label: `第 ${a.pageLabel} 页截图` }))}
        onRemoveAttachment={(i) => setAttachments((a) => a.filter((_, j) => j !== i))}
        onCapture={ctx?.source === "reader" ? capture : undefined}
        footer={!loading && <ModelPicker snap={snap || { modelId: settings.model, thinkingLevel: settings.thinkingLevel }}
          runtime={runtime || draftModel} models={models} />}
      />
    </div>
  );
}

render(MODE === "quick" ? <QuickApp /> : <PanelApp />, document.getElementById("app")!);
