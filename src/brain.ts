/**
 * The brain directory: a durable, per-workspace store of context state that
 * survives sessions — session digests, learned preferences, action logs, bug
 * memory, and token accounting. Independent implementation of the OpenWolf
 * `.wolf/` concept for DeepSeek Harness (MIT; the reference is AGPL-3.0 and
 * is used only as a behavioral spec).
 *
 * The directory is `.dshwolf/` — deliberately NOT `.wolf/`, so the original
 * OpenWolf (for Claude Code / Codex / etc.) can manage the same workspace
 * without the two tools overwriting each other's state. Each tool keeps its
 * own brain; if you previously used this plugin's old `.wolf/` location,
 * `mv .wolf .dshwolf` migrates it in one step.
 *
 * Layout under the workspace root:
 *
 * ```
 * .dshwolf/
 * ├── config.json          # budgets, rescan interval, thresholds
 * ├── STATUS.md            # end-of-phase handoff (## 🚀 next phase section)
 * ├── cerebrum.md          # learned preferences + Do-Not-Repeat list
 * ├── memory.md            # chronological action log (append-only)
 * ├── buglog.json          # searchable bug-fix memory
 * ├── cache/buglog-fts.db  # derived full-text index (optional, disposable)
 * ├── token-ledger.json    # per-session/per-agent estimated usage
 * ├── hooks/_session.json  # in-flight session state (read/write tracking)
 * ├── hooks/_scan-state.json   # anatomy scan freshness (git HEAD pin)
 * └── hooks/_precompact-snapshot.json  # compaction survival snapshot
 * ```
 *
 * @module dsh-openwolf/brain
 */

/** The brain directory name under a workspace root. */
export const DEFAULT_BRAIN_DIR = '.dshwolf'

import { appendFile, mkdir, readFile, writeFile, rename, readdir, unlink, stat, rm } from 'node:fs/promises'
import { join, dirname, basename, isAbsolute, relative } from 'node:path'
import { createHash } from 'node:crypto'
import type { CodeMap, ScopeBoundary } from './types.ts'
import type { CronTask } from './cron.ts'
import { invalidateBuglogFts, searchBuglogFts } from './buglog-fts.ts'
import { contentRootHash } from './query.ts'

/** Default brain configuration (independent default values). */
export interface BrainConfig {
  openwolf: {
    context: {
      /** Per-agent budgets, keyed by agent name; falls back to the default. */
      budgets?: Record<string, number>
      /** Per-state-file token budgets (file name → tokens). */
      state_budgets?: Record<string, number>
    }
    dashboard?: {
      port?: number
      token?: string
    }
  }
}

/** Default session-digest token budget (the plugin Config schema default). */
export const DEFAULT_SESSION_DIGEST_BUDGET_TOKENS = 1500
/** Default freshness window before a scan is considered stale, in hours. */
export const DEFAULT_RESCAN_INTERVAL_HOURS = 6
/** Default file token count above which symbols are indexed for hints. */
export const DEFAULT_SYMBOL_THRESHOLD_TOKENS = 500

/** Defaults, matching the behavioral spec of the reference implementation. */
export const DEFAULT_CONFIG: BrainConfig = {
  openwolf: {
    context: {
      state_budgets: { 'STATUS.md': 1000, 'cerebrum.md': 2000 },
    },
  },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Deep-merge a persisted config over {@link DEFAULT_CONFIG}. Missing keys get
 * their defaults, user values win, arrays are replaced as a whole, and values
 * of the wrong type fall back to the default instead of breaking readers.
 */
export function mergeConfigDefaults(raw: unknown): BrainConfig {
  const merge = (defaults: unknown, incoming: unknown): unknown => {
    if (isRecord(defaults)) {
      const source = isRecord(incoming) ? incoming : undefined
      const out: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(defaults)) out[key] = merge(value, source?.[key])
      if (source !== undefined) {
        for (const [key, value] of Object.entries(source)) {
          if (!(key in out)) out[key] = value
        }
      }
      return out
    }
    if (Array.isArray(defaults)) return Array.isArray(incoming) ? incoming : defaults
    if (incoming === undefined || incoming === null) return defaults
    return typeof incoming === typeof defaults ? incoming : defaults
  }
  return merge(DEFAULT_CONFIG, raw) as BrainConfig
}

/** In-flight session state tracked by the read/write interception. */
export interface SessionState {
  session_id: string
  started: string
  files_read: Record<string, {
    count: number
    tokens: number
    first_read: string
    /** True once the file has been read in full, not only through a line range. */
    full?: boolean
    /**
     * SPILL_ID of the last full-file read when dsh-token-optimizer replaced
     * the result with a preview; the model has not received the full text.
     */
    spillId?: string
    /** Number of ranged (offset/limit) reads recorded for this file. */
    ranged?: number
    /** File mtime at the last recorded read, used to detect external changes. */
    mtimeMs?: number
  }>
  files_written: Array<{ file: string; at: string }>
  edit_counts: Record<string, number>
  anatomy_hits: number
  anatomy_misses: number
  repeated_reads_warned: number
  repeated_reads_blocked: number
  cerebrum_warnings: number
  /** State-file budget warnings already emitted in this session. */
  state_budget_warned?: Record<string, boolean>
}

/** Scan freshness state (git HEAD pin + last summary). */
export interface ScanState {
  last_scanned?: string
  git_head?: string
  total_files?: number
  total_lines?: number
  /** True when the last scan hit a file cap or skipped files, so the map is incomplete. */
  partial?: boolean
  /** Nested scope boundaries confirmed by the last scan (never the root). */
  scopes?: ScopeBoundary[]
}

/** Ledger shape (estimated fields kept for backward compat). */
export interface Ledger {
  version: number
  lifetime: {
    total_sessions: number
    injected_tokens?: number
    injected_by_source?: Record<string, number>
    saved_tokens?: number
    saved_by_source?: Record<string, number>
  }
  sessions: Array<{
    session_id: string
    agent?: string
    measured_tokens?: number
    estimated_tokens?: number
    injected_tokens?: number
    injected_by_source?: Record<string, number>
    saved_tokens?: number
    saved_by_source?: Record<string, number>
    at: string
  }>
}

const DEFAULT_LEDGER: Ledger = { version: 1, lifetime: { total_sessions: 0 }, sessions: [] }

/** One turn's incremental account row, appended to `.dshwolf/ledger/<session>.jsonl`. */
export interface TurnLedgerEntry {
  version: 1
  session_id: string
  /** Monotonic row number within this session's JSONL file. */
  sequence: number
  at: string
  /** Tokens openwolf added during this turn. */
  injected: { tokens: number; by_source: Record<string, number> }
  /** Tokens openwolf avoided spending during this turn (estimated, net). */
  saved: { tokens: number; by_source: Record<string, number> }
  counts: { repeated_reads_blocked: number; repeated_reads_warned: number }
  /** Harness token-meter snapshot at this turn boundary (not cumulative spend). */
  measured_tokens?: number
  /** Running totals, used to compute the next turn's delta after a reload. */
  cumulative: {
    injected_tokens: number
    injected_by_source: Record<string, number>
    saved_tokens: number
    saved_by_source: Record<string, number>
    repeated_reads_blocked: number
    repeated_reads_warned: number
  }
}

function diffBySource(current: Record<string, number>, previous: Record<string, number>): Record<string, number> {
  const delta: Record<string, number> = {}
  for (const [source, value] of Object.entries(current)) {
    if (!Number.isFinite(value)) continue
    const amount = value - (previous[source] ?? 0)
    if (amount > 0) delta[source] = amount
  }
  return delta
}

/** One bug-fix record in the buglog. */
export interface BugRecord {
  id: string
  error_message: string
  fix: string
  file?: string
  at: string
}

