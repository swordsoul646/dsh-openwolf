#!/usr/bin/env node
/**
 * dsh-openwolf companion CLI — `dshwolf scan | scan --check | status | report
 * [dir]` (aliased as `wolf` for backward compatibility). Works without a
 * running harness by reusing the library (scanner/brain/render/digest).
 * Importable for tests: `main(argv, io)`.
 */
import { WolfBrain, DEFAULT_SESSION_DIGEST_BUDGET_TOKENS, DEFAULT_RESCAN_INTERVAL_HOURS, cerebrumSizeStatus } from '../lib/brain.js'
import { scanCodebase, mergePartialMap, refreshMapFromIndex, DEFAULT_IGNORE_PATTERNS } from '../lib/scanner.js'
import { findEntries, buildFocusedMap } from '../lib/query.js'
import { currentGitHead, anatomyStaleReason } from '../lib/digest.js'
import { listBackups, restoreBrain } from '../lib/backup.js'
import { importOpenWolf } from '../lib/import-openwolf.js'
import { exportOpenWolf } from '../lib/export-openwolf.js'
import { stat, realpath } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Identity of this package, read once from its own manifest. */
const OWN_MANIFEST = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const PACKAGE_NAME = OWN_MANIFEST.name
const PACKAGE_VERSION = OWN_MANIFEST.version

/** CLI-default scan options (mirror the plugin defaults). */
function scanOptions() {
  return {
    maxFiles: 4000,
    maxFileBytes: 65536,
    symbols: true,
    symbolBackend: 'auto',
    symbolThresholdTokens: 500,
    hidden: false,
    extraIgnore: [...DEFAULT_IGNORE_PATTERNS, 'AGENTS.md', '.dshwolf'],
    useGitignore: true,
    sortBy: 'path',
  }
}

/** Scan once and merge a partial result with the durable index (no data loss). */
async function scanWithDurableMerge(brain, dir) {
  const scanned = await scanCodebase(dir, scanOptions())
  const partial = scanned.truncated || scanned.skippedFiles > 0
  if (partial) {
    const existing = await brain.readAnatomyIndex()
    if (existing !== null && existing.files.length > 0) {
      return {
        map: mergePartialMap(scanned, existing, (scanned.scopes ?? []).map((scope) => scope.path)),
        partial: true,
      }
    }
  }
  return { map: scanned, partial }
}

/** Durable-index files for read-only queries; fall back to an in-memory scan. */
async function indexFilesForQuery(dir) {
  const brain = new WolfBrain(dir, '.dshwolf')
  const index = await brain.readAnatomyIndex()
  if (index !== null && index.files.length > 0) return index.files
  const { map } = await scanWithDurableMerge(brain, dir)
  return map.files
}

/**
 * Resolve the target directory: `--dir=` flag wins, else the LAST non-flag arg.
 * @param argv - subcommand arguments.
 * @param cwd - base directory used for relative paths (the CLI's effective cwd).
 */
function resolveDir(argv, cwd = process.cwd()) {
  const flagged = argv.find((a) => a.startsWith('--dir='))
  if (flagged !== undefined) return resolve(cwd, flagged.slice(6))
  const positional = argv.filter((a) => !a.startsWith('-'))
  const last = positional.at(-1)
  return last !== undefined ? resolve(cwd, last) : cwd
}

/**
 * Require an existing directory for a workspace command.
 *
 * No CLI command creates workspace directories. A mistyped or chat-forwarded
 * positional (for example a `/wolf-cli status ...` sentence) must fail instead
 * of creating a stray directory with a default `.dshwolf/` inside it.
 */
async function requireExistingDir(dir, io) {
  let info
  try {
    info = await stat(dir)
  } catch {
    io.err(`directory not found: ${dir}`)
    return false
  }
  if (!info.isDirectory()) {
    io.err(`not a directory: ${dir}`)
    return false
  }
  return true
}

/** Commands whose top-level `[dir]` argument must already exist. */
const EXISTING_DIR_COMMANDS = new Set([
  'scan', 'import-openwolf', 'export-openwolf', 'status', 'report', 'bench', 'backups',
])

/** Read `--name=value` or `--name value` (OpenWolf-style). */
function flagValue(rest, name, fallback) {
  const eq = rest.find((a) => a.startsWith(`--${name}=`))
  if (eq !== undefined) return eq.slice(name.length + 3)
  const idx = rest.indexOf(`--${name}`)
  if (idx !== -1 && rest[idx + 1] !== undefined && !rest[idx + 1].startsWith('-')) return rest[idx + 1]
  return fallback
}

