import type { SessionMeta } from "../core/sessions/store";
export const filters = ["全部", "当前文献", "空会话"] as const;
export type Filter = (typeof filters)[number];
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

interface SessionDisplay {
  title: string;
  paper: string;
  model: string;
  messages: string;
  time: string;
}

export function display(s: SessionMeta): SessionDisplay {
  return {
    title: s.title.trim() || "新会话",
    paper: s.paperTitle.trim() || s.itemKey,
    model: s.model.trim() || "未指定",
    messages: s.messageCount ? String(s.messageCount) : "空",
    time: Number.isFinite(s.updated) ? date.format(s.updated) : "—",
  };
}
export function filterRows(
  rows: readonly SessionMeta[],
  filter: Filter,
  query: string,
  paper: Pick<SessionMeta, "libraryID" | "itemKey"> | null,
): SessionMeta[] {
  const term = query.trim().toLowerCase();
  return rows.filter((s) => {
    if (filter === "当前文献" && (s.libraryID !== paper?.libraryID || s.itemKey !== paper.itemKey))
      return false;
    if (filter === "空会话" && s.messageCount) return false;
    if (!term) return true;
    const d = display(s);
    return d.title.toLowerCase().includes(term) || d.paper.toLowerCase().includes(term);
  });
}

interface SelectionState {
  ids: Set<string>;
  row: string | null;
  all: boolean;
  partial: boolean;
  empty: number;
}

export function selectionState(
  rows: readonly SessionMeta[],
  selected: ReadonlySet<string>,
  row: string | null,
): SelectionState {
  const ids = new Set(rows.filter((s) => selected.has(s.id)).map((s) => s.id));
  return {
    ids,
    row: rows.some((s) => s.id === row) ? row : null,
    all: rows.length > 0 && ids.size === rows.length,
    partial: ids.size > 0 && ids.size < rows.length,
    empty: rows.filter((s) => !s.messageCount).length,
  };
}