/** One archived buglog batch recorded in the live buglog.json. */
export interface BuglogArchiveRef {
  /** Archive file path, relative to the brain root when it stays inside it. */
  file: string
  archivedAt: string
  count: number
}

/** Buglog shape. */
export interface Buglog {
  version: number
  bugs: BugRecord[]
  /** Restore pointers, newest last. */
  archives?: BuglogArchiveRef[]
}

/** Normalize a persisted buglog (object or bare array) into the canonical shape. */
export function normalizeBuglog(raw: unknown): Buglog {
  const source = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.bugs) ? raw.bugs : []
  const version = isRecord(raw) && typeof raw.version === 'number' ? raw.version : 1
  const bugs: BugRecord[] = []
  for (const item of source) {
    if (!isRecord(item)) continue
    const error = typeof item.error_message === 'string' ? item.error_message : ''
    const fix = typeof item.fix === 'string' ? item.fix : ''
    if (error === '' && fix === '') continue
    bugs.push({
      id: typeof item.id === 'string' && item.id !== ''
        ? item.id
        : `bug-${bugs.length + 1}-${Date.now().toString(36)}`,
      error_message: error,
      fix,
      ...(typeof item.file === 'string' && item.file !== '' ? { file: item.file } : {}),
      at: typeof item.at === 'string' && item.at !== '' ? item.at : new Date(0).toISOString(),
    })
  }
  const archives: BuglogArchiveRef[] = []
  if (isRecord(raw) && Array.isArray(raw.archives)) {
    for (const item of raw.archives) {
      if (!isRecord(item)) continue
      const file = typeof item.file === 'string' ? item.file : ''
      if (file === '') continue
      archives.push({
        file,
        archivedAt: typeof item.archivedAt === 'string' ? item.archivedAt : '',
        count: typeof item.count === 'number' && Number.isFinite(item.count) ? item.count : 0,
      })
    }
  }
  return { version, bugs, ...(archives.length > 0 ? { archives } : {}) }
}

/** Sensitive file names/extensions that must never enter the index or logs. */
const SENSITIVE_EXTENSIONS = new Set([
  '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.asc', '.gpg',
  '.pwd', '.secret', '.token', '.credentials',
])
const SENSITIVE_BASENAMES = new Set([
  '.npmrc', '.netrc', '.htpasswd', '.pgpass', 'id_rsa', 'id_ed25519',
  'credentials.json', 'service-account.json', 'secrets.yaml', 'secrets.yml',
])
const ENV_FILE_RE = /^\.env(\.[A-Za-z0-9_-]+)?$/
/** Template suffixes that are safe to index (they carry no real secrets). */
const ENV_TEMPLATE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist', 'default'])

function isEnvSecret(name: string): boolean {
  if (!ENV_FILE_RE.test(name)) return false
  const suffix = name.slice(4) // strip ".env"
  if (suffix === '') return true
  return !ENV_TEMPLATE_SUFFIXES.has(suffix.slice(1).toLowerCase())
}

/** True when a file basename should never be indexed or logged. */
export function isSensitiveFile(filePath: string): boolean {
  const name = basename(filePath)
  if (SENSITIVE_BASENAMES.has(name)) return true
  if (isEnvSecret(name)) return true
  const ext = name.includes('.') ? `.${name.split('.').pop() ?? ''}`.toLowerCase() : ''
  return SENSITIVE_EXTENSIONS.has(ext)
}

/** Simple token estimate: ~4 chars per token (heuristic, ±15%). */
export function estimateTokens(text: string, type: 'code' | 'prose' | 'mixed' = 'mixed'): number {
  const perToken = type === 'prose' ? 4.2 : type === 'code' ? 3.8 : 4.0
  return Math.max(1, Math.ceil(text.length / perToken))
}

/** Static size check for cerebrum.md against its configured state budget. */
export function cerebrumSizeStatus(text: string, budget: number): { tokens: number; budget: number; overBudget: boolean } {
  const tokens = estimateTokens(text, 'prose')
  return { tokens, budget, overBudget: tokens > budget }
}

/**
 * The brain for one workspace. All mutations are atomic (write tmp + rename)
 * so concurrent hook fires cannot corrupt state. Synchronous paths mirror the
 * reference behavior; I/O is async but each call is small.
 */
export class WolfBrain {
  readonly root: string
  readonly dir: string
  /** Directory holding session runtime state (multi-folder workspace override). */
  readonly sessionsDir: string
  private readonly flatSessions: boolean
  /** Total-memory brains only create the files their tools and digests consume. */
  private readonly minimal: boolean

  constructor(root: string, dirName = DEFAULT_BRAIN_DIR, options: { sessionsDir?: string; minimal?: boolean } = {}) {
    this.root = root
    this.dir = isAbsolute(dirName) ? dirName : join(root, dirName)
    this.sessionsDir = options.sessionsDir ?? join(this.dir, 'hooks')
    // An explicit sessions directory is the workspace-level `.../sessions/`
    // path: per-session files live directly inside it, without a `hooks/` or a
    // second `sessions/` nesting.
    this.flatSessions = options.sessionsDir !== undefined
    this.minimal = options.minimal === true
  }

  /** Create the brain directory and default files if missing (race-safe). */
  async ensure(): Promise<void> {
    // Only a brand-new brain directory gets the default .gitignore. Once the
    // directory exists, a user-owned (or deliberately removed) .gitignore is
    // left alone so teams can share the brain without it being re-created.
    let createdBrainDir = false
    try {
      await stat(this.dir)
    } catch {
      createdBrainDir = true
    }
    await mkdir(this.dir, { recursive: true })
    if (!this.minimal) await mkdir(this.sessionsDir, { recursive: true })
    await this.withLock(async () => {
      const markdownFiles = this.minimal
        ? ['STATUS.md', 'cerebrum.md']
        : ['STATUS.md', 'cerebrum.md', 'memory.md', 'OPENWOLF.md']
      for (const file of markdownFiles) {
        const p = join(this.dir, file)
        try {
          await stat(p)
        } catch {
          await this.writeText(p, this.defaultMarkdown(file))
        }
      }
      const jsonFiles: Array<[string, unknown]> = this.minimal
        ? [
            ['config.json', DEFAULT_CONFIG],
            ['buglog.json', { version: 1, bugs: [] }],
          ]
        : [
            ['config.json', DEFAULT_CONFIG],
            ['buglog.json', { version: 1, bugs: [] }],
            ['token-ledger.json', { version: 1, lifetime: { total_sessions: 0 }, sessions: [] }],
            ['cron-tasks.json', { version: 1, tasks: [] }],
          ]
      for (const [file, data] of jsonFiles) {
        try {
          await stat(join(this.dir, file))
        } catch {
          await this.writeJSON(join(this.dir, file), data)
        }
      }
      if (!this.minimal && createdBrainDir) {
        // Keep the lazily created brain out of git, the way upstream's init
        // generates a .gitignore. A user-owned .gitignore is never overwritten.
        try {
          await stat(join(this.dir, '.gitignore'))
        } catch {
          await this.writeText(join(this.dir, '.gitignore'), '# dsh-openwolf local runtime state — keep the brain out of git.\n*\n')
        }
      }
    })
  }

