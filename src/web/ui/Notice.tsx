/**
 * 页内提示原语：Notice（内联消息条）、Toast（自动消失浮层）与 useNotice hook。
 */
import { useCallback, useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";

export type NoticeTone = "error" | "warn" | "info" | "success";

export interface NoticeState {
  text: string;
  tone: NoticeTone;
  action?: () => void;
  actionLabel?: string;
}

export function Notice({
  tone = "info",
  class: className,
  children,
}: {
  tone?: NoticeTone;
  class?: string;
  children?: ComponentChildren;
}) {
  const cls = ["gl-notice", `gl-notice-${tone}`, className].filter(Boolean).join(" ");
  return (
    <div class={cls} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Toast({ notice, onClose }: { notice: NoticeState | null; onClose: () => void }) {
  if (!notice) return null;
  const cls = ["gl-toast", `gl-toast-${notice.tone}`].join(" ");
  return (
    <button
      type="button"
      class={cls}
      role={notice.tone === "error" ? "alert" : "status"}
      onClick={() => {
        notice.action?.();
        onClose();
      }}
      title="点击关闭"
    >
      <span>{notice.text}</span>
      {notice.action && notice.actionLabel && (
        <span class="gl-toast-action">· {notice.actionLabel}</span>
      )}
    </button>
  );
}

export function useNotice(timeoutMs = 5000) {
  const [notice, setNotice] = useState<NoticeState | null>(null);

  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = setTimeout(() => setNotice(null), timeoutMs);
    return () => clearTimeout(timer);
  }, [notice, timeoutMs]);

  const show = useCallback(
    (text: string, opts?: { tone?: NoticeTone; action?: () => void; actionLabel?: string }) => {
      const next: NoticeState = { text, tone: opts?.tone ?? "info" };
      if (opts?.action !== undefined) next.action = opts.action;
      if (opts?.actionLabel !== undefined) next.actionLabel = opts.actionLabel;
      setNotice(next);
    },
    [],
  );
  const error = useCallback((text: string) => setNotice({ text, tone: "error" }), []);
  const success = useCallback(
    (text: string, opts?: { action?: () => void; actionLabel?: string }) => {
      const next: NoticeState = { text, tone: "success" };
      if (opts?.action !== undefined) next.action = opts.action;
      if (opts?.actionLabel !== undefined) next.actionLabel = opts.actionLabel;
      setNotice(next);
    },
    [],
  );
  const clear = useCallback(() => setNotice(null), []);

  return { notice, show, error, success, clear };
}
