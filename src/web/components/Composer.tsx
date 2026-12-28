/**
 * 聊天输入栏组件（支持引用片、图片附件、框图截图入口与发送/排队/停止）。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { schedulePrediction, type Predict } from "../prediction";
import { Icon, IconButton } from "../ui";

export function Composer({
  predict,
  predictResetKey,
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
  predict?: Predict | undefined;
  predictResetKey?: unknown;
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
  const sending = useRef(false);
  const composing = useRef(false);
  const [suffix, setSuffix] = useState("");
  const cancel = useRef<(() => void) | null>(null);
  const dismiss = () => {
    cancel.current?.();
    cancel.current = null;
    setSuffix("");
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  useLayoutEffect(() => {
    if (!restoreRef) return;
    restoreRef.current = (value) => {
      dismiss();
      setText((current) => (current && value ? current + "\n\n" + value : current || value));
      ta.current?.focus();
    };
    return () => {
      restoreRef.current = null;
    };
  }, [restoreRef]);
  const input = (el: HTMLTextAreaElement) => {
    dismiss();
    setText(el.value);
    if (!predict || busy || composing.current || el.selectionStart !== el.value.length) return;
    cancel.current = schedulePrediction(el.value, predict, setSuffix);
  };
  const inputRef = useRef(input);
  inputRef.current = input;
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    // Gecko 未暴露 oncompositionstart 属性时，Preact 会保留 JSX 事件名的大小写。
    const start = () => {
      composing.current = true;
      dismissRef.current();
    };
    const end = () => {
      composing.current = false;
      inputRef.current(el);
    };
    const onUnload = () => dismissRef.current();
    el.addEventListener("compositionstart", start);
    el.addEventListener("compositionend", end);
    window.addEventListener("unload", onUnload);
    return () => {
      el.removeEventListener("compositionstart", start);
      el.removeEventListener("compositionend", end);
      window.removeEventListener("unload", onUnload);
    };
  }, []);
  // 预测参数、忙碌态或会话/配置重置键变化及卸载时取消挂起预测，避免重绑 IME 监听。
  useLayoutEffect(() => () => dismissRef.current(), [predict, busy, predictResetKey]);
  const send = async () => {
    if (sending.current || (!text.trim() && !quote && !hasAttach)) return;
    dismiss();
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
      {suffix && (
        <div class="prediction" role="status">
          Tab 采纳 · Esc 忽略　{suffix}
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
          onBlur={dismiss}
          onInput={(e) => input(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.isComposing || composing.current || e.keyCode === 229) return;
            if (e.key === "Escape" && cancel.current) {
              if (suffix) e.preventDefault();
              dismiss();
              return;
            }
            if (
              e.key === "Tab" &&
              suffix &&
              !e.shiftKey &&
              !e.altKey &&
              !e.ctrlKey &&
              !e.metaKey &&
              e.currentTarget.selectionStart === text.length &&
              e.currentTarget.value === text
            ) {
              e.preventDefault();
              dismiss();
              setText(text + suffix);
              return;
            }
            if (e.key === "Enter" && !e.shiftKey) {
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
