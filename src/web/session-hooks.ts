import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ConclusionSource } from "../shared/protocol";
import { clone, getApi, subscribe } from "./api";

const api = getApi();

// ---------------------------------------------------------------- hooks

export interface Snap {
  meta: any;
  conclusionSource: ConclusionSource | null;
  messages: any[];
  streaming: any | null;
  isStreaming: boolean;
  pendingTools: string[];
  activeTools: any[];
  runStartedAt: number | null;
  runToolCount: number;
  streamDeltas: number;
  modelId: string;
  thinkingLevel: string;
  version: number;
}

/** Subscribe to a session runtime; messages are cloned only when the committed version changes. */
export function useSession(sessionId: string | null): { snap: Snap | null; runtime: any } {
  const [snap, setSnap] = useState<Snap | null>(null);
  const [runtime, setRuntime] = useState<any>(null);
  useEffect(() => {
    setSnap(null);
    setRuntime(null);
    if (!sessionId) return;
    let cancelled = false;
    let off: (() => void) | null = null;
    let lastVersion = -1;
    let lastMessages: any[] = [];
    const apply = (s: any) => {
      if (cancelled) return;
      if (s.version !== lastVersion) {
        lastVersion = s.version;
        lastMessages = clone(s.messages);
      }
      setSnap({
        meta: clone(s.meta),
        conclusionSource: s.conclusionSource ?? null,
        messages: lastMessages,
        streaming: clone(s.streaming),
        isStreaming: s.isStreaming,
        pendingTools: [...s.pendingTools],
        activeTools: clone(s.activeTools || []),
        runStartedAt: s.runStartedAt,
        runToolCount: s.runToolCount,
        streamDeltas: s.streamDeltas,
        modelId: s.modelId,
        thinkingLevel: s.thinkingLevel,
        version: s.version,
      });
    };
    api.sessions
      .open(sessionId)
      .then((rt: any) => {
        if (cancelled) return;
        setRuntime(rt);
        apply(rt.snapshot());
        off = subscribe(rt.changes, apply);
      })
      .catch((e: any) => console.error(e));
    return () => {
      cancelled = true;
      off?.();
    };
  }, [sessionId]);
  return snap?.meta.id === sessionId ? { snap, runtime } : { snap: null, runtime: null };
}

export function useGlobalEvents(fn: (e: any) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => subscribe(api.events, (e: any) => ref.current(clone(e))), []);
}

export function useSettings() {
  const [settings, setSettings] = useState<any>(() => clone(api.getSettings()));
  const [models, setModels] = useState<any[]>(() => clone(api.listModels()));
  useGlobalEvents((e) => {
    if (e.type === "settings-changed") {
      setSettings(clone(api.getSettings()));
      setModels(clone(api.listModels()));
    }
  });
  return { settings, models };
}

/** Handle clicks on links inside rendered markdown. */
export function useLinkHandler(paperRef: () => any) {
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
