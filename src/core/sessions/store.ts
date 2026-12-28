/**
 * Chat session storage in <Zotero data dir>/gloss.sqlite (sessions/messages tables).
 * Sessions belong to a paper (libraryID + item key of the parent item).
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { paperKey, type PaperRef } from "../pdf/paper";
import { closeDb, kvGet, kvSet, openDb, requireDb } from "../platform/db";

const activeSessionKey = (paperKey: string) => `active:${paperKey}`;
const titleLockedKey = (sessionId: string) => `titleLocked:${sessionId}`;
// 与 runtime/agents/workspace.ts 的 CLI 会话映射键前缀保持一致，删会话时同事务清理。
const cliStateKey = (sessionId: string) => `cli:${sessionId}`;

export interface SessionMeta {
  id: string;
  libraryID: number;
  itemKey: string;
  paperTitle: string;
  title: string;
  model: string;
  created: number;
  updated: number;
  messageCount: number;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY,
     libraryID INT NOT NULL,
     itemKey TEXT NOT NULL,
     paperTitle TEXT NOT NULL DEFAULT '',
     title TEXT NOT NULL DEFAULT '',
     conclusion TEXT NOT NULL DEFAULT '',
     model TEXT NOT NULL DEFAULT '',
     created INT NOT NULL,
     updated INT NOT NULL,
     messageCount INT NOT NULL DEFAULT 0
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_paper ON sessions(libraryID, itemKey)`,
  `CREATE TABLE IF NOT EXISTS messages (
     sessionID TEXT NOT NULL,
     seq INT NOT NULL,
     role TEXT NOT NULL,
     data TEXT NOT NULL,
     created INT NOT NULL,
     PRIMARY KEY (sessionID, seq)
   )`,
];

export async function openStore(): Promise<void> {
  await openDb();
  const conn = requireDb();
  for (const sql of SCHEMA) await conn.queryAsync(sql);
}

export async function closeStore(): Promise<void> {
  await closeDb();
}

function rowToMeta(r: ZoteroDbRow): SessionMeta {
  return {
    id: String(r["id"] ?? ""),
    libraryID: Number(r["libraryID"] ?? 0),
    itemKey: String(r["itemKey"] ?? ""),
    paperTitle: String(r["paperTitle"] ?? ""),
    title: String(r["title"] ?? ""),
    model: String(r["model"] ?? ""),
    created: Number(r["created"] ?? 0),
    updated: Number(r["updated"] ?? 0),
    messageCount: Number(r["messageCount"] ?? 0),
  };
}

const META_COLS =
  "id, libraryID, itemKey, paperTitle, title, model, created, updated, messageCount";

export function newSessionID(): string {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function createSession(
  meta: Omit<SessionMeta, "created" | "updated" | "messageCount">,
): Promise<SessionMeta> {
  const conn = requireDb();
  const now = Date.now();
  await conn.queryAsync(
    `INSERT INTO sessions (id, libraryID, itemKey, paperTitle, title, model, created, updated, messageCount)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [meta.id, meta.libraryID, meta.itemKey, meta.paperTitle, meta.title, meta.model, now, now],
  );
  return { ...meta, created: now, updated: now, messageCount: 0 };
}

export async function getSession(id: string): Promise<SessionMeta | null> {
  const rows = await requireDb().queryAsync(`SELECT ${META_COLS} FROM sessions WHERE id = ?`, [id]);
  const first = rows[0];
  return first ? rowToMeta(first) : null;
}

export async function listSessionsForPaper(
  libraryID: number,
  itemKey: string,
): Promise<SessionMeta[]> {
  const rows = await requireDb().queryAsync(
    `SELECT ${META_COLS} FROM sessions WHERE libraryID = ? AND itemKey = ? ORDER BY updated DESC`,
    [libraryID, itemKey],
  );
  return rows.map(rowToMeta);
}

/** 批量统计多篇文献的会话数，避免检索结果列表触发 N+1 SQL 查询。 */
export async function countSessionsForPapers(
  libraryID: number,
  itemKeys: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!itemKeys.length) return map;
  const placeholders = itemKeys.map(() => "?").join(",");
  const rows = await requireDb().queryAsync(
    `SELECT itemKey, COUNT(*) AS cnt FROM sessions WHERE libraryID = ? AND itemKey IN (${placeholders}) GROUP BY itemKey`,
    [libraryID, ...itemKeys],
  );
  for (const r of rows) {
    const cnt = Number(r["cnt"]);
    if (cnt > 0) map.set(String(r["itemKey"]), cnt);
  }
  return map;
}

function likeContainsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

export async function searchSessions(opts: {
  query?: string;
  excludeItemKey?: string;
  limit?: number;
}): Promise<SessionMeta[]> {
  const where: string[] = ["messageCount > 0"];
  const params: unknown[] = [];
  if (opts.excludeItemKey) {
    where.push("itemKey != ?");
    params.push(opts.excludeItemKey);
  }
  if (opts.query) {
    const like = likeContainsPattern(opts.query);
    where.push(
      `(title LIKE ? ESCAPE '\\' OR paperTitle LIKE ? ESCAPE '\\' OR id IN (SELECT sessionID FROM messages WHERE data LIKE ? ESCAPE '\\' AND role IN ('user','assistant')))`,
    );
    params.push(like, like, like);
  }
  params.push(opts.limit || 20);
  const rows = await requireDb().queryAsync(
    `SELECT ${META_COLS} FROM sessions WHERE ${where.join(" AND ")} ORDER BY updated DESC LIMIT ?`,
    params,
  );
  return rows.map(rowToMeta);
}

export async function updateSession(
  id: string,
  patch: Partial<Pick<SessionMeta, "title" | "model" | "paperTitle">>,
): Promise<void> {
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  if (!keys.length) return;
  await requireDb().queryAsync(
    `UPDATE sessions SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated = ? WHERE id = ?`,
    [...keys.map((k) => patch[k]), Date.now(), id],
  );
}

export async function deleteSession(id: string, paperKey: string): Promise<void> {
  const conn = requireDb();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(`DELETE FROM messages WHERE sessionID = ?`, [id]);
    await conn.queryAsync("DELETE FROM kv WHERE key = ? AND value = ?", [
      activeSessionKey(paperKey),
      id,
    ]);
    await conn.queryAsync(`DELETE FROM sessions WHERE id = ?`, [id]);
    await conn.queryAsync(`DELETE FROM kv WHERE key IN (?, ?)`, [
      titleLockedKey(id),
      cliStateKey(id),
    ]);
  });
}

function isAgentMessage(value: unknown): value is AgentMessage {
  return (
    typeof value === "object" && value !== null && "role" in value && typeof value.role === "string"
  );
}

export async function loadMessages(sessionID: string): Promise<AgentMessage[]> {
  const rows = await requireDb().queryAsync(
    `SELECT data FROM messages WHERE sessionID = ? ORDER BY seq`,
    [sessionID],
  );
  const out: AgentMessage[] = [];
  for (const r of rows) {
    try {
      const parsed: unknown = JSON.parse(String(r["data"]));
      if (isAgentMessage(parsed)) out.push(parsed);
    } catch {
      // skip corrupt row
    }
  }
  return out;
}

/** Replace messages from index `from` onward with `messages.slice(from)`. */
export async function saveMessages(
  sessionID: string,
  messages: AgentMessage[],
  from: number,
  options?: { resetCli: boolean },
): Promise<void> {
  const conn = requireDb();
  const now = Date.now();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(`DELETE FROM messages WHERE sessionID = ? AND seq >= ?`, [
      sessionID,
      from,
    ]);
    if (options?.resetCli)
      await conn.queryAsync("DELETE FROM kv WHERE key = ?", [cliStateKey(sessionID)]);
    for (let i = from; i < messages.length; i++) {
      const m = messages[i];
      if (!m) continue;
      await conn.queryAsync(
        `INSERT INTO messages (sessionID, seq, role, data, created) VALUES (?, ?, ?, ?, ?)`,
        [sessionID, i, m.role, JSON.stringify(m), m.timestamp || now],
      );
    }
    await conn.queryAsync(`UPDATE sessions SET messageCount = ?, updated = ? WHERE id = ?`, [
      messages.length,
      now,
      sessionID,
    ]);
  });
}

