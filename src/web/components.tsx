import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Markdown } from "./markdown";
import {
  TOOL_LABELS,
  TOOL_ICONS,
  argSummary,
  copyMessage,
  imagesOf,
  textOf,
  fmtSecs,
  type ActiveToolData,
  type TranscriptMessage,
} from "./components/tool-meta";
import type { Snap } from "./session-hooks";
import {
  buildProcessItems,
  groupTurns,
  shouldShowWaiting,
  splitAssistantTurn,
  type ProcItem,
} from "./turn-groups";
import { Button, Icon, Notice } from "./ui";
export { textOf } from "./components/tool-meta";
export { Composer } from "./components/Composer";

interface ToolCallViewData {
  id: string;
  name: string;
  arguments?: unknown;
}

export function Thumb({
  img,
  title,
}: {
  img: { data?: string; mimeType?: string; dataUrl?: string };
  title?: string;
}) {
  const [big, setBig] = useState(false);
  const src = img.dataUrl || `data:${img.mimeType};base64,${img.data}`;
  const toggle = () => setBig((v) => !v);
  return (
    <button
      type="button"
      title={title || "点击放大 / 缩小"}
      aria-label={title || "点击放大 / 缩小"}
      aria-pressed={big}
      onClick={toggle}
      style={{
        padding: 0,
        border: 0,
        background: "none",
        display: "block",
        alignSelf: "flex-start",
        lineHeight: 0,
        maxWidth: "100%",
        textAlign: "left",
      }}
    >
      <img class={big ? "thumb big" : "thumb"} src={src} alt={title || "图片预览"} />
    </button>
  );
}

/** Re-render periodically while `active`; returns the current time (read at render). */
export function useTicker(active: boolean, ms = 200): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return Date.now();
}

