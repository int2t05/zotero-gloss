import { resolveNextActive } from "./chat-sessions-sync";
import { isCliId } from "../shared/api-models";
import type { RenderedRegion } from "../core/pdf/vision";
import type { PaperContext } from "../core/platform/context";
import type { ModelInfo } from "../core/runtime/llm";
import type { SessionMeta } from "../core/sessions/store";
import { QuickApp } from "./quick";
import {
  resolveAnnotationEvent,
  useBindLinkHandler,
  useGlobalEvents,
  useSession,
  useSettings,
  type Snap,
} from "./session-hooks";
import { composeQuestion } from "../shared/question";
import { errorMessage } from "../shared/error-message";
import { Reading } from "./reading";
import { render } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { clone, getApi, subscribe } from "./api";
import { ActivityBar, AutoScroll, Composer, MessageList, textOf } from "./components";
import {
  Button,
  Chip,
  Dropdown,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Notice,
  Toast,
  useNotice,
  type DropdownOption,
} from "./ui";

const api = getApi();
const params = new URLSearchParams(location.search);
const MODE = params.get("mode") === "quick" ? "quick" : "panel";

interface ModelController {
  setModel: (id: string) => unknown;
  setThinking: (level: string) => unknown;
}

function fmtDate(t: number): string {
  const d = new Date(t);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toTimeString().slice(0, 5);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function ModelPicker({
  snap,
  runtime,
  models,
  onError,
}: {
  snap: Pick<Snap, "modelId" | "thinkingLevel">;
  runtime: ModelController;
  models: ModelInfo[];
  onError: (msg: string) => void;
}) {
  const model = models.find((m) => m.id === snap.modelId);
  const thinkingLevels: string[] = model ? model.thinkingLevels : ["off", "high"];
  const modelOptions: DropdownOption[] = models.map((m) => ({
    value: m.id,
    label: m.name,
    group: m.group || "模型",
  }));
  if (!model && isCliId(snap.modelId)) {
    modelOptions.push({ value: snap.modelId, label: snap.modelId, group: "其他" });
  }
  const thinkingOptions = thinkingLevels.map((l: string) => ({
    value: l,
    label: `思考：${l}`,
  }));
  return (
    <div class="picker">
      <Dropdown
        compact
        className="picker-model"
        ariaLabel="选择模型"
        title="模型"
        value={model || isCliId(snap.modelId) ? snap.modelId : ""}
        options={modelOptions}
        onChange={(v) => {
          try {
            runtime.setModel(v);
          } catch (err: unknown) {
            onError(errorMessage(err));
          }
        }}
      />
      {thinkingLevels.length > 0 ? (
        <Dropdown
          compact
          className="picker-thinking"
          ariaLabel="选择思考强度"
          title="思考强度"
          value={snap.thinkingLevel}
          options={thinkingOptions}
          onChange={(v) => runtime.setThinking(v)}
        />
      ) : (
        <span class="picker-fixed" title="该模型思考档位固定，无需传 effort 参数">
          思考：固定
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- panel

function PanelApp() {
  if (!api) return <div class="empty">插件核心未加载</div>;
  return <PanelAppInner />;
}

function PanelAppInner() {
  const [ctx, setCtx] = useState<PaperContext | null>(() => clone(api.context.get()));
  const suggestions = useMemo(() => (ctx ? clone(api.context.suggestions(ctx)) : []), [ctx]);
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ text: string; pageLabel: string } | null>(null);
  const [attachments, setAttachments] = useState<RenderedRegion[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loading, setLoading] = useState(true);
  const [readingOpen, setReadingOpen] = useState(false);
  const [annotationsVersion, setAnnotationsVersion] = useState(0);
  const appRef = useRef<HTMLDivElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const toast = useNotice(5000);
  const { settings, models } = useSettings();
  const { snap, runtime, restoreRef, undo } = useSession(activeId);
  const activeIdRef = useRef(activeId);
  const loadingRef = useRef(loading);
  activeIdRef.current = activeId;
  loadingRef.current = loading;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  useBindLinkHandler(appRef, () => ctxRef.current?.ref, ctx);

  useEffect(() => subscribe(api.context.changes, (c) => setCtx(clone(c))), []);

  const loadSessions = useCallback(async (c: PaperContext | null, pickActive: boolean) => {
    const seq = ++request.current;
    if (!c) {
      activeIdRef.current = null;
      setSessions([]);
      setActiveId(null);
      return;
    }
    const list = clone(await api.sessions.list(c.ref));
    if (ctxRef.current !== c || request.current !== seq) return;
    setSessions(list);
    const current = activeIdRef.current;
    const id = await resolveNextActive(list, current, pickActive, () =>
      api.sessions.activeSessionId(c.ref, false),
    );
    if (ctxRef.current !== c || request.current !== seq) return;
    if (activeIdRef.current === current) {
      activeIdRef.current = id;
      setActiveId(id);
    }
    loadingRef.current = false;
    setLoading(false);
  }, []);

  useEffect(() => {
    activeIdRef.current = null;
    loadingRef.current = !!ctx;
    setLoading(!!ctx);
    setSessions([]);
    setActiveId(null);
    toast.clear();
    setQuote(null);
    setReadingOpen(false);
    setAttachments([]);
    void loadSessions(ctx, true);
  }, [ctx]);

  useEffect(() => {
    setRenaming(false);
    setConfirmDelete(false);
  }, [activeId, ctx]);

  useEffect(() => {
    if (renaming) renameRef.current?.focus();
  }, [renaming]);

  useGlobalEvents((e) => {
    const c = ctxRef.current;
    const libraryID = e["libraryID"];
    const itemKey = e["itemKey"];
    if (
      !c ||
      typeof libraryID !== "number" ||
      typeof itemKey !== "string" ||
      libraryID !== c.ref.libraryID ||
      itemKey !== c.ref.itemKey
    )
      return;
    if (e.type === "insert-quote" && typeof e["text"] === "string")
      setQuote({
        text: e["text"],
        pageLabel: typeof e["pageLabel"] === "string" ? e["pageLabel"] : "",
      });
    if (e.type === "open-session" && typeof e["sessionId"] === "string") {
      activeIdRef.current = e["sessionId"];
      setActiveId(e["sessionId"]);
    }
    if (e.type === "sessions-changed")
      void loadSessions(c, loadingRef.current || !activeIdRef.current);
    const annFeedback = resolveAnnotationEvent(
      {
        type: e.type,
        libraryID,
        itemKey,
        ...(typeof e["key"] === "string" ? { key: e["key"] } : {}),
        ...(typeof e["page"] === "string" ? { page: e["page"] } : {}),
      },
      c.ref,
    );
    if (annFeedback) {
      setAnnotationsVersion((v) => v + 1);
      const { viewKey } = annFeedback;
      toast.success(
        annFeedback.toast,
        viewKey
          ? {
              action: () => api.openAnnotation(libraryID, viewKey),
              actionLabel: "点击查看",
            }
          : undefined,
      );
    }
    if (e.type === "model-switched") {
      toast.show(`当前模型不能看图，已切换到 ${String(e["model"] ?? "")}`);
    }
    if (e.type === "note-created") {
      toast.success("已创建 Zotero 笔记");
    }
  });

  const selectSession = async (id: string) => {
    activeIdRef.current = id;
    setActiveId(id);
    if (ctx) await api.sessions.setActive(ctx.ref, id);
  };
  const newSession = async () => {
    if (!ctx || loading) return;
    const meta = await api.sessions.create(ctx.ref);
    if (ctxRef.current === ctx) {
      activeIdRef.current = meta.id;
      setActiveId(meta.id);
    }
  };
  const deleteSession = async () => {
    if (!activeId || !ctx) return;
    setConfirmDelete(false);
    try {
      await api.sessions.remove(activeId);
      if (ctxRef.current === ctx) await loadSessions(ctx, true);
    } catch (error) {
      toast.error("删除会话失败，" + String(error));
    }
  };
  const capture = async () => {
    if (ctx?.source !== "reader") {
      toast.show("请先在阅读器中打开这篇论文的 PDF", { tone: "warn" });
      return;
    }
    try {
      const img = clone(await api.captureRegion());
      if (img && ctxRef.current === ctx) setAttachments((a) => [...a, img]);
    } catch (e: unknown) {
      toast.error(errorMessage(e) || "截图失败");
    }
  };
  // 浏览文献只读历史，首次发送或主动选择模型时才建立会话。
  const ensureRuntime = async () => {
    if (runtime) return runtime;
    if (!ctx) return null;
    const id = activeId || (await api.sessions.activeSessionId(ctx.ref));
    if (!id) return null;
    const rt = await api.sessions.open(id);
    if (ctxRef.current !== ctx) return null;
    setActiveId(id);
    return rt;
  };
  const draftModel: ModelController = {
    setModel: (id: string) =>
      ensureRuntime()
        .then((rt) => rt?.setModel(id))
        .catch((e: unknown) => toast.error(String(e))),
    setThinking: (level: string) =>
      ensureRuntime()
        .then((rt) => rt?.setThinking(level))
        .catch((e: unknown) => toast.error(String(e))),
  };
  const send = async (text: string) => {
    try {
      const rt = await ensureRuntime();
      if (!rt || !ctx || ctxRef.current !== ctx) return false;
      const content = composeQuestion(text, quote, attachments);
      const images = attachments.map(({ data, mimeType }) => ({
        type: "image" as const,
        data,
        mimeType,
      }));
      await rt.send(content, images, ctx.attachmentID);
      if (ctxRef.current === ctx) {
        setAttachments([]);
        setQuote(null);
      }
      return true;
    } catch (e) {
      if (ctxRef.current === ctx) toast.error(String(e));
      return false;
    }
  };

  const modelId = snap?.modelId ?? settings.model;
  const predict = useCallback(
    (prefix: string) => {
      if (!ctx) return null;
      return api.sessions.predict(ctx.ref, activeId, modelId, prefix);
    },
    [ctx, activeId, modelId],
  );
  // 独立重置键用于在配置或会话消息提交时取消挂起预测，而不重建 predict 回调。
  const predictResetKey = useMemo(
    () => ({ settings, version: snap?.version }),
    [settings, snap?.version],
  );
  if (!ctx) {
    return (
      <div class="app">
        <div class="empty">
          <img class="empty-logo" src="icons/icon.svg" alt="Gloss" />
          <p>在阅读器中打开一篇论文，或在文库中选中一篇文献，即可开始文章级对话。</p>
          <button type="button" class="link-btn" onClick={() => api.openSettings()}>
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
        {suggestions.map(([label, prompt]) => (
          <Chip onClick={() => send(prompt)}>{label}</Chip>
        ))}
      </div>
    </div>
  );
  const active = sessions.find((s) => s.id === activeId) || snap?.meta;

  return (
    <div class="app" ref={appRef}>
      <div class="topbar">
        {renaming && active ? (
          <input
            class="rename"
            ref={renameRef}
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
          <Dropdown
            compact
            disabled={!activeId}
            ariaLabel="当前会话"
            placeholder="新会话"
            value={activeId || ""}
            options={sessions.map((s) => ({
              value: s.id,
              label: s.title || "新会话",
              note: fmtDate(s.updated),
            }))}
            onChange={(id) => void selectSession(id)}
          />
        )}
        <IconButton
          size="sm"
          title="新建会话"
          aria-label="新建会话"
          disabled={loading || (!!activeId && !snap?.messages.length && !snap?.isStreaming)}
          onClick={newSession}
        >
          <Icon name="plus" size={15} />
        </IconButton>
        <Menu ariaLabel="会话操作" title="会话操作" trigger={<Icon name="more" size={15} />}>
          {active && <MenuItem onClick={() => setRenaming(true)}>重命名会话</MenuItem>}
          <MenuItem
            disabled={!runtime || !snap?.canDistillMemory}
            onClick={() => runtime?.distillMemory()}
          >
            {snap?.canDistillMemory === false ? (
              <span>
                仅支持手动读写记忆
                <br />
                无法自动注入或沉淀
              </span>
            ) : (
              "沉淀记忆"
            )}
          </MenuItem>
          <MenuItem onClick={() => setReadingOpen((v) => !v)}>
            {readingOpen ? "收起正文与批注" : "正文与批注"}
          </MenuItem>
          <MenuItem onClick={() => api.openSessions()}>管理全部会话</MenuItem>
          <MenuItem onClick={() => api.openSettings()}>设置</MenuItem>
          {activeId && (
            <MenuItem danger onClick={() => setConfirmDelete(true)}>
              删除会话
            </MenuItem>
          )}
        </Menu>
      </div>
      {confirmDelete && activeId && (
        <Notice tone="warn" class="banner">
          <span class="gl-notice-body">删除当前会话？此操作不可撤销。</span>
          <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
            取消
          </Button>
          <Button variant="danger" size="sm" onClick={() => void deleteSession()}>
            删除
          </Button>
        </Notice>
      )}
      {readingOpen && (
        <Reading
          key={[ctx.ref.libraryID, ctx.ref.itemKey, ctx.attachmentID].join("/")}
          libraryID={ctx.ref.libraryID}
          annotationsVersion={annotationsVersion}
          quote={(text, pageLabel) => setQuote({ text, pageLabel })}
          onClose={() => setReadingOpen(false)}
        />
      )}
      {!settings.apiKey &&
        (models.find((m) => m.id === (snap?.modelId || settings.model))?.source || "deepseek") ===
          "deepseek" && (
          <Notice tone="warn" class="banner">
            <span>使用 AI 前请配置模型。</span>
            <Button variant="ghost" size="sm" onClick={() => api.openSettings()}>
              打开设置
            </Button>
          </Notice>
        )}
      <AutoScroll
        dep={
          snap
            ? `${snap.version}:${textOf(snap.streaming).length}:${JSON.stringify(snap.streaming?.content?.length)}`
            : 0
        }
      >
        {snap ? (
          <MessageList
            key={snap.meta.id}
            onUndo={undo}
            messages={snap.messages}
            streaming={snap.streaming}
            pendingTools={snap.pendingTools}
            activeTools={snap.activeTools}
            isStreaming={snap.isStreaming}
            onRetry={() => runtime?.retry()}
            empty={empty}
          />
        ) : !loading && !activeId ? (
          empty
        ) : (
          <div class="empty small">
            <span class="spinner" />
          </div>
        )}
      </AutoScroll>
      <Toast notice={toast.notice} onClose={toast.clear} />
      <ActivityBar snap={snap} />
      {!!snap?.queued.length && (
        <div class="message-queue">
          待发 {snap.queued.length} · 切换会话或关闭面板后继续发送
          {snap.queued.map((item) => (
            <div class="queued-message" key={item.id}>
              <span>
                {item.text}
                {item.imageCount > 0 && `（含 ${item.imageCount} 张图片）`}
                {item.error && <strong>{item.error}</strong>}
              </span>
              <Button variant="ghost" size="sm" onClick={() => runtime?.sendNow(item.id)}>
                立即发送
              </Button>
              <IconButton
                title="删除待发消息"
                aria-label="删除待发消息"
                onClick={() => runtime?.removeQueued(item.id)}
              >
                <Icon name="x" size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      <Composer
        restoreRef={restoreRef}
        key={[ctx.ref.libraryID, ctx.ref.itemKey, ctx.attachmentID].join("/")}
        predict={
          !loading && settings.inputPrediction && (!activeId || snap?.meta.id === activeId)
            ? predict
            : undefined
        }
        predictResetKey={predictResetKey}
        busy={!!snap?.isStreaming}
        onSend={send}
        onStop={() => runtime?.abort()}
        quote={quote}
        onClearQuote={() => setQuote(null)}
        autoFocus={!!quote || attachments.length > 0}
        attachments={attachments.map((a) => ({
          dataUrl: a.dataUrl,
          label: `第 ${a.pageLabel} 页截图`,
        }))}
        onRemoveAttachment={(i) => setAttachments((a) => a.filter((_, j) => j !== i))}
        onCapture={ctx?.source === "reader" ? capture : undefined}
        footer={
          !loading && (
            <ModelPicker
              snap={snap || { modelId: settings.model, thinkingLevel: settings.thinkingLevel }}
              runtime={runtime || draftModel}
              models={models}
              onError={toast.error}
            />
          )
        }
      />
    </div>
  );
}

const root = document.getElementById("app");
if (root) {
  render(MODE === "quick" ? <QuickApp /> : <PanelApp />, root);
}
