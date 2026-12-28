import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { SessionMeta } from "../core/sessions/store";
import { errorMessage } from "../shared/error-message";
import { getApi, subscribe } from "./api";
import { display, type Filter, filterRows, filters, selectionState } from "./sessions-logic";
import { Button, Chip, Icon, Notice, Toast, useNotice } from "./ui";

const api = getApi();
type Pending =
  { kind: "clean"; count: number } | { kind: "batch" } | { kind: "row"; id: string } | null;

function Sessions() {
  if (!api) {
    return (
      <main class="sessions-page">
        <p class="sessions-empty" role="status">
          插件核心未加载
        </p>
      </main>
    );
  }
  return <SessionsInner />;
}

function SessionsInner() {
  const [data, setData] = useState<SessionMeta[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("全部");
  const [query, setQuery] = useState("");
  const [paper, setPaper] = useState(() => api.context.last()?.ref ?? null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const { notice, clear, show, error, success } = useNotice();
  const rows = filterRows(data ?? [], filter, query, paper);
  const { ids, row, all, partial, empty } = selectionState(
    rows,
    selected,
    pending?.kind === "row" ? pending.id : null,
  );
  const totalEmpty =
    rows.length === data?.length ? empty : (data?.filter((s) => !s.messageCount).length ?? 0);

  function choose(next: Set<string> = new Set()) {
    setSelected(next);
    setPending(null);
  }
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++seq.current;
    try {
      const list = await api.sessions.listAll();
      if (request !== seq.current) return;
      setData(list);
      setFailed(false);
    } catch (e) {
      if (request === seq.current) {
        setFailed(true);
        error("加载失败：" + errorMessage(e));
      }
    }
  }, [error]);
  async function openSession(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await api.openSession(id))) {
        error("会话不存在或已删除");
        await refresh();
      }
    } catch (e) {
      error("打开失败：" + errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const syncPaper = () => setPaper(api.context.last()?.ref ?? null);
    const theme = window.matchMedia("(prefers-color-scheme: dark)");
    function sync() {
      document.documentElement.toggleAttribute("data-dark", window.matchMedia(theme.media).matches);
      syncPaper();
    }
    sync();
    theme.addEventListener("change", sync);
    window.addEventListener("focus", sync);
    const off = subscribe(api.events, (e) => {
      if (e.type === "sessions-changed") void refresh();
    });
    const offContext = subscribe(api.context.changes, syncPaper);
    void refresh();
    return () => {
      seq.current++;
      off();
      offContext();
      window.removeEventListener("focus", sync);
      theme.removeEventListener("change", sync);
    };
  }, [refresh]);

  useEffect(() => {
    if (ids.size !== selected.size) setSelected(ids);
    if (
      (pending?.kind === "batch" && ids.size !== selected.size) ||
      (pending?.kind === "clean" && (!totalEmpty || totalEmpty !== pending.count)) ||
      (pending?.kind === "row" && !row)
    )
      setPending(null);
  }, [ids, selected, pending, totalEmpty, row]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
      if (e.key === "Escape" && (pending || query)) {
        e.preventDefault();
        if (pending) setPending(null);
        else {
          setQuery("");
          choose();
        }
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pending, query]);

  async function run(
    action: "delete" | "clean" | "export",
    targets: string[] = [],
    separate = false,
  ) {
    if (busy) return;
    setBusy(true);
    setPending(null);
    try {
      if (action === "clean") {
        const count = await api.sessions.removeEmpty();
        if (count) success(`已清理 ${count} 条空会话`);
        else show("当前没有可清理的空会话");
      } else if (action === "delete") {
        const count = await api.sessions.removeMany(targets);
        success(`已删除 ${count} 条会话`);
      } else {
        const isSeparate = targets.length > 1 && separate;
        const count = isSeparate
          ? await api.sessions.exportMarkdown(targets, { mode: "separate" })
          : await api.sessions.exportMarkdown(targets);
        if (count > 0) {
          if (targets.length > 1 && !isSeparate)
            success(`已合并导出 ${targets.length} 条会话为 1 个文件`);
          else if (isSeparate) success(`已逐条导出 ${count} 个文件`);
          else success("已导出 1 条会话");
        }
      }
    } catch (e) {
      const label = action === "clean" ? "清理" : action === "delete" ? "删除" : "导出";
      error(`${label}失败：` + errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const renderCancel = () => <Button onClick={() => setPending(null)}>取消</Button>;
  const state = failed
    ? "加载失败"
    : !data
      ? "加载中…"
      : filter === "当前文献" && !paper
        ? "当前未打开或选中任何文献"
        : query.trim()
          ? "没有匹配的搜索结果"
          : filter === "空会话"
            ? "没有空会话"
            : "暂无会话";
  return (
    <main class="sessions-page">
      <header class="sessions-head">
        <img src="icons/icon.svg" width="32" height="32" alt="Gloss" />
        <h1 class="sessions-title">会话管理</h1>
        <span class="sessions-count">共 {rows.length} 条</span>
        <Button
          disabled={!totalEmpty || busy}
          onClick={() => setPending({ kind: "clean", count: totalEmpty })}
        >
          清理全部空会话
        </Button>
      </header>
      {pending?.kind === "clean" && (
        <Notice tone="warn" class="sessions-confirm">
          <span class="gl-notice-body">清理全部 {pending.count} 条空会话？</span>
          {renderCancel()}
          <Button variant="danger" onClick={() => void run("clean")}>
            确认清理
          </Button>
        </Notice>
      )}
      <div class="tools">
        <input
          class="sessions-search"
          type="search"
          ref={search}
          value={query}
          aria-label="搜索会话"
          placeholder="搜索会话标题或文献标题…"
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            choose();
          }}
        />
        {filters.map((f) => (
          <Chip
            key={f}
            active={filter === f}
            aria-pressed={filter === f}
            onClick={() => {
              if (f === "当前文献") setPaper(api.context.last()?.ref ?? null);
              setFilter(f);
              choose();
            }}
          >
            {f}
          </Chip>
        ))}
      </div>
      {ids.size > 0 && (
        <div class="batch">
          <strong>已选 {ids.size} 条</strong>
          {pending?.kind === "batch" ? (
            <>
              <span>确认删除 {ids.size} 条？</span>
              {renderCancel()}
              <Button variant="danger" onClick={() => void run("delete", [...ids])}>
                确认删除
              </Button>
            </>
          ) : (
            <>
              {ids.size > 1 ? (
                <>
                  <Button disabled={busy} onClick={() => void run("export", [...ids])}>
                    合并导出
                  </Button>
                  <Button disabled={busy} onClick={() => void run("export", [...ids], true)}>
                    逐条导出
                  </Button>
                </>
              ) : (
                <Button disabled={busy} onClick={() => void run("export", [...ids])}>
                  导出
                </Button>
              )}
              <Button disabled={busy} onClick={() => setPending({ kind: "batch" })}>
                批量删除
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={() => choose()}>
            <Icon name="x" />
            取消选择
          </Button>
        </div>
      )}
      <section class="sessions-list">
        <div class="line head">
          <input
            class="sessions-check"
            aria-label="全选"
            type="checkbox"
            checked={all}
            disabled={!rows.length}
            ref={(el) => {
              if (el) el.indeterminate = partial;
            }}
            onChange={() => choose(all ? new Set() : new Set(rows.map((s) => s.id)))}
          />
          <strong>会话标题</strong>
          <span>所属文献</span>
          <span>消息数</span>
          <span>模型</span>
          <span>更新时间</span>
          <span>操作</span>
        </div>
        {!rows.length && (
          <p class="sessions-empty" role="status">
            {state}
          </p>
        )}
        {rows.map((s) => {
          const d = display(s);
          const clearOtherRow = () => {
            if (row && row !== s.id) setPending(null);
          };
          return (
            <div
              class="line"
              key={s.id}
              data-selected={ids.has(s.id)}
              onClickCapture={clearOtherRow}
              onFocusCapture={clearOtherRow}
            >
              <input
                class="sessions-check"
                type="checkbox"
                aria-label={"选择 " + d.title}
                checked={ids.has(s.id)}
                onChange={(e) => {
                  const next = new Set(ids);
                  if (e.currentTarget.checked) next.add(s.id);
                  else next.delete(s.id);
                  choose(next);
                }}
              />
              <strong class="title">{d.title}</strong>
              <span class="paper">{d.paper}</span>
              <span class="messages">
                <span class="messages-label">消息数 </span>
                {s.messageCount ? d.messages : <span class="empty-badge">空</span>}
              </span>
              <span class="model">{d.model}</span>
              <time class="updated">{d.time}</time>
              <div class="actions">
                {row === s.id ? (
                  <>
                    <Button variant="danger" onClick={() => void run("delete", [s.id])}>
                      确认？
                    </Button>
                    {renderCancel()}
                  </>
                ) : (
                  <>
                    <Button disabled={busy} onClick={() => void openSession(s.id)}>
                      打开
                    </Button>
                    <Button disabled={busy} onClick={() => void run("export", [s.id])}>
                      导出
                    </Button>
                    <Button
                      disabled={busy}
                      variant="ghost"
                      onClick={() => setPending({ kind: "row", id: s.id })}
                    >
                      删除
                    </Button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </section>
      <Toast notice={notice} onClose={clear} />
    </main>
  );
}
const root = document.getElementById("app");
if (root) render(<Sessions />, root);