function ToolCallView({
  call,
  result,
  pending,
  active,
  preparing,
}: {
  call: ToolCallViewData;
  result?: TranscriptMessage | undefined;
  pending: boolean;
  active?: ActiveToolData | undefined;
  preparing?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const status = preparing
    ? "preparing"
    : pending || !result
      ? "running"
      : result.isError
        ? "error"
        : "done";
  const resultText = result ? textOf(result) : "";
  const now = useTicker(!!active);
  const timeLabel = active
    ? fmtSecs(now - active.startedAt)
    : result?.durationMs != null
      ? fmtSecs(result.durationMs)
      : "";
  return (
    <div class={`tool tool-${status}`}>
      <button
        type="button"
        class="tool-head"
        onClick={() => setOpen(!open)}
        title="展开 / 收起详情"
      >
        <span class="tool-icon">{TOOL_ICONS[call.name] || <Icon name="wrench" size={13} />}</span>
        <span class="tool-name">{TOOL_LABELS[call.name] || call.name}</span>
        <span class="tool-arg">{argSummary(call.name, call.arguments)}</span>
        {timeLabel && <span class="tool-time">{timeLabel}</span>}
        <span class="tool-status">
          {status === "preparing" ? (
            <span class="tool-state">准备参数…</span>
          ) : status === "running" ? (
            <span class="spinner" />
          ) : status === "error" ? (
            <Icon name="x" size={13} />
          ) : (
            <Icon name="check" size={13} />
          )}
        </span>
      </button>
      {open && (
        <div class="tool-body">
          <div class="tool-label">参数</div>
          <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
          {result && imagesOf(result).length > 0 && (
            <div class="thumbs">
              {imagesOf(result).map((im, i) => (
                <Thumb key={i} img={im} />
              ))}
            </div>
          )}
          {result && (
            <>
              <div class="tool-label">{result.isError ? "错误" : "结果"}</div>
              <pre>{resultText.length > 6000 ? resultText.slice(0, 6000) + "\n…" : resultText}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim())
    return live ? (
      <div class="thinking-live">
        <span class="spinner" /> 思考中…
      </div>
    ) : null;
  return (
    <div class="thinking">
      <button type="button" class="thinking-head" onClick={() => setOpen(!open)}>
        {live ? <span class="spinner" /> : <Icon name="sparkles" size={13} />}
        <span>{live ? "思考中…" : "思考过程"}</span>
        <span class="chev">
          <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
        </span>
      </button>
      {open && <div class="thinking-body">{text}</div>}
    </div>
  );
}

type MessageProps = {
  message: TranscriptMessage;
  onUndo?: ((message: TranscriptMessage) => Promise<void>) | undefined;
};
function MessageActions({ message, onUndo }: MessageProps) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function undo() {
    if (!onUndo || busy) return;
    setBusy(true);
    setError("");
    try {
      await onUndo(message);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  const [status, setStatus] = useState("复制");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await copyMessage(message);
      setStatus("已复制");
    } catch {
      setStatus("复制失败，请手动复制");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus("复制"), 2000);
  }
  const hasText = Boolean(textOf(message));
  const showActionsRow = hasText || (Boolean(onUndo) && !confirm);
  return (
    <div class="message-actions">
      {showActionsRow && (
        <div class="message-actions-row">
          {hasText && (
            <Button variant="ghost" size="sm" onClick={copy}>
              <span aria-live="polite">{status}</span>
            </Button>
          )}
          {onUndo && !confirm && (
            <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>
              撤销
            </Button>
          )}
        </div>
      )}
      {onUndo && confirm && (
        <Notice tone="warn" class="message-undo-confirm">
          <span class="message-undo-hint">
            停止回答并删除此条及后续消息？原文将追加到草稿，图片不回填。
          </span>
          <div class="message-undo-buttons">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm(false)}>
              取消
            </Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={undo}>
              确认撤销
            </Button>
          </div>
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

export function UserMessage({ message, onUndo }: MessageProps) {
  return (
    <div class="msg user">
      <div class="bubble">
        {imagesOf(message).length > 0 && (
          <div class="thumbs">
            {imagesOf(message).map((im, i) => (
              <Thumb key={i} img={im} />
            ))}
          </div>
        )}
        <Markdown text={textOf(message)} />
        <MessageActions message={message} onUndo={onUndo} />
      </div>
    </div>
  );
}

export function AssistantMessage({
  message,
  results,
  pending,
  live,
  onRetry,
  active,
}: {
  message: TranscriptMessage;
  results: Map<string, TranscriptMessage>;
  pending: Set<string>;
  live: boolean;
  onRetry?: (() => void) | undefined;
  active?: Map<string, ActiveToolData>;
}) {
  const parts = Array.isArray(message.content) ? message.content : [];
  const hasText = parts.some((c) => c.type === "text" && !!c.text?.trim());
  return (
    <div class="amsg">
      {parts.map((c, i) => {
        if (c.type === "thinking")
          return (
            <Thinking
              key={i}
              text={c.thinking || ""}
              live={live && !hasText && i === parts.length - 1}
            />
          );
        if (c.type === "text")
          return c.text ? <Markdown key={i} text={c.text} live={live} /> : null;
        if (c.type === "toolCall" && typeof c.id === "string")
          return (
            <ToolCallView
              key={c.id}
              call={{
                id: c.id,
                name: typeof c.name === "string" ? c.name : "",
                arguments: c.arguments,
              }}
              result={results.get(c.id)}
              pending={pending.has(c.id) || (live && !results.has(c.id))}
              active={active?.get(c.id)}
              preparing={live && !active?.has(c.id) && !results.has(c.id)}
            />
          );
        return null;
      })}
      {live && !parts.length && (
        <div class="thinking-live">
          <span class="spinner" /> 正在思考…
        </div>
      )}
      {hasText && <MessageActions message={message} />}
      <ErrorBox message={message} onRetry={onRetry} />
    </div>
  );
}

function ErrorBox({
  message,
  onRetry,
}: {
  message: TranscriptMessage | undefined;
  onRetry?: (() => void) | undefined;
}) {
  if (message?.stopReason !== "error" && message?.stopReason !== "aborted") return null;
  const isError = message.stopReason === "error";
  return (
    <Notice tone={isError ? "error" : "info"}>
      <span class="gl-notice-body">
        {isError ? `出错了：${message.errorMessage || "未知错误"}` : "已停止"}
      </span>
      {onRetry && (
        <Button variant="ghost" size="sm" onClick={onRetry}>
          重试
        </Button>
      )}
    </Notice>
  );
}

/**
 * The thinking / tool-call / narration steps of one reply, folded into a single
 * block. Collapsed by default, showing only the latest step; click to expand.
 */
function ProcessGroup({
  msgs,
  liveMsg,
  live,
  results,
  pending,
  active,
  tailError,
  onRetry,
}: {
  msgs: TranscriptMessage[];
  liveMsg: TranscriptMessage | null;
  live: boolean;
  results: Map<string, TranscriptMessage>;
  pending: Set<string>;
  active: Map<string, ActiveToolData>;
  tailError?: TranscriptMessage | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const items = buildProcessItems(msgs, liveMsg);
  const tools = items.filter((it) => it.kind === "tool");
  const errors = tools.filter((t) => results.get(t.part.id)?.isError).length;
  const thinkingCount = items.filter((it) => it.kind === "thinking").length;
  const latest = items[items.length - 1];
  const now = useTicker(live, 1000);
  const firstTs = msgs[0]?.timestamp;
  const lastResult = [...tools]
    .reverse()
    .map((t) => results.get(t.part.id))
    .find(Boolean);
  const endTs = live ? now : lastResult ? lastResult.timestamp : msgs[msgs.length - 1]?.timestamp;
  const elapsed = firstTs && endTs ? fmtSecs(endTs - firstTs) : "";

  // 每条消息只在最后一段正文下展示操作栏，复制时保留完整原文。
  const lastText = new Map<number, ProcItem>();
  for (const item of items) {
    if (item.kind === "text") lastText.set(item.messageIndex, item);
  }
  const renderItem = (it: ProcItem) => {
    if (it.kind === "thinking")
      return <Thinking key={it.key} text={it.part.thinking || ""} live={it.live && it.lastPart} />;
    if (it.kind === "text") {
      const message = msgs[it.messageIndex];
      return (
        <div class="proc-text" key={it.key}>
          <Markdown text={it.part.text} live={it.live} />
          {message && lastText.get(it.messageIndex) === it && <MessageActions message={message} />}
        </div>
      );
    }
    const c = it.part;
    return (
      <ToolCallView
        key={it.key}
        call={{
          id: c.id,
          name: typeof c.name === "string" ? c.name : "",
          arguments: c.arguments,
        }}
        result={results.get(c.id)}
        pending={pending.has(c.id) || (it.live && !results.has(c.id))}
        active={active.get(c.id)}
        preparing={it.live && !active.has(c.id) && !results.has(c.id)}
      />
    );
  };

  return (
    <div class={`proc ${open ? "open" : ""}`}>
      <button
        type="button"
        class="proc-head"
        onClick={() => setOpen(!open)}
        title={open ? "收起过程" : "展开全部过程"}
      >
        <span class="chev">
          <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
        </span>
        {live ? (
          <span class="spinner" />
        ) : (
          <span class="proc-icon">
            <Icon name="settings" size={13} />
          </span>
        )}
        <span class="proc-title">
          {live ? "处理中" : "处理过程"} · {tools.length} 次工具调用
          {errors ? <span class="proc-err"> · {errors} 次失败</span> : null}
          {thinkingCount ? ` · 思考 ${thinkingCount} 次` : ""}
          {elapsed ? ` · ${elapsed}` : ""}
        </span>
        <span class="proc-toggle">
          {open ? "收起" : items.length > 1 ? `展开全部 ${items.length} 步` : ""}
        </span>
      </button>
      <div class="proc-body">
        {open ? (
          items.map(renderItem)
        ) : latest ? (
          <div class="proc-latest">{renderItem(latest)}</div>
        ) : null}
      </div>
      {tailError && <ErrorBox message={tailError} onRetry={onRetry} />}
    </div>
  );
}

/** One assistant reply (possibly many messages): folded process + final answer. */
function AssistantTurn({
  msgs,
  liveMsg,
  live,
  isLastTurn,
  isStreaming,
  results,
  pending,
  active,
  onRetry,
}: {
  msgs: TranscriptMessage[];
  liveMsg: TranscriptMessage | null;
  live: boolean;
  isLastTurn: boolean;
  isStreaming: boolean;
  results: Map<string, TranscriptMessage>;
  pending: Set<string>;
  active: Map<string, ActiveToolData>;
  onRetry?: (() => void) | undefined;
}) {
  const { process, rest, finalMsg } = splitAssistantTurn(msgs, liveMsg);
  const retry = isLastTurn && !isStreaming ? onRetry : undefined;
  return (
    <>
      {process.length > 0 && (
        <ProcessGroup
          msgs={process}
          liveMsg={liveMsg}
          live={live}
          results={results}
          pending={pending}
          active={active}
          tailError={rest.length === 0 ? finalMsg : undefined}
          onRetry={retry}
        />
      )}
      {rest.map((m, i) => (
        <AssistantMessage
          key={`r${i}`}
          message={m}
          results={results}
          pending={pending}
          live={m === liveMsg}
          onRetry={m === finalMsg ? retry : undefined}
          active={active}
        />
      ))}
    </>
  );
}

/** Render a transcript slice (committed + streaming), grouped by turn. */
export function MessageList({
  messages,
  onUndo,
  streaming,
  pendingTools,
  isStreaming,
  onRetry,
  empty,
  activeTools = [],
}: {
  messages: TranscriptMessage[];
  onUndo?: MessageProps["onUndo"];
  streaming: TranscriptMessage | null;
  pendingTools: string[];
  isStreaming: boolean;
  onRetry?: () => void;
  empty?: ComponentChildren;
  activeTools?: ActiveToolData[];
}) {
  const active = new Map<string, ActiveToolData>(activeTools.map((t) => [t.id, t]));
  const results = new Map<string, TranscriptMessage>();
  for (const m of messages) {
    if (m.role === "toolResult" && typeof m.toolCallId === "string") results.set(m.toolCallId, m);
  }
  const pending = new Set(pendingTools);
  const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
  if (!visible.length && !streaming && !isStreaming) return <>{empty}</>;

  const turns = groupTurns(messages, streaming);
  const lastTurn = turns.length - 1;
  const showWaiting = shouldShowWaiting(isStreaming, streaming, messages, pending);

  return (
    <div class="messages">
      {turns.map((t, ti) => (
        <div class="turn" key={ti}>
          {t.user && <UserMessage message={t.user} onUndo={onUndo} />}
          {t.assistants.length > 0 && (
            <div class="msg assistant">
              <AssistantTurn
                msgs={t.assistants}
                liveMsg={streaming}
                live={isStreaming && ti === lastTurn}
                isLastTurn={ti === lastTurn}
                isStreaming={isStreaming}
                results={results}
                pending={pending}
                active={active}
                onRetry={onRetry}
              />
            </div>
          )}
        </div>
      ))}
      {showWaiting && (
        <div class="msg assistant">
          <div class="thinking-live">
            <span class="spinner" /> 正在思考…
          </div>
        </div>
      )}
    </div>
  );
}

/** Scroll container that sticks to the bottom while content streams in. */
export function AutoScroll({ children, dep }: { children: ComponentChildren; dep: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [dep]);
  return (
    <div
      class="scroll"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget as HTMLDivElement;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {children}
    </div>
  );
}

/** Live status of the current run: phase, running tools with timers, run totals. */
export function ActivityBar({
  snap,
}: {
  snap:
    | Pick<Snap, "isStreaming" | "activeTools" | "streaming" | "runStartedAt" | "runToolCount">
    | null
    | undefined;
}) {
  const busy = !!snap?.isStreaming;
  const now = useTicker(busy);
  if (!busy) return null;
  const tools: ActiveToolData[] = snap.activeTools || [];
  const parts = Array.isArray(snap.streaming?.content) ? snap.streaming.content : [];
  const last = parts[parts.length - 1];
  let phase: ComponentChildren;
  if (tools.length) {
    phase = tools.map((t) => (
      <div class="act-tool" key={t.id}>
        <span class="spinner" />
        <span class="act-icon">{TOOL_ICONS[t.name] || <Icon name="wrench" size={13} />}</span>
        <span class="act-name">{TOOL_LABELS[t.name] || t.name}</span>
        <span class="act-arg">{argSummary(t.name, t.args)}</span>
        <span class="act-time">{fmtSecs(now - t.startedAt)}</span>
      </div>
    ));
  } else if (last?.type === "toolCall") {
    const lastName = typeof last.name === "string" ? last.name : "";
    phase = (
      <div class="act-tool">
        <span class="spinner" />
        <span class="act-icon">{TOOL_ICONS[lastName] || <Icon name="wrench" size={13} />}</span>
        <span class="act-name">准备调用 {TOOL_LABELS[lastName] || lastName}</span>
        <span class="act-arg">{argSummary(lastName, last.arguments)}</span>
      </div>
    );
  } else if (last?.type === "text") {
    phase = (
      <div class="act-tool">
        <span class="spinner" /> 正在输出回答…
      </div>
    );
  } else if (last?.type === "thinking") {
    phase = (
      <div class="act-tool">
        <span class="spinner" /> 思考中…
      </div>
    );
  } else {
    phase = (
      <div class="act-tool">
        <span class="spinner" /> 等待模型响应…
      </div>
    );
  }
  return (
    <div class="activity">
      <div class="act-main">{phase}</div>
      <div class="act-meta">
        {snap.runStartedAt ? fmtSecs(now - snap.runStartedAt) : ""}
        {snap.runToolCount ? ` · 已完成 ${snap.runToolCount} 个工具调用` : ""}
      </div>
    </div>
  );
}
