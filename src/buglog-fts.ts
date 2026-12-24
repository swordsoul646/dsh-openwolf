/**
 * Optional full-text index for the buglog.
 *
 * `.dshwolf/buglog.json` stays the single source of truth; the SQLite file
 * under `.dshwolf/cache/` is derived, disposable state. Node 22.5+ ships the
 * `node:sqlite` builtin, but this plugin still supports older Node releases,
 * so the module never throws to its caller: when SQLite is unavailable, the
 * database is corrupt or locked, or a query has no usable tokens, every
 * entry point reports "not available" and the caller keeps using its simple
 * substring matcher. The index is rebuilt whenever the normalized bug records
 * change, and writing a bug invalidates the database so the next search sees
 * the new record.
 *
 * Independent MIT implementation; it has no third-party dependencies.
 *
 * @module dsh-openwolf/buglog-fts
 */

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'

/** The bug fields the index knows how to search (a subset of BugRecord). */
export interface BuglogFtsRecord {
  id: string
  error_message: string
  fix: string
  file?: string
  at?: string
}

/** The subset of a prepared SQLite statement this module calls. */
interface SqliteStatement {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

/** The subset of a synchronous SQLite database this module calls. */
interface SqliteDatabase {
  exec(sql: string): unknown
  prepare(sql: string): SqliteStatement
  close(): unknown
}

/** The subset of `node:sqlite` this module uses. */
export interface SqliteModule {
  DatabaseSync: new (location: string) => SqliteDatabase
}

/** Options for the index helpers. */
export interface BuglogFtsOptions {
  /**
   * Override how `node:sqlite` is loaded (tests, or a host that wants to
   * force the fallback path). Return `null` when SQLite is unavailable.
   */
  loadSqlite?: () => SqliteModule | null
}

/** Name of the derived database inside the cache directory. */
export const BUGLOG_FTS_FILENAME = 'buglog-fts.db'

const META_TABLE = 'buglog_fts_meta'
const FTS_TABLE = 'buglog_fts'
const SCHEMA_VERSION = '1'
const MAX_QUERY_TOKENS = 12
const MIN_QUERY_TOKEN_LENGTH = 3
const MAX_LIMIT = 1000

let cachedDefaultSqlite: SqliteModule | null | undefined

/**
 * Load the builtin SQLite module once. Below Node 22.5 (or when the runtime
 * was built without it) the require throws and we remember "unavailable".
 */
function defaultSqliteLoader(): SqliteModule | null {
  if (cachedDefaultSqlite !== undefined) return cachedDefaultSqlite
  cachedDefaultSqlite = null
  try {
    const require = createRequire(import.meta.url)
    const mod = require('node:sqlite') as { DatabaseSync?: unknown }
    if (typeof mod.DatabaseSync === 'function') {
      cachedDefaultSqlite = mod as unknown as SqliteModule
    }
  } catch {
    // No node:sqlite: callers fall back to substring search.
  }
  return cachedDefaultSqlite
}

/** Path of the derived buglog index for a cache directory. */
export function buglogFtsPath(cacheDir: string): string {
  return join(cacheDir, BUGLOG_FTS_FILENAME)
}

/**
 * True when `node:sqlite` can actually open a database and build an FTS5
 * table. The memory-only probe keeps this honest on custom Node builds whose
 * SQLite lacks FTS5.
 */
export function sqliteAvailable(
  loadSqlite: () => SqliteModule | null = defaultSqliteLoader,
): boolean {
  try {
    const sqlite = loadSqlite()
    if (sqlite === null) return false
    const db = new sqlite.DatabaseSync(':memory:')
    try {
      db.exec('CREATE VIRTUAL TABLE buglog_fts_probe USING fts5(token)')
      return true
    } finally {
      try {
        db.close()
      } catch {
        // Closing a probe database must not change the result.
      }
    }
  } catch {
    return false
  }
}

/**
 * Content identity of the records that are actually searchable. Synthetic
 * ids are deliberately excluded: normalizeBuglog assigns timestamped ids to
 * hand-written entries without one, so including ids would rebuild the index
 * on every read. Each record is JSON-encoded, which keeps field boundaries
 * unambiguous and stable across platforms.
 */
function buglogRevision(bugs: readonly BuglogFtsRecord[]): string {
  const hash = createHash('sha256')
  hash.update(`schema:${SCHEMA_VERSION}\n`)
  for (const bug of bugs) {
    hash.update(JSON.stringify([bug.error_message, bug.fix, bug.file ?? '', bug.at ?? '']))
    hash.update('\n')
  }
  return hash.digest('hex')
}

/** Split a query into FTS5-safe, quoted tokens. */
export function buglogFtsTokens(term: string): string[] {
  const words = term.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
  const tokens: string[] = []
  const seen = new Set<string>()
  for (const word of words) {
    if (word.length < MIN_QUERY_TOKEN_LENGTH || seen.has(word)) continue
    seen.add(word)
    tokens.push(word)
    if (tokens.length >= MAX_QUERY_TOKENS) break
  }
  return tokens
}

/** `"a" OR "b"` — tokens are quoted so FTS operators in user text are inert. */
function buildMatchQuery(term: string): string {
  return buglogFtsTokens(term)
    .map((token) => `"${token.replaceAll('"', '""')}"`)
    .join(' OR ')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function metaValue(row: unknown): string | null {
  return isRecord(row) && typeof row.value === 'string' ? row.value : null
}

function seqValue(row: unknown): number {
  if (!isRecord(row)) return Number.NaN
  return typeof row.seq === 'number' || typeof row.seq === 'string' ? Number(row.seq) : Number.NaN
}

/** Replace the indexed rows with the current buglog snapshot. */
function rebuildIndex(db: SqliteDatabase, bugs: readonly BuglogFtsRecord[], revision: string): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`DROP TABLE IF EXISTS ${FTS_TABLE}`)
    db.exec(
      `CREATE VIRTUAL TABLE ${FTS_TABLE} USING fts5(` +
        'seq UNINDEXED, id UNINDEXED, error_message, fix, file)',
    )
    const insert = db.prepare(
      `INSERT INTO ${FTS_TABLE} (seq, id, error_message, fix, file) VALUES (?, ?, ?, ?, ?)`,
    )
    for (let seq = 0; seq < bugs.length; seq++) {
      const bug = bugs[seq]!
      insert.run(seq, bug.id ?? '', bug.error_message ?? '', bug.fix ?? '', bug.file ?? '')
    }
    db.prepare(
      `INSERT OR REPLACE INTO ${META_TABLE} (key, value) VALUES ('revision', ?)`,
    ).run(revision)
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // The original error is the useful one.
    }
    throw error
  }
}