export async function getActiveSessionId(paperKey: string): Promise<string | null> {
  return kvGet(activeSessionKey(paperKey));
}

export async function setActiveSessionId(paperKey: string, sessionId: string): Promise<void> {
  await kvSet(activeSessionKey(paperKey), sessionId);
}

export async function isTitleLocked(sessionId: string): Promise<boolean> {
  return (await kvGet(titleLockedKey(sessionId))) !== null;
}

/** 原子重命名会话并写入标题锁定标记，避免正文与锁定状态不一致。 */
export async function renameSession(sessionId: string, title: string): Promise<void> {
  const conn = requireDb();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(`UPDATE sessions SET title = ?, updated = ? WHERE id = ?`, [
      title,
      Date.now(),
      sessionId,
    ]);
    await conn.queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
      titleLockedKey(sessionId),
      "1",
    ]);
  });
}

/** 原子写入自动生成的会话标题并标记锁定，避免后续重复起标题。 */
export async function applyAutoTitle(sessionId: string, title: string): Promise<void> {
  const conn = requireDb();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(`UPDATE sessions SET title = ?, updated = ? WHERE id = ?`, [
      title,
      Date.now(),
      sessionId,
    ]);
    await conn.queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
      titleLockedKey(sessionId),
      "auto",
    ]);
  });
}

export type SessionFilter = "all" | "current" | "empty";
export interface ListSessionsQuery {
  filter?: SessionFilter;
  currentPaper?: PaperRef | null;
  query?: string;
}

export async function listAllSessions({
  filter,
  currentPaper,
  query,
}: ListSessionsQuery = {}): Promise<SessionMeta[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter === "current") {
    if (!currentPaper) return [];
    where.push("libraryID = ? AND itemKey = ?");
    params.push(currentPaper.libraryID, currentPaper.itemKey);
  } else if (filter === "empty") where.push("messageCount = 0");
  const term = query?.trim();
  if (term) {
    const like = likeContainsPattern(term);
    where.push("(title LIKE ? ESCAPE '\\' OR paperTitle LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  let sql = `SELECT ${META_COLS} FROM sessions`;
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY updated DESC";
  return (await requireDb().queryAsync(sql, params)).map(rowToMeta);
}

export async function listEmptySessionIds(): Promise<string[]> {
  const rows = await requireDb().queryAsync("SELECT id FROM sessions WHERE messageCount = 0");
  return rows.map((row) => String(row["id"]));
}

export async function deleteSessions(ids: readonly string[]): Promise<SessionMeta[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return [];
  const conn = requireDb();
  const deleted: SessionMeta[] = [];
  await conn.executeTransaction(async () => {
    // 限制每条语句的绑定参数数目，所有分块共享事务。
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      const slots = chunk.map(() => "?").join(",");
      const rows = await conn.queryAsync(
        `SELECT ${META_COLS} FROM sessions WHERE id IN (${slots})`,
        chunk,
      );
      const metas = rows.map(rowToMeta);
      deleted.push(...metas);
      // Zotero.DBConnection 无独立 executeAsync 接口，事务内 DELETE 与其余写路径一致统一用 queryAsync。
      await conn.queryAsync(`DELETE FROM messages WHERE sessionID IN (${slots})`, chunk);
      await conn.queryAsync(`DELETE FROM kv WHERE key IN (${slots},${slots})`, [
        ...chunk.map(titleLockedKey),
        ...chunk.map(cliStateKey),
      ]);
      for (const meta of metas) {
        await conn.queryAsync("DELETE FROM kv WHERE key = ? AND value = ?", [
          activeSessionKey(paperKey(meta)),
          meta.id,
        ]);
      }
      await conn.queryAsync(`DELETE FROM sessions WHERE id IN (${slots})`, chunk);
    }
  });
  return deleted;
}
