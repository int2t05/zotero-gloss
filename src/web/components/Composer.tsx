/**
 * 聊天输入栏组件（支持引用片、图片附件、框图截图入口与发送/排队/停止）。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Icon, IconButton } from "../ui";

export function Composer({
  restoreRef,
  onSend,
  onStop,
  busy,
  placeholder,
  quote,
  onClearQuote,
  autoFocus,
  footer,
  initial,
  attachments,
  onRemoveAttachment,
  onCapture,
}: {
  restoreRef?: { current: ((value: string) => void) | null };
  onSend: (text: string) => Promise<boolean>;
  onStop?: () => void;
  busy: boolean;
  placeholder?: string;
  quote?: { text: string; pageLabel: string } | null;
  onClearQuote?: () => void;
  autoFocus?: boolean;
  footer?: ComponentChildren;
  initial?: string;
  attachments?: { dataUrl: string; label: string }[];
  onRemoveAttachment?: (i: number) => void;
  onCapture?: (() => void) | undefined;
}) {
  const hasAttach = !!attachments?.length;
  const [text, setText] = useState(initial || "");
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ta.current?.focus();
  }, [autoFocus, quote]);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    if (!text) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.max(34, Math.min(el.scrollHeight + 2, 180))}px`;
  }, [text]);
  useLayoutEffect(() => {
    if (!restoreRef) return;
    restoreRef.current = (value) => {
      setText((current) => (current && value ? current + "\n\n" + value : current || value));
      ta.current?.focus();
    };
    return () => {
      restoreRef.current = null;
    };
  }, [restoreRef]);
  const sending = useRef(false);
  const send = async () => {
    if (sending.current || (!text.trim() && !quote && !hasAttach)) return;
    sending.current = true;
    try {
      if ((await onSend(text)) !== false) setText((current) => (current === text ? "" : current));
    } finally {
      sending.current = false;
    }
  };
  return (
    <div class="composer">
      {quote && (
        <div class="quote-chip">
          <span class="quote-text">
            “{quote.text.length > 140 ? quote.text.slice(0, 140) + "…" : quote.text}”
          </span>
          {quote.pageLabel && <span class="quote-page">p.{quote.pageLabel}</span>}
          <button
            type="button"
            class="x"
            onClick={onClearQuote}
            title="移除引用"
            aria-label="移除引用"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {hasAttach && (
        <div class="attach-row">
          {attachments?.map((a, i) => (
            <div class="attach" key={i} title={a.label}>
              <img src={a.dataUrl} alt={a.label} />
              <button
                type="button"
                class="x"
                onClick={() => onRemoveAttachment?.(i)}
                title="移除图片"
                aria-label="移除图片"
              >
                <Icon name="x" size={10} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div class="input-row">
        {onCapture && (
          <IconButton
            size="lg"
            variant="secondary"
            onClick={onCapture}
            title="框图：框选当前阅读画面作为图片附件（仅支持 PDF 原版视图，⌘/Ctrl+Shift+K 直接框图提问）"
            aria-label="框选截图"
          >
            <Icon name="capture" size={15} />
          </IconButton>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder || "输入问题… (Enter 发送)"}
          title="Enter 发送 · Shift+Enter 换行"
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        {busy && onStop ? (
          <>
            {(text.trim() || quote || hasAttach) && (
              <IconButton
                size="lg"
                variant="primary"
                onClick={send}
                title="排队发送（当前回答结束后处理）"
                aria-label="排队发送"
              >
                <Icon name="arrowUp" size={15} />
              </IconButton>
            )}
            <IconButton size="lg" variant="danger" onClick={onStop} title="停止" aria-label="停止">
              <Icon name="square" size={14} />
            </IconButton>
          </>
        ) : (
          <IconButton
            size="lg"
            variant="primary"
            onClick={send}
            disabled={!text.trim() && !quote && !hasAttach}
            title="发送"
            aria-label="发送"
          >
            <Icon name="arrowUp" size={15} />
          </IconButton>
        )}
      </div>
      {footer}
    </div>
  );
}