  private defaultMarkdown(file: string): string {
    if (file === 'OPENWOLF.md') {
      return `# dsh-openwolf Operating Protocol

This workspace uses the dsh-openwolf plugin for DeepSeek Harness — not the
upstream OpenWolf CLI for Claude Code / Codex / OpenCode and other agents.
It keeps a code-map second brain in \`.dshwolf/\`. Follow this protocol:

1. **Anatomy first** — before reading a whole file, consult \`.dshwolf/anatomy.md\`
   with the \`wolf_file\` tool (or \`wolf_map\` for the workspace map): description,
   token estimate, symbols with line ranges. Read large files with offset/limit.
2. **Keep STATUS current** — end each phase by updating \`.dshwolf/STATUS.md\`
   (the \`## 🚀 Next phase\` section is picked up by the session digest).
3. **Log bugs** — when you find or fix a bug, record it in
   \`.dshwolf/buglog.json\` via \`wolf_bug\` to prevent rediscovery.
4. **Learn persistently** — record preferences, conventions, and mistakes in
   \`.dshwolf/cerebrum.md\` via \`wolf_learn\`.
5. **Respect the denylist** — secrets (\`.env\`, keys, \`.npmrc\`) are never
   indexed or logged.
6. **Refresh when stale** — if the map warns it may be stale (git HEAD moved or
   old scan), run \`wolf_refresh\` before trusting it.
`
    }
    if (file === 'STATUS.md') {
      return `# STATUS\n\n## 🚀 Next phase\n\n_Describe the next phase here; the session digest picks up this section._\n\n## ✅ Done\n\n## 🧭 Notes\n`
    }
    if (file === 'cerebrum.md') {
      return `# Cerebrum\n\nLearned preferences, project conventions, and corrections.\n\n## Preferences\n\n## Conventions\n\n## Do-Not-Repeat\n\n`
    }
    return `# Memory\n\nChronological action log.\n\n| Time | Action | File(s) | Outcome | ~Tokens |\n|------|--------|---------|---------|--------|\n`
  }

  // ── config ────────────────────────────────────────────────────────────

  async readConfig(): Promise<BrainConfig> {
    return mergeConfigDefaults(await this.readJSON<unknown>(join(this.dir, 'config.json'), undefined))
  }

  async writeConfig(config: BrainConfig): Promise<void> {
    await this.writeJSON(join(this.dir, 'config.json'), config)
  }

