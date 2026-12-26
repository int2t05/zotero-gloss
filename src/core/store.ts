/**
 * Chat history storage in <Zotero data dir>/gloss.sqlite.
 * Sessions belong to a paper (libraryID + item key of the parent item).
 */

import { conclusionSourceKey } from "./conclusion";

export type ConclusionSourceKind = "auto" | "agent";

const activeSessionKey = (paperKey: string) => `active:${paperKey}`;
const titleLockedKey = (sessionId: string) => `titleLocked:${sessionId}`;
const cliStateKey = (sessionId: string) => `cli:${sessionId}`;

export interface SessionMeta {
  id: string;
  libraryID: number;
  itemKey: string;
  paperTitle: string;
  title: string;
  conclusion: string;
  model: string;
  created: number;
  updated: number;
  messageCount: number;
}

let db: any = null;

function requireDb(): any {
  if (!db) throw new Error("Gloss store is not open");
  return db;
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
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)`,
];

let shutdownListenerAdded = false;

export async function openStore(): Promise<void> {
  if (db) return;
  // If the last session didn't close cleanly (non-empty WAL), Zotero runs an integrity
  // check while opening and shows "Checking database integrity…" over the Zotero pane, but
  // never clears that overlay on success. Remove it if opening our database put it there.
  const wasLocked = !!Zotero.locked;
  db = new Zotero.DBConnection("gloss");
  try {
    for (const sql of SCHEMA) await db.queryAsync(sql);
  } finally {
    if (!wasLocked && Zotero.locked) {
      try {
        Zotero.hideZoteroPaneOverlays();
      } catch (e) {
        Zotero.logError(e);
      }
    }
  }
  // bootstrap shutdown() skips teardown on app quit, so close the database from Zotero's own
  // shutdown sequence: this checkpoints the WAL and avoids the integrity check next start.
  if (!shutdownListenerAdded) {
    shutdownListenerAdded = true;
    Zotero.addShutdownListener(() => closeStore());
  }
}

export async function closeStore(): Promise<void> {
  if (!db) return;
  try {
    await db.closeDatabase(true);
  } catch (e) {
    Zotero.logError(e);
  }
  db = null;
}

function rowToMeta(r: any): SessionMeta {
  return {
    id: r.id,
    libraryID: r.libraryID,
    itemKey: r.itemKey,
    paperTitle: r.paperTitle,
    title: r.title,
    conclusion: r.conclusion,
    model: r.model,
    created: r.created,
    updated: r.updated,
    messageCount: r.messageCount,
  };
}

const META_COLS =
  "id, libraryID, itemKey, paperTitle, title, conclusion, model, created, updated, messageCount";

export function newSessionID(): string {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function createSession(
  meta: Omit<SessionMeta, "created" | "updated" | "messageCount">,
): Promise<SessionMeta> {
  const conn = requireDb();
  const now = Date.now();
  await conn.queryAsync(
    `INSERT INTO sessions (id, libraryID, itemKey, paperTitle, title, conclusion, model, created, updated, messageCount)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [
      meta.id,
      meta.libraryID,
      meta.itemKey,
      meta.paperTitle,
      meta.title,
      meta.conclusion,
      meta.model,
      now,
      now,
    ],
  );
  return { ...meta, created: now, updated: now, messageCount: 0 };
}

export async function getSession(id: string): Promise<SessionMeta | null> {
  const rows = await requireDb().queryAsync(`SELECT ${META_COLS} FROM sessions WHERE id = ?`, [id]);
  return rows.length ? rowToMeta(rows[0]) : null;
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
    if (Number(r.cnt) > 0) map.set(String(r.itemKey), Number(r.cnt));
  }
  return map;
}

export async function searchSessions(opts: {
  query?: string;
  excludeItemKey?: string;
  limit?: number;
}): Promise<SessionMeta[]> {
  const where: string[] = ["messageCount > 0"];
  const params: any[] = [];
  if (opts.excludeItemKey) {
    where.push("itemKey != ?");
    params.push(opts.excludeItemKey);
  }
  if (opts.query) {
    const like = `%${opts.query.replace(/[%_]/g, "")}%`;
    where.push(
      `(title LIKE ? OR conclusion LIKE ? OR paperTitle LIKE ? OR id IN (SELECT sessionID FROM messages WHERE data LIKE ? AND role IN ('user','assistant')))`,
    );
    params.push(like, like, like, like);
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
  patch: Partial<Pick<SessionMeta, "title" | "conclusion" | "model" | "paperTitle">>,
): Promise<void> {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  await requireDb().queryAsync(
    `UPDATE sessions SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated = ? WHERE id = ?`,
    [...keys.map((k) => (patch as any)[k]), Date.now(), id],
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
    await conn.queryAsync(`DELETE FROM kv WHERE key IN (?, ?, ?)`, [
      titleLockedKey(id),
      cliStateKey(id),
      conclusionSourceKey(id),
    ]);
  });
}

