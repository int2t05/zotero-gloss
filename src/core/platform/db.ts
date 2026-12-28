/**
 * Plugin SQLite connection lifecycle and generic key-value store (<Zotero data dir>/gloss.sqlite).
 */

export function likeContainsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

export interface DbRow {
  [column: string]: unknown;
}

export interface DbConnection {
  queryAsync(sql: string, params?: readonly unknown[]): Promise<DbRow[]>;
  valueQueryAsync(sql: string, params?: readonly unknown[]): Promise<unknown>;
  executeTransaction<T>(fn: () => Promise<T>): Promise<T>;
  closeDatabase(skipBackup?: boolean): Promise<void>;
}

const KV_SCHEMA = `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)`;

let db: DbConnection | null = null;
let opening: Promise<void> | null = null;
let shutdownListenerAdded = false;

function assertPrefix(prefix: string): void {
  if (!prefix) throw new Error("KV prefix must not be empty");
}

export function requireDb(): DbConnection {
  if (!db) throw new Error("Gloss database is not open");
  return db;
}

export async function openDb(): Promise<void> {
  if (db) return;
  if (opening) return opening;
  opening = (async () => {
    // If the last session didn't close cleanly (non-empty WAL), Zotero runs an integrity
    // check while opening and shows "Checking database integrity…" over the Zotero pane, but
    // never clears that overlay on success. Remove it if opening our database put it there.
    const wasLocked = !!Zotero.locked;
    const conn: DbConnection = new Zotero.DBConnection("gloss");
    let ready = false;
    try {
      await conn.queryAsync(KV_SCHEMA);
      db = conn;
      ready = true;
    } finally {
      if (!wasLocked && Zotero.locked) {
        try {
          Zotero.hideZoteroPaneOverlays();
        } catch (e) {
          Zotero.logError(e);
        }
      }
      if (!ready) {
        db = null;
        try {
          await conn.closeDatabase(true);
        } catch (e) {
          Zotero.logError(e);
        }
      }
    }
    // bootstrap shutdown() skips teardown on app quit, so close the database from Zotero's own
    // shutdown sequence: this checkpoints the WAL and avoids the integrity check next start.
    if (!shutdownListenerAdded) {
      shutdownListenerAdded = true;
      Zotero.addShutdownListener(() => closeDb());
    }
  })().finally(() => {
    opening = null;
  });
  return opening;
}

export async function closeDb(): Promise<void> {
  if (opening) {
    try {
      await opening;
    } catch {
      // openDb 已在失败路径清理临时连接。
    }
  }
  const conn = db;
  if (!conn) return;
  db = null;
  try {
    await conn.closeDatabase(true);
  } catch (e) {
    Zotero.logError(e);
  }
}

export async function kvGet(key: string): Promise<string | null> {
  const v = await requireDb().valueQueryAsync(`SELECT value FROM kv WHERE key = ?`, [key]);
  if (v === false || v === undefined || v === null) return null;
  return typeof v === "string" ? v : String(v);
}

export async function kvSet(key: string, value: string): Promise<void> {
  await requireDb().queryAsync(`INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)`, [
    key,
    value,
  ]);
}

export async function kvDelete(key: string): Promise<void> {
  await requireDb().queryAsync(`DELETE FROM kv WHERE key = ?`, [key]);
}

/** 使用 substr 精确匹配前缀，避免 GLOB/LIKE 通配符注入。 */
export async function kvPrefixBytes(prefix: string): Promise<number> {
  assertPrefix(prefix);
  return Number(
    await requireDb().valueQueryAsync(
      `SELECT COALESCE(SUM(length(CAST(value AS BLOB))), 0) FROM kv WHERE substr(key, 1, length(?)) = ?`,
      [prefix, prefix],
    ),
  );
}

/** 使用 substr 精确删除指定前缀的全部键，避免通配符注入。 */
export async function kvDeletePrefix(prefix: string): Promise<void> {
  assertPrefix(prefix);
  await requireDb().queryAsync(`DELETE FROM kv WHERE substr(key, 1, length(?)) = ?`, [
    prefix,
    prefix,
  ]);
}