const USAGE = `usage: dshwolf <command> [args]

  dsh-openwolf companion CLI for DeepSeek Harness — not the upstream OpenWolf CLI
  (the one for Claude Code / Codex / OpenCode and other external agents).

  Brain lifecycle
    dshwolf scan [dir]            rescan + pin state + render anatomy.md
    dshwolf scan --check [dir]    verify index vs filesystem (CI-friendly; exit 1 on drift)
    dshwolf status [dir]          brain health: config, scan state, ledger, memory/buglog
    dshwolf report [dir]          token ledger summary
    dshwolf usage report [--json] recorded token usage grouped by agent
    dshwolf bench [dir]           local index benchmark (scan + incremental refresh)
    dshwolf find <query>          find indexed symbols/files (--file <path>, --limit=N, --dir=<dir>)
    dshwolf map [--focus=<terms>] [--budget=N]  focused project overview
    dshwolf import-openwolf [dir] merge an existing OpenWolf .wolf/ brain into .dshwolf/
                                  (--from=<dir>, --dry-run, --no-backup, --status=auto|keep|overwrite|skip)
    dshwolf export-openwolf [dir] write cerebrum/buglog/STATUS back to .wolf/
                                  (--dry-run, --no-backup, --status=auto|keep|overwrite)

  Memory & bugs
    dshwolf bug search <term>     search the buglog
    dshwolf bug archive [--days=N] [--keep=N] [dir]  archive old buglog records with a restore pointer
    dshwolf memory archive [--days=N] [--keep=N] [dir]  archive old memory rows with a restore pointer
    dshwolf memory add <section> <entry> [dir]  record a cerebrum entry manually
    dshwolf memory bug <error> <fix> [--file=<path>] [dir]  record a bug manually

  Backups
    dshwolf backups [dir]         list timestamped .dshwolf backups
    dshwolf restore [dir] [tag]   restore .dshwolf from a backup (newest by default)

  Wire the plugin with DSH itself: dsh plugin --profile <name> add ${PACKAGE_NAME}

Options:
  -h, --help                      show this help
  -v, --version                   print version

Run \`dshwolf <command> --help\` for subcommand help (e.g. \`dshwolf memory --help\`).`

const HELP_USAGE = `usage: dshwolf usage report [--json] [--dir=<dir>]

  Show recorded provider/usage counters from .dshwolf/token-ledger.json,
  grouped by agent/model where recorded. Content-size estimates remain separate.`

const HELP_MEMORY = `usage:
  dshwolf memory archive [--days=N] [--keep=N] [--json] [dir]
  dshwolf memory add <section> <entry> [dir]
  dshwolf memory bug <error> <fix> [--file=<path>] [dir]

  archive  Move memory.md table rows older than N days (default 30) into
           .dshwolf/archive/memory-<timestamp>.md, always keeping the latest
           M rows (default 20). The live memory.md keeps a pointer to the archive.
  add      Append a line to cerebrum.md under <section> (manual write path).
  bug      Append a record to buglog.json (manual write path).`

const HELP_BENCH = `usage: dshwolf bench [dir] [--json]

  Run a local, zero-model-cost benchmark: a full workspace scan followed by an
  incremental refresh from that baseline. Reports scan time, refresh time,
  reused/analyzed file counts and estimated map tokens. This is not the paid
  model-backed A/B task benchmark.`

const HELP_FIND = `usage: dshwolf find <query> [--file <path>] [--limit=N] [--dir=<dir>]

  Search the durable index (or an in-memory scan when no index exists) by
  path, symbol and summary, boosted by import-graph importance.

    --file <path>   show one file's summary, imports and symbol line ranges
    --limit=N       cap results (default 20)
    --dir=<dir>     workspace root (default: current directory)`

const HELP_MAP = `usage: dshwolf map [--focus=<terms>] [--budget=N] [--dir=<dir>]

  Show a focused, token-budgeted overview ranked by import-graph PageRank and
  optional focus terms (default budget: 800 tokens).`

const HELP_BUG = `usage: dshwolf bug search <term>
       dshwolf bug archive [--days=N] [--keep=N] [--json] [dir]

  search   Search .dshwolf/buglog.json for matching entries (prevents re-debugging
           already-fixed issues). Use --dir= for a specific workspace.
  archive  Move bug records older than N days (default 90) into
           .dshwolf/archive/buglog-<timestamp>.json, always keeping the latest
           M records (default 50). The live buglog.json keeps a restore pointer.`

const HELP_IMPORT = `usage: dshwolf import-openwolf [dir]

  Merge an existing OpenWolf brain (.wolf/) into this workspace's
  dsh-openwolf brain (.dshwolf/). Additive and idempotent: existing
  dsh-openwolf data is never overwritten.

    cerebrum.md  — sections merged, duplicate entries skipped
    memory.md    — table rows appended, duplicates skipped
    buglog.json  — records deduped by error_message + file
    STATUS.md    — auto: imported only when the target is still the template

  Options:
    --from=<dir>    source brain directory (default: <dir>/.wolf)
    --dry-run       preview the merge without writing anything
    --no-backup     skip the timestamped .dshwolf backup before merging
    --status=<mode> auto (default) | keep | overwrite | skip`