export async function loadMessages(sessionID: string): Promise<any[]> {
  const rows = await requireDb().queryAsync(
    `SELECT data FROM messages WHERE sessionID = ? ORDER BY seq`,
    [sessionID],
  );
  const out: any[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.data));
    } catch {
      // skip corrupt row
    }
  }
  return out;
}

/** Replace messages from index `from` onward with `messages.slice(from)`. */
export async function saveMessages(
  sessionID: string,
  messages: any[],
  from: number,
): Promise<void> {
  const conn = requireDb();
  const now = Date.now();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(`DELETE FROM messages WHERE sessionID = ? AND seq >= ?`, [
      sessionID,
      from,
    ]);
    for (let i = from; i < messages.length; i++) {
      const m = messages[i];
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

export async function kvGet(key: string): Promise<string | null> {
  const v = await requireDb().valueQueryAsync(`SELECT value FROM kv WHERE key = ?`, [key]);
  return v === false || v === undefined ? null : v;
}

export async function kvSet(key: string, value: string): Promise<void> {
  await requireDb().queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
    key,
    value,
  ]);
}

export async function minerCacheBytes(): Promise<number> {
  return Number(
    await requireDb().valueQueryAsync(
      "SELECT COALESCE(SUM(length(CAST(value AS BLOB))),0) FROM kv WHERE key GLOB 'mineru:*'",
    ),
  );
}

export async function clearMinerCache(): Promise<void> {
  await requireDb().queryAsync("DELETE FROM kv WHERE key GLOB 'mineru:*'");
}

export async function kvDelete(key: string): Promise<void> {
  await requireDb().queryAsync(`DELETE FROM kv WHERE key = ?`, [key]);
}

export async function getActiveSessionId(paperKey: string): Promise<string | null> {
  return kvGet(activeSessionKey(paperKey));
}

export async function setActiveSessionId(paperKey: string, sessionId: string): Promise<void> {
  await kvSet(activeSessionKey(paperKey), sessionId);
}

export async function getConclusionSource(sessionId: string): Promise<string | null> {
  return kvGet(conclusionSourceKey(sessionId));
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

/** 原子更新会话结论正文及其来源标记（source 为 null 时移除来源）。 */
export async function saveSessionConclusion(
  sessionId: string,
  conclusion: string,
  source: ConclusionSourceKind | null,
): Promise<void> {
  const conn = requireDb();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(`UPDATE sessions SET conclusion = ?, updated = ? WHERE id = ?`, [
      conclusion,
      Date.now(),
      sessionId,
    ]);
    if (source) {
      await conn.queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
        conclusionSourceKey(sessionId),
        source,
      ]);
    } else {
      await conn.queryAsync(`DELETE FROM kv WHERE key = ?`, [conclusionSourceKey(sessionId)]);
    }
  });
}

/** 原子写入自动总结生成的标题/结论及对应的 auto 来源与锁定标记。 */
export async function applyAutoConclusion(
  sessionId: string,
  patch: { title?: string; conclusion?: string },
): Promise<void> {
  const keys = Object.keys(patch) as Array<"title" | "conclusion">;
  if (!keys.length) return;
  const conn = requireDb();
  await conn.executeTransaction(async () => {
    await conn.queryAsync(
      `UPDATE sessions SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated = ? WHERE id = ?`,
      [...keys.map((k) => patch[k]), Date.now(), sessionId],
    );
    if (patch.title) {
      await conn.queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
        titleLockedKey(sessionId),
        "auto",
      ]);
    }
    if (patch.conclusion) {
      await conn.queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
        conclusionSourceKey(sessionId),
        "auto",
      ]);
    }
  });
}

export async function getCliState(sessionId: string): Promise<string | null> {
  return kvGet(cliStateKey(sessionId));
}

export async function setCliState(sessionId: string, raw: string | null): Promise<void> {
  if (raw !== null) await kvSet(cliStateKey(sessionId), raw);
  else await kvDelete(cliStateKey(sessionId));
}
