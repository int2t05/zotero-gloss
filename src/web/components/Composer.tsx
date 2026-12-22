/**
 * 聊天输入栏组件（支持引用片、图片附件、框图截图入口与发送/排队/停止）。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";

export function Composer({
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
  onSend: (text: string) => void | Promise<boolean>;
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
  onCapture?: () => void;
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
          <span class="quote-text">“{quote.text.length > 140 ? quote.text.slice(0, 140) + "…" : quote.text}”</span>
          {quote.pageLabel && <span class="quote-page">p.{quote.pageLabel}</span>}
          <button class="x" onClick={onClearQuote} title="移除引用">
            ✕
          </button>
        </div>
      )}
      {hasAttach && (
        <div class="attach-row">
          {attachments!.map((a, i) => (
            <div class="attach" key={i} title={a.label}>
              <img src={a.dataUrl} />
              <button class="x" onClick={() => onRemoveAttachment?.(i)} title="移除图片">
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <div class="input-row">
        {onCapture && (
          <button
            class="capture"
            onClick={onCapture}
            title="框图：框选当前阅读画面作为图片附件（支持 PDF 与阅读模式，⌘/Ctrl+Shift+K 直接框图提问）"
            aria-label="框选截图"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2.5 5.5v-1A1.5 1.5 0 0 1 4 3h1.5l1-1.2h3l1 1.2H12a1.5 1.5 0 0 1 1.5 1.5v1" />
              <path d="M2.5 10.5v1A1.5 1.5 0 0 0 4 13h8a1.5 1.5 0 0 0 1.5-1.5v-1" />
              <circle cx="8" cy="8" r="2.2" />
            </svg>
          </button>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder || "输入问题… (Enter 发送)"}
          title="Enter 发送 · Shift+Enter 换行"
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !(e as any).isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        {busy && onStop ? (
          <>
            {text.trim() && (
              <button class="send" onClick={send} title="排队发送（当前回答结束后处理）">
                ↑
              </button>
            )}
            <button class="stop" onClick={onStop} title="停止">
              ■
            </button>
          </>
        ) : (
          <button class="send" onClick={send} disabled={!text.trim() && !quote && !hasAttach} title="发送">
            ↑
          </button>
        )}
      </div>
      {footer}
    </div>
  );
}