const HELP_EXPORT = `usage: dshwolf export-openwolf [dir] [--dry-run] [--no-backup] [--status=auto|keep|overwrite]

  Write settled memory from .dshwolf/ back into an OpenWolf brain (.wolf/):
  pure static file I/O, no model involved.

    cerebrum.md  — sections merged, duplicate entries skipped (created when absent)
    buglog.json  — records deduped by error_message + file (created when absent)
    STATUS.md    — auto (default): written when .wolf is absent/empty or the
                   .dshwolf copy is newer; keep/overwrite override

  Only these three files are written; .wolf/memory.md, anatomy*, config and
  runtime data are untouched. When .wolf/ exists it is backed up to
  .wolf-backups/<timestamp>/ before the first change. If .wolf/OPENWOLF.md
  exists, a managed block (<!-- dsh-openwolf:start --> ... <!-- dsh-openwolf:end -->)
  pointing at .dshwolf/ is inserted or refreshed.

  Options:
    --dry-run        preview the merge without writing anything
    --no-backup      skip the .wolf-backups backup before writing
    --status=<mode>  auto (default) | keep | overwrite`

/** Rescan one workspace and persist its state, manifest, anatomy and index. */
async function scanWorkspace(dir) {
  const brain = new WolfBrain(dir, '.dshwolf')
  await brain.ensure()
  const { map, partial } = await scanWithDurableMerge(brain, dir)
  await brain.writeScanState({
    last_scanned: new Date().toISOString(),
    git_head: (await currentGitHead(dir)) ?? undefined,
    total_files: map.totalFiles,
    total_lines: map.totalLines,
    ...(partial ? { partial: true } : {}),
    scopes: map.scopes ?? [],
  })
  await brain.writeScanManifest(map.files.map((f) => ({ path: f.path, size: f.size, mtimeMs: f.mtimeMs ?? 0 })))
  await brain.syncAnatomy(map)
  await brain.writeAnatomyIndex(map)
  return { detail: `${map.totalFiles} files` }
}

function flag(rest, name, fallback) {
  const hit = rest.find((a) => a.startsWith(`--${name}=`))
  return hit !== undefined ? hit.slice(name.length + 3) : fallback
}

/**
 * Run the CLI. Returns the process exit code.
 * @param argv - CLI arguments (without the program name).
 * @param io - output sinks; defaults to the console.
 * @param options - `cwd` overrides the process cwd for relative paths, so an
 *   in-process caller (e.g. the `/wolf-cli` chat command) can target one
 *   workspace without mutating the process-wide cwd.
 */