  /**
   * The session-digest budget for an agent name.
   *
   * Precedence: a per-agent budget in the workspace config, then the
   * plugin-config value from the settings panel, then the built-in default.
   * The old `sessionDigestBudgetTokens` key in `.dshwolf/config.json` is no
   * longer read — the plugin settings are the single source for that value.
   */
  async digestBudget(agent?: string, fallback?: number): Promise<number> {
    const cfg = await this.readConfig()
    const ctx = cfg.openwolf.context
    const perAgent = agent !== undefined ? ctx.budgets?.[agent] : undefined
    if (typeof perAgent === 'number' && Number.isFinite(perAgent) && perAgent > 0) return perAgent
    if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) return fallback
    return DEFAULT_SESSION_DIGEST_BUDGET_TOKENS
  }

  /** Token budget for a state file (STATUS.md / cerebrum.md). */
  async stateBudgetTokens(file: string): Promise<number> {
    const cfg = await this.readConfig()
    const configured = cfg.openwolf.context.state_budgets?.[file]
    if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) return configured
    return DEFAULT_CONFIG.openwolf.context.state_budgets?.[file] ?? 2000
  }

  // ── STATUS / cerebrum / memory ────────────────────────────────────────

  async readText(p: string): Promise<string> {
    try {
      return await readFile(p, 'utf8')
    } catch {
      return ''
    }
  }

  private async writeText(p: string, text: string): Promise<void> {
    await mkdir(dirname(p), { recursive: true })
    // Unique temp name per call: concurrent writers never clobber each other's
    // in-flight temp before rename.
    const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, p)
  }

  private async writeJSON(p: string, data: unknown): Promise<void> {
    await this.writeText(p, `${JSON.stringify(data, null, 2)}\n`)
  }

  private async readJSON<T>(p: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(p, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  async readStatus(): Promise<string> {
    return this.readText(join(this.dir, 'STATUS.md'))
  }

  async writeStatus(markdown: string): Promise<void> {
    await this.writeText(join(this.dir, 'STATUS.md'), markdown)
  }

  async readCerebrum(): Promise<string> {
    return this.readText(join(this.dir, 'cerebrum.md'))
  }

  async appendCerebrum(section: string, entry: string): Promise<void> {
    await this.withLock(async () => {
      const text = await this.readCerebrum()
      const marker = `## ${section}`
      const line = `- ${entry.replace(/\r?\n/g, ' ')}`
      if (text.includes(marker)) {
        // Insert right after the heading's first blank line.
        const idx = text.indexOf(marker)
        const afterHeading = text.indexOf('\n', idx)
        const insertAt = text.indexOf('\n\n', afterHeading) === -1 ? text.length : text.indexOf('\n\n', afterHeading) + 2
        await this.writeText(join(this.dir, 'cerebrum.md'), `${text.slice(0, insertAt)}${line}\n${text.slice(insertAt)}`)
      } else {
        await this.writeText(join(this.dir, 'cerebrum.md'), `${text.trimEnd()}\n\n${marker}\n\n${line}\n`)
      }
    })
  }

  private memoryBuffer: string[] = []
  private lastMemoryFlush = 0

  async appendMemory(action: string, files: string[], outcome = 'ok', tokens = 0): Promise<void> {
    const now = new Date()
    const stamp = `${now.toISOString().slice(0, 10)} ${now.toTimeString().slice(0, 5)}`
    const filesCell = files.slice(0, 4).join(', ') + (files.length > 4 ? ` +${files.length - 4}` : '')
    this.memoryBuffer.push(`| ${stamp} | ${action.replace(/\|/g, '\\|')} | \`${filesCell}\` | ${outcome} | ${tokens} |\n`)
    const elapsed = Date.now() - this.lastMemoryFlush
    // Batch bursts (≥16 rows) and keep single writes durable within 2s.
    if (this.memoryBuffer.length >= 16 || elapsed >= 2000) {
      await this.flushMemory()
    }
  }

  /** Write buffered memory rows to disk (one locked append). */
  async flushMemory(): Promise<void> {
    const batch = this.memoryBuffer
    if (batch.length === 0) return
    this.memoryBuffer = []
    this.lastMemoryFlush = Date.now()
    await this.withLock(async () => {
      const path = join(this.dir, 'memory.md')
      await this.writeText(path, `${(await this.readText(path)).trimEnd()}\n${batch.join('')}`)
    })
  }

  /** Report whether stale memory rows are eligible for archiving. */
  async memoryArchiveDue(options: { days?: number; keepLatest?: number; now?: Date } = {}): Promise<{ due: boolean; rows: number; archiveable: number }> {
    const text = await this.readText(join(this.dir, 'memory.md'))
    const plan = planMemoryArchive(text, {
      days: options.days ?? 30,
      keepLatest: options.keepLatest ?? 20,
      now: options.now,
    })
    return { due: plan.archiveable > 0, rows: plan.rows, archiveable: plan.archiveable }
  }

  /**
   * Move stale memory rows into `<brain>/archive/` and leave a restore pointer.
   * The whole read-modify-write runs under the brain lock; writes are atomic.
   */
  async archiveMemory(options: { days?: number; keepLatest?: number; now?: Date } = {}): Promise<{ archived: number; kept: number; archive: string | null }> {
    const days = options.days ?? 30
    const keepLatest = options.keepLatest ?? 20
    return this.withLock(async () => {
      const memoryPath = join(this.dir, 'memory.md')
      const text = await this.readText(memoryPath)
      const plan = planMemoryArchive(text, { days, keepLatest, now: options.now })
      if (plan.archiveable === 0 || plan.nextText === null) {
        return { archived: 0, kept: plan.rows, archive: null }
      }
      const archivedAt = (options.now ?? new Date()).toISOString()
      const stamp = archivedAt.replace(/[:.]/g, '-')
      const archivePath = join(this.dir, 'archive', `memory-${stamp}.md`)
      await mkdir(dirname(archivePath), { recursive: true })
      const relativeArchive = relative(this.root, archivePath).replace(/\\/g, '/')
      const archiveRel = relativeArchive.startsWith('..') || isAbsolute(relativeArchive) ? archivePath : relativeArchive
      await this.writeText(
        archivePath,
        `# Archived memory (${plan.archiveable} rows, archived ${archivedAt})\n\n`
        + '| Time | Action | File(s) | Outcome | ~Tokens |\n'
        + '|------|--------|---------|---------|--------|\n'
        + `${plan.archivedLines.join('\n')}\n`,
      )
      const pointer = `\n<!-- archived ${plan.archiveable} older memory row(s) to ${archiveRel} on ${archivedAt} -->\n`
      await this.writeText(memoryPath, `${plan.nextText}\n${pointer}`)
      return { archived: plan.archiveable, kept: plan.rows - plan.archiveable, archive: archiveRel }
    })
  }

  /**
   * Archive older `## ✅ Done` entries when STATUS exceeds its state budget.
   * The newest `keepEntries` top-level Done entries stay live; the rest move to
   * `<brain>/archive/STATUS-<timestamp>.md` with a restore pointer. The Next
   * phase and Notes sections are left untouched.
   */
  async archiveStatus(options: { keepEntries?: number; budgetTokens?: number; now?: Date } = {}): Promise<{ archived: number; kept: number; archive: string | null }> {
    const keepEntries = Math.max(0, Math.floor(options.keepEntries ?? 10))
    return this.withLock(async () => {
      const statusPath = join(this.dir, 'STATUS.md')
      const text = await this.readText(statusPath)
      if (options.budgetTokens !== undefined && estimateTokens(text, 'prose') <= options.budgetTokens) {
        return { archived: 0, kept: 0, archive: null }
      }
      const archivedAt = (options.now ?? new Date()).toISOString()
      const stamp = archivedAt.replace(/[:.]/g, '-')
      const archivePath = join(this.dir, 'archive', `STATUS-${stamp}.md`)
      const relativeArchive = relative(this.root, archivePath).replace(/\\/g, '/')
      const archiveRel = relativeArchive.startsWith('..') || isAbsolute(relativeArchive) ? archivePath : relativeArchive
      const plan = planStatusArchive(text, { keepEntries, archiveRel, archivedAt })
      if (plan.archived === 0 || plan.nextText === null) {
        return { archived: 0, kept: plan.kept, archive: null }
      }
      await mkdir(dirname(archivePath), { recursive: true })
      await this.writeText(
        archivePath,
        `# Archived STATUS Done entries (${plan.archived} entries, archived ${archivedAt})\n\n${plan.archivedText}\n`,
      )
      await this.writeText(statusPath, plan.nextText)
      return { archived: plan.archived, kept: plan.kept, archive: archiveRel }
    })
  }

  // ── buglog ────────────────────────────────────────────────────────────

  async readBuglog(): Promise<Buglog> {
    return normalizeBuglog(await this.readJSON<unknown>(join(this.dir, 'buglog.json'), null))
  }

  async logBug(errorMessage: string, fix: string, file?: string): Promise<BugRecord> {
    return this.withLock(async () => {
      const log = await this.readBuglog()
      const record: BugRecord = {
        id: `bug-${log.bugs.length + 1}-${Date.now().toString(36)}`,
        error_message: errorMessage.slice(0, 500),
        fix: fix.slice(0, 2000),
        ...(file !== undefined ? { file } : {}),
        at: new Date().toISOString(),
      }
      log.bugs.push(record)
      await this.writeJSON(join(this.dir, 'buglog.json'), log)
      // The FTS index is derived state; drop it best-effort after the source
      // of truth changes. If removal fails (another reader holds it, or the
      // cache is unwritable), the revision check rebuilds it on the next search.
      await invalidateBuglogFts(join(this.dir, 'cache'))
      return record
    })
  }

  async searchBugs(term: string, limit = 10): Promise<BugRecord[]> {
    const log = await this.readBuglog()
    const substringSearch = (): BugRecord[] => {
      const t = term.toLowerCase()
      const hits = log.bugs.filter(
        (b) =>
          b.error_message.toLowerCase().includes(t) ||
          b.fix.toLowerCase().includes(t) ||
          (b.file ?? '').toLowerCase().includes(t),
      )
      return hits.slice(-limit).reverse()
    }
    // Empty queries and non-positive limits keep the historical behavior
    // (newest matching records). The FTS index uses relevance ranking.
    if (term === '' || limit <= 0) return substringSearch()
    try {
      const ranked = await searchBuglogFts(join(this.dir, 'cache'), log.bugs, term, limit)
      // No hits means the tokenized FTS query may have missed a substring the
      // legacy matcher still finds (short tokens, CJK, punctuation), so fall
      // back instead of returning an empty result.
      if (ranked !== null && ranked.length > 0) return ranked
    } catch {
      // FTS is an optional accelerator; never let it break search.
    }
    return substringSearch()
  }

  /** Report whether stale bug records are eligible for archiving. */
  async buglogArchiveDue(options: { days?: number; keepLatest?: number; now?: Date } = {}): Promise<{ due: boolean; total: number; archiveable: number }> {
    const log = await this.readBuglog()
    const plan = planBuglogArchive(log.bugs, {
      days: options.days ?? 90,
      keepLatest: options.keepLatest ?? 50,
      now: options.now,
    })
    return { due: plan.archived.length > 0, total: log.bugs.length, archiveable: plan.archived.length }
  }

  /**
   * Move stale bug records into `<brain>/archive/buglog-<timestamp>.json`
   * and leave a restore pointer in `buglog.json`. The FTS cache is invalidated
   * because the live buglog changed.
   */
  async archiveBuglog(options: { days?: number; keepLatest?: number; now?: Date } = {}): Promise<{ archived: number; kept: number; archive: string | null }> {
    const days = options.days ?? 90
    const keepLatest = options.keepLatest ?? 50
    return this.withLock(async () => {
      const log = await this.readBuglog()
      const plan = planBuglogArchive(log.bugs, { days, keepLatest, now: options.now })
      if (plan.archived.length === 0) return { archived: 0, kept: plan.kept.length, archive: null }
      const archivedAt = (options.now ?? new Date()).toISOString()
      const stamp = archivedAt.replace(/[:.]/g, '-')
      const archivePath = join(this.dir, 'archive', `buglog-${stamp}.json`)
      await mkdir(dirname(archivePath), { recursive: true })
      const relativeArchive = relative(this.root, archivePath).replace(/\\/g, '/')
      const archiveRel = relativeArchive.startsWith('..') || isAbsolute(relativeArchive) ? archivePath : relativeArchive
      await this.writeJSON(archivePath, { version: 1, archivedAt, bugs: plan.archived })
      const next: Buglog = {
        version: log.version,
        bugs: plan.kept,
        archives: [...(log.archives ?? []), { file: archiveRel, archivedAt, count: plan.archived.length }],
      }
      await this.writeJSON(join(this.dir, 'buglog.json'), next)
      await invalidateBuglogFts(join(this.dir, 'cache'))
      return { archived: plan.archived.length, kept: plan.kept.length, archive: archiveRel }
    })
  }

  // ── token ledger ──────────────────────────────────────────────────────

  /** Hard cap on retained ledger rows; older rows are dropped on write. */
  private static readonly LEDGER_CAP = 500

  /** Upsert a session's usage into the ledger; appends a new entry on first sight. */
  async recordSessionUsage(sessionId: string, agent: string | undefined, measured: number, at?: string): Promise<void> {
    await this.withLock(async () => {
      const ledger = await this.readJSON<Ledger>(join(this.dir, 'token-ledger.json'), DEFAULT_LEDGER)
      const existing = (ledger.sessions as Array<{ session_id: string }>).findIndex((s) => s.session_id === sessionId)
      if (existing !== -1) {
        const session = ledger.sessions[existing] as Record<string, unknown>
        session.measured_tokens = measured
        session.at = at ?? new Date().toISOString()
        if (agent !== undefined) session.agent = agent
      } else {
        ledger.lifetime.total_sessions = (ledger.lifetime.total_sessions ?? 0) + 1
        ledger.sessions.push({
          session_id: sessionId,
          ...(agent !== undefined ? { agent } : {}),
          measured_tokens: measured,
          at: at ?? new Date().toISOString(),
        })
      }
      // Cap the retained rows so a long-lived profile can't grow the ledger
      // forever. The lifetime counter keeps the true unique-session total; a
      // session_id dropped here and seen again later recounts as new (rare).
      if (ledger.sessions.length > WolfBrain.LEDGER_CAP) {
        ledger.sessions = ledger.sessions.slice(-WolfBrain.LEDGER_CAP)
      }
      // Heal ledgers written before injection-created sessions were counted:
      // the true unique total can never be below the retained row count.
      ledger.lifetime.total_sessions = Math.max(
        ledger.lifetime.total_sessions ?? 0,
        ledger.sessions.length,
      )
      await this.writeJSON(join(this.dir, 'token-ledger.json'), ledger)
    })
  }

  /** Record one injected context block by source (digest, hint, warning…). */
  async recordInjection(sessionId: string, source: string, tokens: number): Promise<void> {
    if (!Number.isFinite(tokens) || tokens <= 0) return
    const amount = Math.round(tokens)
    await this.withLock(async () => {
      const ledger = await this.readJSON<Ledger>(join(this.dir, 'token-ledger.json'), DEFAULT_LEDGER)
      if (!Array.isArray(ledger.sessions)) ledger.sessions = []
      if (ledger.lifetime === undefined) ledger.lifetime = { total_sessions: 0 }
      const id = sessionId === '' ? 'unknown' : sessionId
      let session = ledger.sessions.find((s) => s.session_id === id)
      if (session === undefined) {
        session = { session_id: id, at: new Date().toISOString() }
        ledger.sessions.push(session)
        ledger.lifetime.total_sessions = (ledger.lifetime.total_sessions ?? 0) + 1
      }
      session.injected_tokens = (session.injected_tokens ?? 0) + amount
      session.injected_by_source = { ...(session.injected_by_source ?? {}) }
      session.injected_by_source[source] = (session.injected_by_source[source] ?? 0) + amount
      session.at = new Date().toISOString()
      ledger.lifetime.injected_tokens = (ledger.lifetime.injected_tokens ?? 0) + amount
      ledger.lifetime.injected_by_source = { ...(ledger.lifetime.injected_by_source ?? {}) }
      ledger.lifetime.injected_by_source[source] = (ledger.lifetime.injected_by_source[source] ?? 0) + amount
      if (ledger.sessions.length > WolfBrain.LEDGER_CAP) {
        ledger.sessions = ledger.sessions.slice(-WolfBrain.LEDGER_CAP)
      }
      ledger.lifetime.total_sessions = Math.max(
        ledger.lifetime.total_sessions ?? 0,
        ledger.sessions.length,
      )
      await this.writeJSON(join(this.dir, 'token-ledger.json'), ledger)
    })
  }

  /** Record tokens openwolf avoided spending (duplicate-read denial, bash condensing). */
  async recordSaving(sessionId: string, source: string, tokens: number): Promise<void> {
    if (!Number.isFinite(tokens) || tokens <= 0) return
    const amount = Math.round(tokens)
    await this.withLock(async () => {
      const ledger = await this.readJSON<Ledger>(join(this.dir, 'token-ledger.json'), DEFAULT_LEDGER)
      if (!Array.isArray(ledger.sessions)) ledger.sessions = []
      if (ledger.lifetime === undefined) ledger.lifetime = { total_sessions: 0 }
      const id = sessionId === '' ? 'unknown' : sessionId
      let session = ledger.sessions.find((s) => s.session_id === id)
      if (session === undefined) {
        session = { session_id: id, at: new Date().toISOString() }
        ledger.sessions.push(session)
        ledger.lifetime.total_sessions = (ledger.lifetime.total_sessions ?? 0) + 1
      }
      session.saved_tokens = (session.saved_tokens ?? 0) + amount
      session.saved_by_source = { ...(session.saved_by_source ?? {}) }
      session.saved_by_source[source] = (session.saved_by_source[source] ?? 0) + amount
      session.at = new Date().toISOString()
      ledger.lifetime.saved_tokens = (ledger.lifetime.saved_tokens ?? 0) + amount
      ledger.lifetime.saved_by_source = { ...(ledger.lifetime.saved_by_source ?? {}) }
      ledger.lifetime.saved_by_source[source] = (ledger.lifetime.saved_by_source[source] ?? 0) + amount
      if (ledger.sessions.length > WolfBrain.LEDGER_CAP) {
        ledger.sessions = ledger.sessions.slice(-WolfBrain.LEDGER_CAP)
      }
      ledger.lifetime.total_sessions = Math.max(
        ledger.lifetime.total_sessions ?? 0,
        ledger.sessions.length,
      )
      await this.writeJSON(join(this.dir, 'token-ledger.json'), ledger)
    })
  }

  private turnLedgerFilePath(sessionId: string): string {
    const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'session'
    const hash = createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
    return join(this.dir, 'ledger', `${safe}-${hash}.jsonl`)
  }

  private async readLastTurnLedgerEntry(file: string): Promise<TurnLedgerEntry | undefined> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      return undefined
    }
    const lines = text.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]!.trim()
      if (line === '') continue
      try {
        const parsed = JSON.parse(line) as TurnLedgerEntry
        return parsed !== null && typeof parsed === 'object' ? parsed : undefined
      } catch {
        // Ignore a torn tail and look for the previous complete row.
      }
    }
    return undefined
  }

  /**
   * Append one incremental turn row to `.dshwolf/ledger/<session>.jsonl`.
   * Deltas come from the cumulative token ledger and session state, relative
   * to the last row, so a plugin reload cannot double count or drop activity.
   * Returns undefined (and writes nothing) when the turn has no activity.
   */
  async flushTurnLedger(sessionId: string, measuredTokens?: number): Promise<TurnLedgerEntry | undefined> {
    const id = sessionId === '' ? 'unknown' : sessionId
    return this.withLock(async () => {
      const ledger = await this.readLedger()
      const row = ledger.sessions.find((s) => s.session_id === id)
      const session = await this.readSession(id)
      const file = this.turnLedgerFilePath(id)
      const previous = await this.readLastTurnLedgerEntry(file)
      const prev = previous?.cumulative

      const sum = (map: Record<string, number> | undefined): number =>
        Object.values(map ?? {}).reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0)

      const currentInjectedBySource = row?.injected_by_source ?? {}
      const currentInjected = row?.injected_tokens ?? sum(currentInjectedBySource)
      const previousInjected = prev?.injected_tokens ?? 0
      const injectedBaseline = currentInjected >= previousInjected ? (prev?.injected_by_source ?? {}) : {}
      const injectedDeltaBySource = diffBySource(currentInjectedBySource, injectedBaseline)
      let injectedDelta = sum(injectedDeltaBySource)
      if (injectedDelta === 0 && currentInjected > previousInjected) {
        injectedDelta = currentInjected - previousInjected
        if (injectedDelta > 0) injectedDeltaBySource.unknown = injectedDelta
      }

      const currentSavedBySource = row?.saved_by_source ?? {}
      const currentSaved = row?.saved_tokens ?? sum(currentSavedBySource)
      const previousSaved = prev?.saved_tokens ?? 0
      const savedBaseline = currentSaved >= previousSaved ? (prev?.saved_by_source ?? {}) : {}
      const savedDeltaBySource = diffBySource(currentSavedBySource, savedBaseline)
      let savedDelta = sum(savedDeltaBySource)
      if (savedDelta === 0 && currentSaved > previousSaved) {
        savedDelta = currentSaved - previousSaved
        if (savedDelta > 0) savedDeltaBySource.unknown = savedDelta
      }

      const previousBlocked = prev?.repeated_reads_blocked ?? 0
      const previousWarned = prev?.repeated_reads_warned ?? 0
      const blockedDelta = session.repeated_reads_blocked >= previousBlocked
        ? session.repeated_reads_blocked - previousBlocked
        : session.repeated_reads_blocked
      const warnedDelta = session.repeated_reads_warned >= previousWarned
        ? session.repeated_reads_warned - previousWarned
        : session.repeated_reads_warned

      const hasActivity = injectedDelta > 0 || savedDelta > 0 || blockedDelta > 0 || warnedDelta > 0
      if (!hasActivity) return undefined

      const measured = measuredTokens ?? row?.measured_tokens
      const entry: TurnLedgerEntry = {
        version: 1,
        session_id: id,
        sequence: (previous?.sequence ?? 0) + 1,
        at: new Date().toISOString(),
        injected: { tokens: injectedDelta, by_source: injectedDeltaBySource },
        saved: { tokens: savedDelta, by_source: savedDeltaBySource },
        counts: {
          repeated_reads_blocked: blockedDelta,
          repeated_reads_warned: warnedDelta,
        },
        ...(measured !== undefined ? { measured_tokens: measured } : {}),
        cumulative: {
          injected_tokens: currentInjected,
          injected_by_source: currentInjectedBySource,
          saved_tokens: currentSaved,
          saved_by_source: currentSavedBySource,
          repeated_reads_blocked: session.repeated_reads_blocked,
          repeated_reads_warned: session.repeated_reads_warned,
        },
      }
      await mkdir(dirname(file), { recursive: true })
      await appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8')
      return entry
    })
  }

  async readLedger(): Promise<Ledger> {
    return this.readJSON<Ledger>(join(this.dir, 'token-ledger.json'), DEFAULT_LEDGER)
  }

  // ── cron tasks ────────────────────────────────────────────────────────

  async readCronTasks(): Promise<CronTask[]> {
    const doc = await this.readJSON<{ version: number; tasks: CronTask[] }>(join(this.dir, 'cron-tasks.json'), { version: 1, tasks: [] })
    return doc.tasks
  }

  async writeCronTasks(tasks: CronTask[]): Promise<void> {
    await this.withLock(async () => {
      await this.writeJSON(join(this.dir, 'cron-tasks.json'), { version: 1, tasks })
    })
  }

  /** Add or replace a task by id. */
  async upsertCronTask(task: CronTask): Promise<void> {
    const tasks = await this.readCronTasks()
    const idx = tasks.findIndex((t) => t.id === task.id)
    if (idx === -1) tasks.push(task)
    else tasks[idx] = task
    await this.writeCronTasks(tasks)
  }

  async removeCronTask(id: string): Promise<boolean> {
    const tasks = await this.readCronTasks()
    const next = tasks.filter((t) => t.id !== id)
    if (next.length === tasks.length) return false
    await this.writeCronTasks(next)
    return true
  }

  /** Record a task run outcome (last_run + status), bounded history. */
  async recordCronRun(id: string, status: 'ok' | 'error', detail?: string): Promise<void> {
    const tasks = await this.readCronTasks()
    const task = tasks.find((t) => t.id === id)
    if (task === undefined) return
    task.last_run = new Date().toISOString()
    task.last_status = status
    if (detail !== undefined) task.last_detail = detail.slice(0, 300)
    await this.writeCronTasks(tasks)
  }

  // ── anatomy.md (human-readable index view) ────────────────────────────

  /** Render the map as the human-readable `.dshwolf/anatomy.md` view. */
  renderAnatomy(map: CodeMap): string {
    const lines = [
      '# Anatomy (auto-generated by dsh-openwolf)',
      '',
      `Files: ${map.totalFiles} tracked · ${map.totalLines} lines · scanned ${new Date(map.scannedAt).toISOString()}`,
      '',
    ]
    if ((map.scopes ?? []).length > 0) {
      lines.push(`Nested scopes excluded: ${map.scopes!.map((scope) => `${scope.path} (${scope.marker})`).join(', ')}`)
      lines.push('')
    }
    for (const file of map.files) {
      const sym = (file.symbolLines ?? [])
        .slice(0, 5)
        .map((s) => `${s.name} L${s.line}${s.endLine !== undefined && s.endLine !== s.line ? `-${s.endLine}` : ''} ~${s.tokens ?? '?'} tok`)
        .join(', ')
      const line = `- \`${file.path}\` (~${file.tokens} tok) — ${file.summary || '[no summary]'}`
      lines.push(sym === '' ? line : `${line}\n  symbols: ${sym}`)
    }
    return `${lines.join('\n')}\n`
  }

  /**
   * Sync `.dshwolf/anatomy.md` to the current map. If a human edited the file
   * since the last write, the update is absorbed additively (new index
   * appended below) instead of clobbering their edits.
   */
  async syncAnatomy(map: CodeMap): Promise<{ path: string; changed: boolean; absorbed: boolean }> {
    const p = join(this.dir, 'anatomy.md')
    const fresh = this.renderAnatomy(map)
    const freshHash = sha256(fresh)
    return this.withLock(async () => {
      const state = await this.readJSON<{ hash?: string }>(join(this.dir, 'hooks/_anatomy-hash.json'), {})
      let existing = ''
      try {
        existing = await readFile(p, 'utf8')
      } catch {
        // missing file: create
      }
      const existingHash = sha256(existing)
      if (existingHash === freshHash) return { path: p, changed: false, absorbed: false }
      let next = fresh
      let absorbed = false
      if (existing !== '' && existingHash !== state.hash && state.hash !== undefined) {
        // Human edit detected: keep their content, append the fresh index.
        next = `${existing.trimEnd()}\n\n## Auto-generated index (updated)\n\n${fresh}`
        absorbed = true
      }
      await this.writeText(p, next)
      await this.writeJSON(join(this.dir, 'hooks/_anatomy-hash.json'), { hash: sha256(next) })
      return { path: p, changed: true, absorbed }
    })
  }

  // ── durable anatomy index (B1) ────────────────────────────────────────

  /**
   * Persist the per-file anatomy index (`.dshwolf/anatomy-index.json`) so a
   * restarted process can refresh incrementally instead of rescanning.
   */
  async writeAnatomyIndex(map: CodeMap): Promise<void> {
    await this.withLock(async () => {
      const files = map.files.map((f) => ({
        path: f.path, size: f.size, lines: f.lines, lang: f.lang, tokens: f.tokens,
        mtimeMs: f.mtimeMs ?? 0, skipped: f.skipped, summary: f.summary,
        symbols: f.symbols,
        ...(f.symbolLines !== undefined ? { symbolLines: f.symbolLines } : {}),
        ...(f.hash !== undefined ? { hash: f.hash } : {}),
        ...(f.imports !== undefined ? { imports: f.imports } : {}),
        ...(f.importSpecifiers !== undefined ? { importSpecifiers: f.importSpecifiers } : {}),
      }))
      await this.writeJSON(join(this.dir, 'anatomy-index.json'), {
        version: 1,
        scannedAt: map.scannedAt,
        totalFiles: map.totalFiles,
        totalLines: map.totalLines,
        dirs: map.dirs,
        files,
        scopes: map.scopes ?? [],
        rootHash: contentRootHash(files),
      })
    })
  }

  async readAnatomyIndex(): Promise<{
    scannedAt: number
    totalFiles: number
    totalLines: number
    dirs: CodeMap['dirs']
    files: CodeMap['files']
    scopes?: ScopeBoundary[]
    rootHash?: string
  } | null> {
    const doc = await this.readJSON<{
      version: number; scannedAt: number; totalFiles: number; totalLines: number;
      dirs: CodeMap['dirs']; files: CodeMap['files']; scopes?: ScopeBoundary[]; rootHash?: string
    }>(join(this.dir, 'anatomy-index.json'), {
      version: 0, scannedAt: 0, totalFiles: 0, totalLines: 0, dirs: [], files: [],
    })
    return doc.version === 1 ? doc : null
  }

  // ── session + scan state ──────────────────────────────────────────────

  private sessionFilePath(sessionId: string): string {
    if (sessionId === '') return join(this.sessionsDir, '_session.json')
    const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'session'
    const hash = createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
    const dir = this.flatSessions ? this.sessionsDir : join(this.sessionsDir, 'sessions')
    return join(dir, `${safe}-${hash}.json`)
  }

  private emptySession(sessionId: string): SessionState {
    return {
      session_id: sessionId, started: '', files_read: {}, files_written: [], edit_counts: {},
      anatomy_hits: 0, anatomy_misses: 0, repeated_reads_warned: 0, repeated_reads_blocked: 0,
      cerebrum_warnings: 0, state_budget_warned: {},
    }
  }

  private normalizeSession(raw: unknown, sessionId: string): SessionState {
    const base = this.emptySession(sessionId)
    if (!isRecord(raw)) return base
    const files_read: SessionState['files_read'] = {}
    if (isRecord(raw.files_read)) {
      for (const [path, rec] of Object.entries(raw.files_read)) {
        if (!isRecord(rec)) continue
        const item: SessionState['files_read'][string] = {
          count: typeof rec.count === 'number' ? rec.count : 1,
          tokens: typeof rec.tokens === 'number' ? rec.tokens : 0,
          first_read: typeof rec.first_read === 'string' ? rec.first_read : '',
        }
        if (typeof rec.full === 'boolean') item.full = rec.full
        if (typeof rec.spillId === 'string' && /^sha256:[a-f0-9]{64}$/.test(rec.spillId)) item.spillId = rec.spillId
        if (typeof rec.ranged === 'number') item.ranged = rec.ranged
        if (typeof rec.mtimeMs === 'number') item.mtimeMs = rec.mtimeMs
        files_read[path] = item
      }
    }
    const files_written: SessionState['files_written'] = []
    if (Array.isArray(raw.files_written)) {
      for (const item of raw.files_written) {
        if (!isRecord(item) || typeof item.file !== 'string') continue
        files_written.push({ file: item.file, at: typeof item.at === 'string' ? item.at : '' })
      }
    }
    const edit_counts: SessionState['edit_counts'] = {}
    if (isRecord(raw.edit_counts)) {
      for (const [file, count] of Object.entries(raw.edit_counts)) {
        if (typeof count === 'number') edit_counts[file] = count
      }
    }
    const state_budget_warned: Record<string, boolean> = {}
    if (isRecord(raw.state_budget_warned)) {
      for (const [file, warned] of Object.entries(raw.state_budget_warned)) {
        if (warned === true) state_budget_warned[file] = true
      }
    }
    const num = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : fallback
    return {
      session_id: typeof raw.session_id === 'string' && raw.session_id !== '' ? raw.session_id : base.session_id,
      started: typeof raw.started === 'string' ? raw.started : base.started,
      files_read,
      files_written,
      edit_counts,
      anatomy_hits: num(raw.anatomy_hits, 0),
      anatomy_misses: num(raw.anatomy_misses, 0),
      repeated_reads_warned: num(raw.repeated_reads_warned, 0),
      repeated_reads_blocked: num(raw.repeated_reads_blocked, 0),
      cerebrum_warnings: num(raw.cerebrum_warnings, 0),
      state_budget_warned,
    }
  }

  async readSession(sessionId = ''): Promise<SessionState> {
    const raw = await this.readJSON<unknown>(this.sessionFilePath(sessionId), null)
    const state = this.normalizeSession(raw, sessionId)
    if (sessionId !== '' && raw === null) {
      // Compatibility: the legacy shared file may already belong to this exact
      // session. Never adopt a legacy file that names a different session.
      const legacy = this.normalizeSession(
        await this.readJSON<unknown>(join(this.sessionsDir, '_session.json'), null),
        '',
      )
      if (legacy.session_id === sessionId) return legacy
    }
    return state
  }

  private async writeSessionFile(state: SessionState): Promise<void> {
    // Session-state pruning: a long-lived session must not grow the file
    // forever. Drop read-tracking entries whose first read is older than 24h
    // (repeated-read warnings only care about the recent window anyway) and
    // cap the written-files log at the most recent 500 entries.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    const files_read: SessionState['files_read'] = {}
    for (const [file, rec] of Object.entries(state.files_read)) {
      const at = new Date(rec.first_read).getTime()
      if (!Number.isNaN(at) && at >= cutoff) files_read[file] = rec
    }
    const files_written = state.files_written.slice(-500)
    const edit_counts: SessionState['edit_counts'] = {}
    for (const [file, count] of Object.entries(state.edit_counts)) {
      if (files_read[file] !== undefined || files_written.some((w) => w.file === file)) {
        edit_counts[file] = count
      }
    }
    await this.writeJSON(this.sessionFilePath(state.session_id), {
      ...state,
      files_read,
      files_written,
      edit_counts,
    })
  }

  async writeSession(state: SessionState): Promise<void> {
    await this.withLock(() => this.writeSessionFile(state))
  }

  /**
   * Atomically read-modify-write one session's state under the cross-process
   * brain lock, so concurrent hooks in the same or different sessions cannot
   * lose each other's updates.
   */
  async updateSession<T>(sessionId: string, mutate: (state: SessionState) => T | Promise<T>): Promise<T> {
    return this.withLock(async () => {
      const state = await this.readSession(sessionId)
      state.session_id = sessionId
      const result = await mutate(state)
      await this.writeSessionFile(state)
      return result
    })
  }

  async readScanState(): Promise<ScanState> {
    return this.readJSON<ScanState>(join(this.dir, 'hooks/_scan-state.json'), {})
  }

  async writeScanState(state: ScanState): Promise<void> {
    await this.writeJSON(join(this.dir, 'hooks/_scan-state.json'), state)
  }

  /** Persist a lightweight file manifest (CLI `scan --check` baseline). */
  async writeScanManifest(entries: Array<{ path: string; size: number; mtimeMs: number }>): Promise<void> {
    await this.withLock(async () => {
      await this.writeJSON(join(this.dir, 'hooks/_scan-manifest.json'), {
        version: 1,
        at: new Date().toISOString(),
        files: entries,
      })
    })
  }

  async readScanManifest(): Promise<{ at?: string; files: Array<{ path: string; size: number; mtimeMs: number }> }> {
    return this.readJSON(join(this.dir, 'hooks/_scan-manifest.json'), { files: [] })
  }

  async snapshotPrecompact(session: SessionState, trigger: string): Promise<void> {
    await this.writeJSON(join(this.sessionsDir, '_precompact-snapshot.json'), {
      at: new Date().toISOString(),
      trigger,
      session,
    })
  }

  /** Clean stale `.tmp` files left by interrupted atomic writes. */
  async cleanTmpFiles(): Promise<void> {
    try {
      for (const entry of await readdir(this.dir, { recursive: true })) {
        if (typeof entry === 'string' && entry.endsWith('.tmp')) {
          await unlink(join(this.dir, entry)).catch(() => {})
        }
      }
    } catch {
      // no-op
    }
    // Per-session state files are machine-local runtime data: garbage-collect
    // ones that have not been touched for a week.
    try {
      const sessionsDir = this.flatSessions ? this.sessionsDir : join(this.sessionsDir, 'sessions')
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
      for (const entry of await readdir(sessionsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const p = join(sessionsDir, entry.name)
        try {
          const st = await stat(p)
          if (st.mtimeMs < cutoff) await unlink(p).catch(() => {})
        } catch {
          // vanished or unreadable: leave it
        }
      }
    } catch {
      // no sessions directory yet
    }
  }

  // ── cross-process lock ────────────────────────────────────────────────

  private static readonly LOCK_FILE = '.lock'
  private static readonly LOCK_STALE_MS = 10_000
  private static readonly LOCK_RETRY_MS = 25
  private static readonly LOCK_TIMEOUT_MS = 5_000

  /**
   * Run `fn` under a cross-process exclusive lock (`.dshwolf/.lock`, exclusive
   * create + retry + stale-lock steal). Protects read-modify-write races
   * between concurrent hook fires or separate harness processes.
   */
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const lockPath = join(this.dir, WolfBrain.LOCK_FILE)
    const started = Date.now()
    for (;;) {
      try {
        await mkdir(lockPath)
        break
      } catch {
        // Lock held; steal when stale.
        try {
          const st = await stat(lockPath)
          if (Date.now() - st.mtimeMs > WolfBrain.LOCK_STALE_MS) {
            await rm(lockPath, { recursive: true, force: true })
            continue
          }
        } catch {
          // Lock vanished; retry acquisition.
        }
        if (Date.now() - started > WolfBrain.LOCK_TIMEOUT_MS) {
          throw new Error(`[dsh-openwolf] could not acquire brain lock ${lockPath}`)
        }
        await new Promise((resolve) => setTimeout(resolve, WolfBrain.LOCK_RETRY_MS))
      }
    }
    try {
      return await fn()
    } finally {
      await rm(lockPath, { recursive: true, force: true }).catch(() => {})
    }
  }
}