async function removeIndexFiles(cacheDir: string): Promise<void> {
  const base = buglogFtsPath(cacheDir)
  await Promise.all(
    ['', '-wal', '-shm', '-journal'].map((suffix) =>
      unlink(`${base}${suffix}`).then(
        () => undefined,
        () => undefined,
      ),
    ),
  )
}

/**
 * Drop the derived database. Called after the source of truth changes; SQLite
 * sidecar files are removed too. Never throws.
 */
export async function invalidateBuglogFts(cacheDir: string): Promise<void> {
  try {
    await removeIndexFiles(cacheDir)
  } catch {
    // Invalidation is best-effort: the revision check also detects staleness.
  }
}

/**
 * Search the buglog by relevance through FTS5 (bm25 ordering).
 *
 * Returns matched records in rank order, `[]` when the index worked but found
 * nothing, or `null` when the index could not be used (no SQLite, no usable
 * query tokens, corrupt/locked database, read-only cache). A `null` result is
 * the caller's cue to use its existing substring matching.
 *
 * The index is created in `cacheDir` and rebuilt automatically when the
 * normalized records differ from the snapshot that was indexed.
 */
export async function searchBuglogFts<T extends BuglogFtsRecord>(
  cacheDir: string,
  bugs: readonly T[],
  term: string,
  limit = 10,
  options: BuglogFtsOptions = {},
): Promise<T[] | null> {
  const match = buildMatchQuery(term)
  if (match === '') return null
  if (bugs.length === 0) return []

  const max = Number.isFinite(limit) ? Math.min(Math.max(0, Math.floor(limit)), MAX_LIMIT) : 0
  if (max === 0) return []

  const loadSqlite = options.loadSqlite ?? defaultSqliteLoader
  let db: SqliteDatabase | null = null
  try {
    const sqlite = loadSqlite()
    if (sqlite === null) return null
    await mkdir(cacheDir, { recursive: true })
    db = new sqlite.DatabaseSync(buglogFtsPath(cacheDir))
    db.exec('PRAGMA busy_timeout = 2000')
    db.exec(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)
    const revision = buglogRevision(bugs)
    const indexed = metaValue(
      db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = 'revision'`).get(),
    )
    if (indexed !== revision) rebuildIndex(db, bugs, revision)

    const rows = db
      .prepare(
        `SELECT seq FROM ${FTS_TABLE} WHERE ${FTS_TABLE} MATCH ? ` +
          'ORDER BY rank, seq DESC LIMIT ?',
      )
      .all(match, max)
    const hits: T[] = []
    for (const row of rows) {
      const seq = seqValue(row)
      const bug = Number.isInteger(seq) ? bugs[seq] : undefined
      if (bug !== undefined) hits.push(bug)
    }
    return hits
  } catch {
    // The database is disposable: close and drop it so a later call can
    // rebuild from buglog.json, then report "unavailable" for this search.
    try {
      db?.close()
    } catch {
      // Already closed or never opened.
    }
    db = null
    await removeIndexFiles(cacheDir).catch(() => undefined)
    return null
  } finally {
    try {
      db?.close()
    } catch {
      // Close is best-effort; the transaction already committed or rolled back.
    }
  }
}