export async function main(argv = [], io = { out: console.log, err: console.error }, options = {}) {
  const [cmd, ...rest] = argv
  const cwd = options.cwd ?? process.cwd()
  const workspaceMode = typeof options.workspaceDataDir === 'string' && options.workspaceDataDir !== ''

  // Global flags (OpenWolf-style: help/version work anywhere).
  if (cmd === '-h' || cmd === '--help' || (cmd === undefined && argv.length === 0)) {
    io.out(USAGE)
    return 0
  }
  if (cmd === '-v' || cmd === '--version') {
    io.out(`dshwolf ${PACKAGE_VERSION} (${PACKAGE_NAME})`)
    return 0
  }

  if (workspaceMode) {
    const allowed = cmd === 'status'
      || cmd === 'bug'
      || (cmd === 'memory' && rest[0] !== 'archive')
    if (!allowed) {
      io.err('--workspace is only supported for status, bug search/archive, memory add and memory bug')
      return 2
    }
  }
  const dir = workspaceMode
    ? (typeof options.workspaceRoot === 'string' && options.workspaceRoot !== '' ? options.workspaceRoot : cwd)
    : resolveDir(rest, cwd)
  if (EXISTING_DIR_COMMANDS.has(cmd) && !(await requireExistingDir(dir, io))) return 1
  const brain = new WolfBrain(
    dir,
    workspaceMode ? options.workspaceDataDir : '.dshwolf',
    workspaceMode ? { minimal: true } : {},
  )

  switch (cmd) {
    case 'scan': {
      const check = rest.includes('--check')
      await brain.ensure()
      if (!check) {
        const { map, partial } = await scanWithDurableMerge(brain, dir)
        await brain.writeScanState({
          last_scanned: new Date().toISOString(),
          git_head: (await currentGitHead(dir)) ?? undefined,
          total_files: map.totalFiles,
          total_lines: map.totalLines,
          ...(partial ? { partial: true } : {}),
          scopes: map.scopes ?? [],
        })
        await brain.writeScanManifest(map.files.map((f) => ({ path: f.path, size: f.size, mtimeMs: f.mtimeMs ?? 0 })))
        await brain.syncAnatomy(map)
        await brain.writeAnatomyIndex(map)
        io.out(`scanned ${map.totalFiles} files · ${map.totalLines} lines`)
        return 0
      }
      // --check: compare the persisted manifest against the filesystem.
      const manifest = await brain.readScanManifest()
      if (manifest.files.length === 0) {
        io.err('no scan manifest found — run `dshwolf scan` first')
        return 1
      }
      const drift = []
      const seen = new Set()
      for (const entry of manifest.files) {
        seen.add(entry.path)
        try {
          const st = await stat(join(dir, entry.path))
          const sizeChanged = st.size !== entry.size
          const mtimeChanged = Math.abs(st.mtimeMs - entry.mtimeMs) >= 1
          if (sizeChanged || mtimeChanged) drift.push({ path: entry.path, sizeChanged, mtimeChanged })
        } catch {
          drift.push({ path: entry.path, sizeChanged: true, mtimeChanged: true })
        }
      }
      // Fresh scan to catch new files (the harness cache does this in memory).
      const fresh = await scanCodebase(dir, scanOptions())
      const freshPaths = new Set(fresh.files.map((f) => f.path))
      for (const p of freshPaths) {
        if (!seen.has(p)) drift.push({ path: p, sizeChanged: false, mtimeChanged: false })
      }
      const state = await brain.readScanState()
      if (state.partial === true) drift.push({ path: '(partial scan)', sizeChanged: false, mtimeChanged: false })
      if (fresh.truncated || fresh.skippedFiles > 0) drift.push({ path: '(scan truncated)', sizeChanged: false, mtimeChanged: false })
      const head = await currentGitHead(dir)
      const gitHeadMoved = state.git_head !== undefined && head !== null && state.git_head !== head
      if (gitHeadMoved) drift.push({ path: 'git HEAD', sizeChanged: false, mtimeChanged: false })
      if (rest.includes('--json')) {
        io.out(JSON.stringify({ dir, fresh: drift.length === 0, drifted: drift, gitHeadMoved }))
        return drift.length === 0 ? 0 : 1
      }
      if (drift.length === 0) {
        io.out('INDEX FRESH — manifest matches the filesystem')
        return 0
      }
      const stale = await anatomyStaleReason(brain, 6)
      io.err(`index drifted (${drift.length}):\n${drift.map((d) => `  - ${d.path}${d.sizeChanged ? ' (size)' : ''}${d.mtimeChanged ? ' (mtime)' : ''}`).join('\n')}${stale !== null ? `\n  ⚠ ${stale}` : ''}`)
      return 1
    }
    case 'import-openwolf': {
      if (rest.includes('--help') || rest.includes('-h')) {
        io.out(HELP_IMPORT)
        return 0
      }
      const fromFlag = flagValue(rest, 'from', undefined)
      const statusFlag = flagValue(rest, 'status', 'auto')
      if (!['auto', 'keep', 'overwrite', 'skip'].includes(statusFlag)) {
        io.err(`invalid --status=${statusFlag} (expected auto | keep | overwrite | skip)`)
        return 2
      }
      const report = await importOpenWolf(dir, {
        from: fromFlag !== undefined ? resolve(cwd, fromFlag) : undefined,
        dryRun: rest.includes('--dry-run'),
        backup: !rest.includes('--no-backup'),
        status: statusFlag,
      })
      if (!report.found) {
        io.err(`no OpenWolf brain found at ${report.source} (use --from=<dir> to point at another location)`)
        return 1
      }
      const lines = [`import-openwolf: ${report.source}`]
      const cerebrum = report.cerebrum
      lines.push(
        cerebrum.entries > 0
          ? `  cerebrum.md  +${cerebrum.entries} entr${cerebrum.entries === 1 ? 'y' : 'ies'} across ${cerebrum.sections} section${cerebrum.sections === 1 ? '' : 's'}`
          : '  cerebrum.md  up to date',
      )
      lines.push(report.memory.rows > 0 ? `  memory.md    +${report.memory.rows} rows` : '  memory.md    up to date')
      const bugs = report.bugs
      lines.push(
        bugs.added > 0
          ? `  buglog.json  +${bugs.added} bug${bugs.added === 1 ? '' : 's'}${bugs.skipped > 0 ? ` (${bugs.skipped} duplicate${bugs.skipped === 1 ? '' : 's'} skipped)` : ''}`
          : `  buglog.json  up to date${bugs.skipped > 0 ? ` (${bugs.skipped} duplicate${bugs.skipped === 1 ? '' : 's'} skipped)` : ''}`,
      )
      const st = report.status
      const statusLine = {
        imported: '  STATUS.md    imported from OpenWolf',
        kept: `  STATUS.md    kept (${st.note ?? 'target has content'})`,
        overwritten: '  STATUS.md    overwritten from OpenWolf',
        skipped: `  STATUS.md    skipped (${st.note ?? '--status=skip'})`,
        missing: '  STATUS.md    missing in source brain',
      }[st.action]
      lines.push(statusLine ?? `  STATUS.md    ${st.action}`)
      if (report.backup !== null) lines.push(`  backup:      ${report.backup}`)
      if (report.dryRun) lines.push('  (dry-run — no changes written)')
      io.out(lines.join('\n'))
      return 0
    }
    case 'export-openwolf': {
      if (rest.includes('--help') || rest.includes('-h')) {
        io.out(HELP_EXPORT)
        return 0
      }
      const statusFlag = flagValue(rest, 'status', 'auto')
      if (!['auto', 'keep', 'overwrite'].includes(statusFlag)) {
        io.err(`invalid --status=${statusFlag} (expected auto | keep | overwrite)`)
        return 2
      }
      const report = await exportOpenWolf(dir, {
        dryRun: rest.includes('--dry-run'),
        backup: !rest.includes('--no-backup'),
        status: statusFlag,
      })
      if (!report.found) {
        io.err(`no dsh-openwolf brain found at ${report.source}`)
        return 1
      }
      const lines = [`export-openwolf: ${report.target}`]
      lines.push(
        report.cerebrum.created
          ? `  cerebrum.md  created (${report.cerebrum.entries} entries across ${report.cerebrum.sections} sections)`
          : report.cerebrum.entries > 0
            ? `  cerebrum.md  +${report.cerebrum.entries} entr${report.cerebrum.entries === 1 ? 'y' : 'ies'}`
            : '  cerebrum.md  up to date',
      )
      lines.push(
        report.bugs.added > 0
          ? `  buglog.json  +${report.bugs.added} bug${report.bugs.added === 1 ? '' : 's'}${report.bugs.skipped > 0 ? ` (${report.bugs.skipped} duplicate${report.bugs.skipped === 1 ? '' : 's'} skipped)` : ''}`
          : `  buglog.json  up to date${report.bugs.skipped > 0 ? ` (${report.bugs.skipped} duplicate${report.bugs.skipped === 1 ? '' : 's'} skipped)` : ''}`,
      )
      const st = report.status
      const statusLine = {
        created: '  STATUS.md    created from .dshwolf',
        overwritten: `  STATUS.md    overwritten (${st.note ?? 'newer'})`,
        kept: `  STATUS.md    kept (${st.note ?? 'target has content'})`,
        missing: '  STATUS.md    missing in .dshwolf',
      }[st.action]
      lines.push(statusLine ?? `  STATUS.md    ${st.action}`)
      lines.push(`  marker       ${report.marker}${report.marker === 'absent' ? ' (.wolf/OPENWOLF.md not present)' : ''}`)
      if (report.backup !== null) lines.push(`  backup:      ${report.backup}`)
      if (report.dryRun) lines.push('  (dry-run — no changes written)')
      io.out(lines.join('\n'))
      return 0
    }
    case 'status': {
      await brain.ensure()
      const state = await brain.readScanState()
      const ledger = await brain.readLedger()
      const buglog = await brain.readBuglog()
      const cerebrumBudget = Number.isFinite(options.cerebrumWarnTokens) && options.cerebrumWarnTokens > 0
        ? options.cerebrumWarnTokens
        : await brain.stateBudgetTokens('cerebrum.md')
      const cerebrum = cerebrumSizeStatus(await brain.readCerebrum(), cerebrumBudget)
      if (workspaceMode) {
        if (rest.includes('--json')) {
          io.out(JSON.stringify({
            dir, brainDir: brain.dir, scope: 'workspace',
            bugs: buglog.bugs.length,
            cerebrumTokens: cerebrum.tokens, cerebrumBudget: cerebrum.budget, cerebrumOverBudget: cerebrum.overBudget,
          }))
          return 0
        }
        io.out(
          [
            `brain: ${brain.dir}`,
            'scope: workspace total memory (cross-folder facts only)',
            `buglog: ${buglog.bugs.length} bugs`,
            `cerebrum: ~${cerebrum.tokens} tokens (budget ${cerebrum.budget})${cerebrum.overBudget ? ' — over budget; consider compressing duplicate/outdated entries' : ''}`,
          ].join('\n'),
        )
        return 0
      }
      if (rest.includes('--json')) {
        io.out(JSON.stringify({
          dir, digestBudget: DEFAULT_SESSION_DIGEST_BUDGET_TOKENS,
          rescanHours: DEFAULT_RESCAN_INTERVAL_HOURS,
          lastScanned: state.last_scanned ?? null, gitHead: state.git_head ?? null,
          totalFiles: state.total_files ?? 0, sessions: ledger.lifetime.total_sessions,
          bugs: buglog.bugs.length,
          cerebrumTokens: cerebrum.tokens, cerebrumBudget: cerebrum.budget, cerebrumOverBudget: cerebrum.overBudget,
        }))
        return 0
      }
      io.out(
        [
          `brain: ${join(dir, '.dshwolf')}`,
          `config: digestBudget=${DEFAULT_SESSION_DIGEST_BUDGET_TOKENS} · rescan=${DEFAULT_RESCAN_INTERVAL_HOURS}h (plugin defaults)`,
          `scan: ${state.last_scanned ?? 'never'}${state.git_head !== undefined ? ` · HEAD ${state.git_head.slice(0, 8)}` : ''} · ${state.total_files ?? 0} files`,
          `ledger: ${ledger.lifetime.total_sessions} sessions`,
          `memory: tracked · buglog: ${buglog.bugs.length} bugs`,
          `cerebrum: ~${cerebrum.tokens} tokens (budget ${cerebrum.budget})${cerebrum.overBudget ? ' — over budget; consider compressing duplicate/outdated entries' : ''}`,
        ].join('\n'),
      )
      return 0
    }
    case 'report': {
      await brain.ensure()
      const ledger = await brain.readLedger()
      const measured = ledger.sessions.reduce((s, x) => s + (x.measured_tokens ?? 0), 0)
      const injected = ledger.sessions.reduce((s, x) => s + (x.injected_tokens ?? 0), 0)
      const injectedBySource = ledger.lifetime.injected_by_source ?? {}
      const injectedSources = Object.entries(injectedBySource)
        .sort((a, b) => b[1] - a[1])
        .map(([source, tokens]) => `${source} ~${tokens.toLocaleString()}`)
        .join(', ')
      if (rest.includes('--json')) {
        io.out(JSON.stringify({
          sessions: ledger.lifetime.total_sessions,
          measuredTokens: measured,
          injectedTokens: injected,
          injectedBySource,
          recent: ledger.sessions.slice(-3).map((s) => ({ id: s.session_id.slice(0, 8), agent: s.agent ?? null, tokens: s.measured_tokens ?? 0 })),
        }))
        return 0
      }
      io.out(
        [
          `token ledger: ${ledger.lifetime.total_sessions} sessions`,
          measured > 0 ? `measured: ~${measured.toLocaleString()} tokens` : 'measured: none yet',
          ...(injected > 0 ? [`injected by openwolf: ~${injected.toLocaleString()} tokens${injectedSources !== '' ? ` (${injectedSources})` : ''}`] : []),
          ...ledger.sessions.slice(-3).map((s) => `  - ${s.session_id.slice(0, 8)} ${s.agent ?? ''} ~${(s.measured_tokens ?? 0).toLocaleString()} tok`),
        ].join('\n'),
      )
      return 0
    }
    case 'usage': {
      const sub = rest[0]
      if (rest.includes('--help') || rest.includes('-h') || sub === undefined) {
        io.out(HELP_USAGE)
        return 0
      }
      if (sub !== 'report') {
        io.err(HELP_USAGE)
        return 2
      }
      const usageDir = resolve(flag(rest, 'dir', cwd))
      if (!(await requireExistingDir(usageDir, io))) return 1
      const usageBrain = new WolfBrain(usageDir, '.dshwolf')
      await usageBrain.ensure()
      const ledger = await usageBrain.readLedger()
      const sessions = ledger.sessions ?? []
      const measured = sessions.reduce((s, x) => s + (x.measured_tokens ?? 0), 0)
      const injected = sessions.reduce((s, x) => s + (x.injected_tokens ?? 0), 0)
      const byAgent = new Map()
      for (const s of sessions) {
        const agent = s.agent ?? 'unknown'
        const agg = byAgent.get(agent) ?? { sessions: 0, measured: 0, injected: 0 }
        agg.sessions += 1
        agg.measured += s.measured_tokens ?? 0
        agg.injected += s.injected_tokens ?? 0
        byAgent.set(agent, agg)
      }
      if (rest.includes('--json')) {
        io.out(JSON.stringify({
          sessions: ledger.lifetime.total_sessions,
          measuredTokens: measured,
          injectedTokens: injected,
          byAgent: Object.fromEntries(byAgent),
        }))
        return 0
      }
      io.out([
        `usage report: ${ledger.lifetime.total_sessions} sessions`,
        `measured: ~${measured.toLocaleString()} tokens`,
        ...(injected > 0 ? [`injected: ~${injected.toLocaleString()} tokens`] : []),
        ...[...byAgent.entries()].map(([agent, a]) => `  - ${agent}: ${a.sessions} sessions · measured ~${a.measured.toLocaleString()} tok${a.injected > 0 ? ` · injected ~${a.injected.toLocaleString()} tok` : ''}`),
      ].join('\n'))
      return 0
    }
    case 'memory': {
      const sub = rest[0]
      if (rest.includes('--help') || rest.includes('-h') || sub === undefined) {
        io.out(HELP_MEMORY)
        return 0
      }
      if (sub === 'archive') {
        const rawDays = flag(rest, 'days', '30')
        const days = Number(rawDays)
        if (!Number.isFinite(days) || days <= 0) {
          io.err('invalid --days value')
          return 2
        }
        const rawKeep = flag(rest, 'keep', '20')
        const keepLatest = Number(rawKeep)
        if (!Number.isInteger(keepLatest) || keepLatest < 0) {
          io.err('invalid --keep value')
          return 2
        }
        const memoryDir = resolve(cwd, flag(rest, 'dir', resolveDir(rest.slice(1), cwd)))
        if (!(await requireExistingDir(memoryDir, io))) return 1
        const memoryBrain = new WolfBrain(memoryDir, '.dshwolf')
        await memoryBrain.ensure()
        const result = await memoryBrain.archiveMemory({ days, keepLatest })
        if (result.archived === 0) {
          if (rest.includes('--json')) io.out(JSON.stringify({ archived: 0, kept: result.kept, archive: null }))
          else io.out(`no memory rows older than ${days} days (latest ${keepLatest} rows are always preserved)`)
          return 0
        }
        if (rest.includes('--json')) {
          io.out(JSON.stringify({ archived: result.archived, kept: result.kept, archive: result.archive }))
        } else {
          io.out(`archived ${result.archived} memory row(s) → ${result.archive} (kept ${result.kept})`)
        }
        return 0
      }
      if (sub === 'add' || sub === 'bug') {
        // Manual write path. Positionals after the subcommand are
        // `<section> <entry> [dir]` or `<error> <fix> [dir]`; `--dir=` wins,
        // and a third positional is the target directory.
        const positional = rest.slice(1).filter((a) => !a.startsWith('-'))
        let manualBrain
        if (workspaceMode) {
          manualBrain = brain
        } else {
          const targetDir = resolve(cwd, flag(rest, 'dir', positional.length >= 3 ? resolve(cwd, positional[2]) : cwd))
          if (!(await requireExistingDir(targetDir, io))) return 1
          manualBrain = new WolfBrain(targetDir, '.dshwolf')
        }
        if (sub === 'add') {
          const [section, entry] = positional
          if (section === undefined || entry === undefined) {
            io.err('usage: dshwolf memory add <section> <entry> [dir]')
            return 2
          }
          await manualBrain.ensure()
          await manualBrain.appendCerebrum(section, entry)
          io.out(`learned → ${section}: ${entry}`)
          return 0
        }
        const [error, fix] = positional
        if (error === undefined || fix === undefined) {
          io.err('usage: dshwolf memory bug <error> <fix> [--file=<path>] [dir]')
          return 2
        }
        const file = flag(rest, 'file', '')
        await manualBrain.ensure()
        const record = await manualBrain.logBug(error, fix, file === '' ? undefined : file)
        io.out(`bug logged: ${record.error_message} → ${record.fix}`)
        return 0
      }
      io.err(HELP_MEMORY)
      return 2
    }
    case 'bench': {
      if (rest.includes('--help') || rest.includes('-h')) {
        io.out(HELP_BENCH)
        return 0
      }
      const scanStarted = Date.now()
      const map = await scanCodebase(dir, scanOptions())
      const scanMs = Date.now() - scanStarted
      const refreshStarted = Date.now()
      const refreshed = await refreshMapFromIndex(
        dir,
        { files: map.files, dirs: map.dirs, totalFiles: map.totalFiles, totalLines: map.totalLines },
        scanOptions(),
      )
      const incrementalMs = Date.now() - refreshStarted
      const result = {
        dir,
        files: map.totalFiles,
        lines: map.totalLines,
        scanMs,
        incrementalMs,
        reused: refreshed.reused,
        analyzed: refreshed.analyzed,
        mapTokens: map.files.reduce((sum, f) => sum + f.tokens, 0),
      }
      if (rest.includes('--json')) {
        io.out(JSON.stringify(result))
      } else {
        io.out([
          `bench: ${result.files} files · ${result.lines} lines · ~${result.mapTokens} map tokens`,
          `full scan: ${result.scanMs}ms`,
          `incremental refresh: ${result.incrementalMs}ms (${result.reused} reused, ${result.analyzed} analyzed)`,
        ].join('\n'))
      }
      return 0
    }
    case 'find': {
      if (rest.includes('--help') || rest.includes('-h') || rest.length === 0) {
        io.out(HELP_FIND)
        return 0
      }
      const findDir = resolve(cwd, flagValue(rest, 'dir', cwd))
      if (!(await requireExistingDir(findDir, io))) return 1
      const fileArg = flagValue(rest, 'file', undefined)
      const limit = Number(flagValue(rest, 'limit', '20'))
      if (!Number.isFinite(limit) || limit <= 0) {
        io.err('invalid --limit value')
        return 2
      }
      const positional = []
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]
        if (arg.startsWith('--')) {
          if (!arg.includes('=') && ['--dir', '--file', '--limit'].includes(arg)) i++
          continue
        }
        if (arg.startsWith('-')) continue
        positional.push(arg)
      }
      const query = positional.join(' ')
      if (fileArg === undefined && query.trim() === '') {
        io.err(HELP_FIND)
        return 2
      }
      const files = await indexFilesForQuery(findDir)
      const hits = findEntries(files, query, { ...(fileArg !== undefined ? { file: fileArg } : {}), limit: Math.floor(limit) })
      if (rest.includes('--json')) {
        io.out(JSON.stringify(hits))
        return 0
      }
      if (hits.length === 0) {
        io.out('no matches')
        return 0
      }
      if (fileArg !== undefined) {
        const hit = hits[0]
        const lines = [
          `${hit.path} (${hit.lang}) — ${hit.summary}`,
          `${hit.lines} lines · ~${hit.tokens} tok · importance ${hit.importance.toFixed(4)}`,
          ...(hit.imports !== undefined && hit.imports.length > 0 ? [`imports: ${hit.imports.join(', ')}`] : []),
          ...(hit.symbolLines ?? []).map((s) => `  - ${s.name} L${s.line}${s.endLine !== undefined && s.endLine !== s.line ? `-${s.endLine}` : ''}${s.tokens !== undefined ? ` ~${s.tokens} tok` : ''}${s.signature !== undefined ? ` — ${s.signature}` : ''}`),
        ]
        io.out(lines.join('\n'))
        return 0
      }
      io.out(hits.map((hit) =>
        `- ${hit.path} — ${hit.summary} (~${hit.tokens} tok)${hit.matched.length > 0 ? ` [${hit.matched.join('+')}]` : ''}`,
      ).join('\n'))
      return 0
    }
    case 'map': {
      if (rest.includes('--help') || rest.includes('-h')) {
        io.out(HELP_MAP)
        return 0
      }
      const mapDir = resolve(cwd, flagValue(rest, 'dir', cwd))
      if (!(await requireExistingDir(mapDir, io))) return 1
      const focus = flagValue(rest, 'focus', undefined)
      const budget = Number(flagValue(rest, 'budget', '800'))
      if (!Number.isFinite(budget) || budget <= 0) {
        io.err('invalid --budget value')
        return 2
      }
      const files = await indexFilesForQuery(mapDir)
      io.out(buildFocusedMap(files, { ...(focus !== undefined ? { focus } : {}), budgetTokens: Math.floor(budget) }))
      return 0
    }
    case 'bug': {
      const sub = rest[0]
      if (rest.includes('--help') || rest.includes('-h') || sub === undefined) {
        io.out(HELP_BUG)
        return 0
      }
      if (sub === 'archive') {
        const rawDays = flag(rest, 'days', '90')
        const days = Number(rawDays)
        if (!Number.isFinite(days) || days <= 0) {
          io.err('invalid --days value')
          return 2
        }
        const rawKeep = flag(rest, 'keep', '50')
        const keepLatest = Number(rawKeep)
        if (!Number.isInteger(keepLatest) || keepLatest < 0) {
          io.err('invalid --keep value')
          return 2
        }
        if (!(await requireExistingDir(dir, io))) return 1
        await brain.ensure()
        const result = await brain.archiveBuglog({ days, keepLatest })
        if (rest.includes('--json')) {
          io.out(JSON.stringify({ archived: result.archived, kept: result.kept, archive: result.archive }))
        } else if (result.archived === 0) {
          io.out(`no bug records older than ${days} days (latest ${keepLatest} records are always preserved)`)
        } else {
          io.out(`archived ${result.archived} bug record(s) → ${result.archive} (kept ${result.kept})`)
        }
        return 0
      }
      if (sub !== 'search' || rest[1] === undefined) {
        io.err(HELP_BUG)
        return 2
      }
      let searchBrain
      if (workspaceMode) {
        searchBrain = brain
      } else {
        // bug search has no positional dir (free-text terms); use --dir= or cwd.
        const searchDir = resolve(cwd, flag(rest, 'dir', cwd))
        if (!(await requireExistingDir(searchDir, io))) return 1
        searchBrain = new WolfBrain(searchDir, '.dshwolf')
      }
      await searchBrain.ensure()
      const term = rest.slice(1).filter((a) => !a.startsWith('-')).join(' ')
      const hits = await searchBrain.searchBugs(term)
      if (hits.length === 0) {
        io.out('no matching bugs')
        return 0
      }
      io.out(hits.map((b) => `- ${b.error_message} → ${b.fix}${b.file !== undefined ? ` (${b.file})` : ''}`).join('\n'))
      return 0
    }
    case 'backups': {
      const backups = await listBackups(dir)
      io.out(backups.length === 0 ? 'no backups' : backups.join('\n'))
      return 0
    }
    case 'restore': {
      // `dshwolf restore [tag] [dir]` — tag is the first positional, dir the last.
      const tag = rest.find((a) => !a.startsWith('-'))
      const tagDir = rest.length > 1 ? resolveDir(rest, cwd) : cwd
      if (!(await requireExistingDir(tagDir, io))) return 1
      try {
        const done = await restoreBrain(tagDir, tag)
        io.out(done)
        return 0
      } catch (e) {
        io.err(e instanceof Error ? e.message : String(e))
        return 1
      }
    }
    default:
      io.err(USAGE)
      return 2
  }
}

// Run as a binary only when executed directly (not when imported by tests).
// Compare against the REAL path: when invoked through a symlink (e.g.
// /opt/homebrew/bin/dshwolf), argv[1] holds the link path while import.meta.url
// resolves to the target — without realpath() the guard fails and main() never
// runs, exiting 0 with no output.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2))
}