/** A memory-archive plan computed from the current memory.md text. */
export interface MemoryArchivePlan {
  /** Total memory rows found. */
  rows: number
  /** Rows eligible for archiving. */
  archiveable: number
  /** Archived row lines (original text). */
  archivedLines: string[]
  /** memory.md content without the archived rows, or null when nothing is archived. */
  nextText: string | null
}

/**
 * Plan which memory rows to archive (pure; no I/O).
 *
 * Rows are the `| YYYY-MM-DD HH:MM | ... |` table lines. The latest
 * `keepLatest` rows are always preserved; among the rest, rows older than
 * `days` are archived. Timestamps are interpreted in local time, matching the
 * rows the action log writes.
 */
export function planMemoryArchive(
  text: string,
  options: { days: number; keepLatest: number; now?: Date },
): MemoryArchivePlan {
  const now = options.now ?? new Date()
  const keepLatest = Math.max(0, Math.floor(options.keepLatest))
  const lines = text.split(/\r?\n/)
  const rows = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /^\|\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*\|/.test(line))
  const cutoff = now.getTime() - options.days * 24 * 60 * 60 * 1000
  const archiveIndexes = new Set<number>()
  for (let i = 0; i < Math.max(0, rows.length - keepLatest); i++) {
    const row = rows[i]!
    const match = row.line.match(/^\|\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*\|/)
    if (match === null) continue
    const at = new Date(`${match[1]}T${match[2]}:00`).getTime()
    if (Number.isFinite(at) && at < cutoff) archiveIndexes.add(row.index)
  }
  if (archiveIndexes.size === 0) {
    return { rows: rows.length, archiveable: 0, archivedLines: [], nextText: null }
  }
  const archivedLines = rows.filter((row) => archiveIndexes.has(row.index)).map((row) => row.line)
  const nextText = lines.filter((_, index) => !archiveIndexes.has(index)).join('\n').trimEnd()
  return { rows: rows.length, archiveable: archivedLines.length, archivedLines, nextText }
}

