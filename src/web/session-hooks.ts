import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { PaperRef } from "../core/pdf/paper";
import type { Settings } from "../core/platform/config";
import type { GlobalEvent } from "../core/platform/events";
import type { ModelInfo } from "../core/runtime/llm";
import type { ActiveTool, SessionRuntime, SessionSnapshot } from "../core/sessions/sessions";
import type { SessionMeta } from "../core/sessions/store";
import { clone, getApi, subscribe } from "./api";
import type { TranscriptMessage } from "./components/tool-meta";

const api = getApi();

// ---------------------------------------------------------------- hooks

export interface Snap {
  queued: SessionSnapshot["queued"];
  meta: SessionMeta;
  messages: TranscriptMessage[];
  streaming: TranscriptMessage | null;
  isStreaming: boolean;
  pendingTools: string[];
  activeTools: ActiveTool[];
  runStartedAt: number | null;
  runToolCount: number;
  streamDeltas: number;
  modelId: string;
  canDistillMemory: boolean;
  thinkingLevel: string;
  version: number;
}

/** Subscribe to a session runtime; messages are cloned only when the committed version changes. */
export function useSession(sessionId: string | null): {
  snap: Snap | null;
  runtime: SessionRuntime | null;
  restoreRef: { current: ((value: string) => void) | null };
  undo: (message: TranscriptMessage) => Promise<void>;
} {
  const [snap, setSnap] = useState<Snap | null>(null);
  const [runtime, setRuntime] = useState<SessionRuntime | null>(null);
  useEffect(() => {
    setSnap(null);
    setRuntime(null);
    if (!sessionId) return;
    let cancelled = false;
    let off: (() => void) | null = null;
    let lastVersion = -1;
    let lastMessages: TranscriptMessage[] = [];
    const apply = (s: SessionSnapshot) => {
      if (cancelled) return;
      if (s.version !== lastVersion) {
        lastVersion = s.version;
        lastMessages = clone(s.messages);
      }
      setSnap({
        queued: clone(s.queued),
        meta: clone(s.meta),
        messages: lastMessages,
        streaming: clone(s.streaming),
        isStreaming: s.isStreaming,
        pendingTools: [...s.pendingTools],
        activeTools: clone(s.activeTools || []),
        runStartedAt: s.runStartedAt,
        runToolCount: s.runToolCount,
        streamDeltas: s.streamDeltas,
        modelId: s.modelId,
        canDistillMemory: s.canDistillMemory,
        thinkingLevel: s.thinkingLevel,
        version: s.version,
      });
    };
    api.sessions
      .open(sessionId)
      .then((rt) => {
        if (cancelled) return;
        setRuntime(rt);
        apply(rt.snapshot());
        off = subscribe(rt.changes, apply);
      })
      .catch((e: unknown) => console.error(e));
    return () => {
      cancelled = true;
      off?.();
    };
  }, [sessionId]);
  const restoreRef = useRef<((value: string) => void) | null>(null);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  async function undo(message: TranscriptMessage) {
    if (!runtime || !snap || !restoreRef.current) throw new Error("当前会话不可用");
    const text = await runtime.undo(snap.messages.indexOf(message), snap.version);
    if (currentSession.current === sessionId) restoreRef.current?.(text);
  }
  const current = snap?.meta.id === sessionId;
  return { snap: current ? snap : null, runtime: current ? runtime : null, restoreRef, undo };
}

export function useGlobalEvents(fn: (e: GlobalEvent) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => subscribe(api.events, (e) => ref.current(clone(e))), []);
}

export interface AnnotationEventFeedback {
  refreshAnnotations: true;
  toast: string;
  viewKey?: string;
}

/** 将当前论文的批注增删改事件映射为刷新信号与提示文案；非匹配事件返回 null。 */
export function resolveAnnotationEvent(
  e: {
    type?: string;
    libraryID?: number;
    itemKey?: string;
    key?: string;
    page?: string;
    batch?: boolean;
  },
  paper: { libraryID: number; itemKey: string } | null | undefined,
): AnnotationEventFeedback | null {
  if (!paper || e.libraryID !== paper.libraryID || e.itemKey !== paper.itemKey) return null;
  if (e.type === "annotation-created") {
    return {
      refreshAnnotations: true,
      toast: `已创建批注（第 ${e.page} 页）`,
      ...(e.key ? { viewKey: e.key } : {}),
    };
  }
  if (e.type === "annotation-updated") {
    return {
      refreshAnnotations: true,
      toast: e.batch ? "批注操作结束，请查看逐项结果" : "已更新批注评论",
      ...(e.key ? { viewKey: e.key } : {}),
    };
  }
  if (e.type === "annotation-deleted") {
    return {
      refreshAnnotations: true,
      toast: e.page ? `已删除第 ${e.page} 页批注（移入回收站）` : "已删除批注（移入回收站）",
    };
  }
  return null;
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(() => clone(api.getSettings()));
  const [models, setModels] = useState<ModelInfo[]>(() => clone(api.listModels()));
  useGlobalEvents((e) => {
    if (e.type === "settings-changed") {
      setSettings(clone(api.getSettings()));
      setModels(clone(api.listModels()));
    }
  });
  return { settings, models };
}

/** Handle clicks on links inside rendered markdown. */
export function useLinkHandler(paperRef: () => PaperRef | null | undefined) {
  const fnRef = useRef(paperRef);
  fnRef.current = paperRef;
  return useCallback((e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest?.("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") || "";
    const ref = fnRef.current();
    let m = href.match(/^page:\s*(\d+)/i);
    if (m && ref) return void api.openPage(ref, Number(m[1]));
    m = href.match(/^annotation:([A-Z0-9]{8})/i);
    if (m?.[1] && ref) return void api.openAnnotation(ref.libraryID, m[1]);
    api.launchURL(href);
  }, []);
}

/** 将 Markdown 链接点击委托绑定到容器元素；dep 变化时在节点重挂载后重新绑定。 */
export function useBindLinkHandler(
  containerRef: { current: HTMLElement | null },
  paperRef: () => { libraryID: number; itemKey: string } | null | undefined,
  dep?: unknown,
) {
  const onLink = useLinkHandler(paperRef);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener("click", onLink);
    return () => el.removeEventListener("click", onLink);
  }, [onLink, dep]);
}