/** A STATUS archive plan computed from the current STATUS.md text. */
export interface StatusArchivePlan {
  /** Number of older Done entries archived. */
  archived: number
  /** Number of newest Done entries kept live. */
  kept: number
  /** Archived Done entries, separated by blank lines. */
  archivedText: string
  /** Rewritten STATUS.md, or null when nothing is archived. */
  nextText: string | null
}

/**
 * Plan archiving of older `## ✅ Done` entries (pure; no I/O).
 *
 * Done entries are top-level bullets and are newest-first; the newest
 * `keepEntries` stay live and the rest are archived. The Next phase and Notes
 * sections are not touched.
 */
export function planStatusArchive(
  text: string,
  options: { keepEntries: number; archiveRel: string; archivedAt: string },
): StatusArchivePlan {
  const keepEntries = Math.max(0, Math.floor(options.keepEntries))
  const lines = text.split(/\r?\n/)
  const headingIndex = lines.findIndex((line) => /^## ✅ Done\s*$/.test(line))
  if (headingIndex === -1) return { archived: 0, kept: 0, archivedText: '', nextText: null }
  let sectionEnd = lines.length
  for (let i = headingIndex + 1; i < lines.length; i++) {
    if (lines[i]!.startsWith('## ')) {
      sectionEnd = i
      break
    }
  }
  const body = lines.slice(headingIndex + 1, sectionEnd)
  const starts: number[] = []
  for (let i = 0; i < body.length; i++) {
    if (/^[-*] /.test(body[i]!)) starts.push(i)
  }
  if (starts.length <= keepEntries) {
    return { archived: 0, kept: starts.length, archivedText: '', nextText: null }
  }
  const archivedStarts = starts.slice(keepEntries)
  const archivedEntries = archivedStarts.map((start, index) => {
    const end = index + 1 < archivedStarts.length ? archivedStarts[index + 1]! : body.length
    return body.slice(start, end).join('\n').trimEnd()
  })
  const archivedText = archivedEntries.join('\n\n')
  const cut = archivedStarts[0]!
  const keptBody = body.slice(0, cut)
  while (keptBody.length > 0 && keptBody[keptBody.length - 1]!.trim() === '') keptBody.pop()
  const archivedCount = archivedStarts.length
  const pointer = `<!-- archived ${archivedCount} older Done entr${archivedCount === 1 ? 'y' : 'ies'} to ${options.archiveRel} on ${options.archivedAt} -->`
  const nextText = [
    ...lines.slice(0, headingIndex + 1),
    ...keptBody,
    '',
    pointer,
    '',
    ...lines.slice(sectionEnd),
  ].join('\n')
  return { archived: archivedCount, kept: keepEntries, archivedText, nextText }
}

/** The kept/archived split computed from a buglog. */
export interface BuglogArchivePlan {
  kept: BugRecord[]
  archived: BugRecord[]
}

/**
 * Plan which bug records to archive (pure; no I/O).
 *
 * The newest `keepLatest` records always stay; among the rest, records older
 * than `days` are archived. Timestamps come from each record's ISO `at` field.
 */
export function planBuglogArchive(
  bugs: readonly BugRecord[],
  options: { days: number; keepLatest: number; now?: Date },
): BuglogArchivePlan {
  const now = options.now ?? new Date()
  const keepLatest = Math.max(0, Math.floor(options.keepLatest))
  const cutoff = now.getTime() - options.days * 24 * 60 * 60 * 1000
  const keepFrom = Math.max(0, bugs.length - keepLatest)
  const kept: BugRecord[] = []
  const archived: BugRecord[] = []
  for (let i = 0; i < bugs.length; i++) {
    const bug = bugs[i]!
    const at = new Date(bug.at).getTime()
    if (i >= keepFrom || !Number.isFinite(at) || at >= cutoff) kept.push(bug)
    else archived.push(bug)
  }
  return { kept, archived }
}

/** SHA-256 hex of a string (content identity for anatomy absorption). */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}
