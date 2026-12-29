#!/usr/bin/env node
/**
 * dsh-openwolf standalone CLI — `dshwolf init | scan | scan --check | status |
 * report [dir]` (aliased as `wolf` for backward compatibility). Works without
 * a running harness by reusing the library (scanner/brain/render/digest).
 * Importable for tests: `main(argv, io)`.
 */
import { WolfBrain, DEFAULT_SESSION_DIGEST_BUDGET_TOKENS, DEFAULT_RESCAN_INTERVAL_HOURS, cerebrumSizeStatus } from '../lib/brain.js'
import { scanCodebase, mergePartialMap, refreshMapFromIndex, DEFAULT_IGNORE_PATTERNS } from '../lib/scanner.js'
import { findEntries, buildFocusedMap } from '../lib/query.js'
import { currentGitHead, anatomyStaleReason } from '../lib/digest.js'
import { listProjects, registerProject, unregisterProject, backupBrain, listBackups, restoreBrain } from '../lib/registry.js'
import { resolveDshHome } from '../lib/dsh-home.js'
import { importOpenWolf } from '../lib/import-openwolf.js'
import { diagnoseProfile, cleanProfile, UPSTREAM_PACKAGE } from '../lib/harness-profile.js'
import { stat, readdir, realpath } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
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
  // The value following `--agent` (OpenWolf-style space form) is NOT a dir.
  const skip = new Set()
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--agent' && argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) skip.add(i + 1)
  }
  const positional = argv.filter((a, i) => !a.startsWith('-') && !skip.has(i))
  const last = positional.at(-1)
  return last !== undefined ? resolve(cwd, last) : cwd
}

/**
 * Require an existing directory for a workspace command.
 *
 * Only `init` may create a workspace directory. A mistyped or chat-forwarded
 * positional (for example a `/wolf-cli status ...` sentence) must fail instead
 * of creating a stray directory with a default `.dshwolf/` inside it.
 */
async function requireExistingDir(dir, io) {
  let info
  try {
    info = await stat(dir)
  } catch {
    io.err(`directory not found: ${dir} — run \`dshwolf init ${dir}\` to create it`)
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
  'scan', 'import-openwolf', 'status', 'report', 'bench', 'register', 'backups',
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
    dshwolf init [dir]            initialize .dshwolf/ brain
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

  Memory & bugs
    dshwolf bug search <term>     search the buglog
    dshwolf bug archive [--days=N] [--keep=N] [dir]  archive old buglog records with a restore pointer
    dshwolf memory archive [--days=N] [--keep=N] [dir]  archive old memory rows with a restore pointer
    dshwolf memory add <section> <entry> [dir]  record a cerebrum entry manually
    dshwolf memory bug <error> <fix> [--file=<path>] [dir]  record a bug manually

  Registry & backups
    dshwolf register [dir]        add workspace to the global registry
    dshwolf unregister [dir]      remove workspace from the registry
    dshwolf update                backup + rescan every registered workspace
    dshwolf backups [dir]         list timestamped .dshwolf backups
    dshwolf restore [dir] [tag]   restore .dshwolf from a backup (newest by default)

  Harness status
    dshwolf harness status        list DSH profiles, wiring, stale inserts, upstream conflict
    dshwolf harness clean [profile ...] [--write]
                                  preview (or --write) removal of stale openwolf insert rows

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

const HELP_HARNESS = `usage: dshwolf harness status [profile ...] [--json]
       dshwolf harness clean [profile ...] [--write] [--json]

  dshwolf harness status           list DSH profiles, whether ${PACKAGE_NAME} is wired,
                                   stale duplicate insert rows, and upstream conflicts
  dshwolf harness clean            preview removal of stale duplicate openwolf insert
                                   rows in every profile (pass profile names to limit);
                                   --write removes them after backing up cordis.patch.yml

  Why stale inserts are bad: ${PACKAGE_NAME} is a bundle whose own
  cordis.patch.yml inserts row id "openwolf". If the profile's cordis.patch.yml
  also inserts that row, the profile composes two "openwolf" rows and saving
  plugin settings is rejected ("保存被拒绝，请检查数值后重试"). clean removes only
  the profile's duplicate insert for this package; it never touches the
  ${PACKAGE_NAME} config override or the upstream dsh-openwolf rows.

  ${PACKAGE_NAME} and the upstream package ${UPSTREAM_PACKAGE} are mutually
  exclusive: both insert row id "openwolf" and register the same wolf_* tools.
  If status reports both, remove one through DSH (Plugins page or
  \`dsh plugin --profile <name> remove <package>\`) before installing the other.

  dshwolf does not wire or uninstall plugins. Wire the plugin through DSH itself:
    dsh plugin --profile <name> add ${PACKAGE_NAME}
  or use Plugins → Add plugin in the DSH GUI.`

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

/** The DSH profiles directory (env-overridable for tests). */
function profilesDirOf() {
  return process.env.DSH_WOLF_PROFILES_DIR !== undefined
    ? resolve(process.env.DSH_WOLF_PROFILES_DIR)
    : join(resolveDshHome(), 'profiles')
}

/** Render stale insert locations as `cordis.patch.yml:142-144` (comma-separated). */
function describeStaleInserts(stale) {
  return stale
    .map((site) => `${site.wholeItem === false ? 'row ' : ''}cordis.patch.yml:${site.line}${site.endLine > site.line ? `-${site.endLine}` : ''}`)
    .join(', ')
}

/** Lines warning that the upstream dsh-openwolf package cannot share this profile. */
function mutualExclusionLines(diagnosis) {
  if (!diagnosis.mutualExclusion) return []
  const lines = [
    `  ⚠ mutual exclusion: upstream ${UPSTREAM_PACKAGE} is also present; keep only one of ${UPSTREAM_PACKAGE} and ${PACKAGE_NAME}.`,
    `    remove one through DSH: dsh plugin --profile <name> remove <package> (or Plugins → remove)`,
  ]
  if (diagnosis.upstreamRows.length > 0) {
    lines.push(`    upstream insert row: cordis.patch.yml:${diagnosis.upstreamRows.join(', ')}`)
  }
  return lines
}

/** Human-readable diagnosis lines shared by `harness status` and `harness clean`. */
function diagnosisLines(diagnosis) {
  const lines = []
  if (diagnosis.problem !== undefined) lines.push(`  ⚠ ${diagnosis.problem}`)
  if (diagnosis.staleInserts.length > 0) {
    lines.push(`  ⚠ stale duplicate ${PACKAGE_NAME} insert at ${describeStaleInserts(diagnosis.staleInserts)} — saving plugin settings will be rejected.`)
    lines.push('    fix: dshwolf harness clean --write')
  }
  if (diagnosis.mutualExclusion) lines.push(...mutualExclusionLines(diagnosis))
  else if (diagnosis.upstreamWired) {
    lines.push(`  · upstream ${UPSTREAM_PACKAGE} installed (mutually exclusive with ${PACKAGE_NAME}; do not install both)`)
  }
  return lines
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
  // `init` is the only command allowed to create a workspace directory.
  if (EXISTING_DIR_COMMANDS.has(cmd) && !(await requireExistingDir(dir, io))) return 1
  const brain = new WolfBrain(
    dir,
    workspaceMode ? options.workspaceDataDir : '.dshwolf',
    workspaceMode ? { minimal: true } : {},
  )

  switch (cmd) {
    case 'init': {
      await brain.ensure()
      io.out(`brain initialized at ${join(dir, '.dshwolf')}`)
      // The CLI does not edit DSH profiles; DSH's own plugin management
      // (dsh plugin add / Plugins → Add plugin) owns that state.
      const agent = flagValue(rest, 'agent', undefined)
      if (agent !== undefined) {
        io.err('dshwolf no longer edits DSH profiles itself — DSH owns profile management.')
        io.err(agent === 'all'
          ? `Wire each profile with: dsh plugin --profile <name> add ${PACKAGE_NAME}`
          : `Wire it with: dsh plugin --profile ${agent === 'deepseek-harness' || agent === 'dsh' || agent === 'harness' ? 'web' : agent} add ${PACKAGE_NAME}`)
      }
      return 0
    }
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
    case 'register': {
      await registerProject(dir)
      io.out(`registered ${dir}`)
      return 0
    }
    case 'unregister': {
      return (await unregisterProject(dir)) ? (io.out(`unregistered ${dir}`), 0) : (io.err('not registered'), 1)
    }
    case 'update': {
      const projects = await listProjects()
      if (projects.length === 0) {
        io.err('no registered projects — run `dshwolf register <dir>` first')
        return 1
      }
      let failed = 0
      for (const p of projects) {
        try {
          const backup = await backupBrain(p.dir)
          const result = await scanWorkspace(p.dir)
          io.out(`✓ ${p.name} — scan ${result.detail} (backup: ${backup})`)
        } catch (e) {
          failed++
          io.err(`✗ ${p.name} — ${e instanceof Error ? e.message : e}`)
        }
      }
      return failed === 0 ? 0 : 1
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
    case 'harness': {
      // `harness status` is read-only. `harness clean` removes only stale
      // duplicate inserts for this package (backed up next to the patch), never
      // wiring or upstream rows; DSH still owns plugin installation.
      const action = rest[0] ?? 'status'
      if (rest.includes('--help') || rest.includes('-h')) {
        io.out(HELP_HARNESS)
        return 0
      }
      if (action === 'add') {
        io.err('`dshwolf harness add` was removed — DSH owns profile management.')
        io.err(`Use: dsh plugin --profile <name> add ${PACKAGE_NAME}`)
        io.err('or Plugins → Add plugin in the DSH GUI.')
        return 2
      }
      if (action !== 'status' && action !== 'clean') {
        io.err('usage: dshwolf harness status [profile ...] | clean [profile ...] [--write]')
        return 2
      }
      const profilesDir = profilesDirOf()
      let names = []
      try {
        names = (await readdir(profilesDir, { withFileTypes: true }))
          .filter((e) => e.isDirectory() && existsSync(join(profilesDir, e.name, 'package.json')))
          .map((e) => e.name)
          .sort()
      } catch {
        io.err(`no DSH profiles dir at ${profilesDir}`)
        return 1
      }
      const allNames = names
      const requested = rest.slice(1).filter((a) => !a.startsWith('-'))
      if (requested.length > 0) {
        const missing = requested.filter((n) => !allNames.includes(n))
        if (missing.length > 0) {
          io.err(`no such DSH profile: ${missing.join(', ')}`)
          return 1
        }
        names = requested
      }
      if (names.length === 0) {
        io.out('no DSH profiles found')
        return 0
      }
      const json = rest.includes('--json')
      if (action === 'status') {
        const diagnoses = []
        for (const name of names) {
          const diagnosis = await diagnoseProfile(profilesDir, name, PACKAGE_NAME)
          if (diagnosis !== undefined) diagnoses.push(diagnosis)
        }
        if (json) {
          io.out(JSON.stringify(diagnoses.map((d) => ({
            name: d.name,
            wired: d.wired,
            upstreamWired: d.upstreamWired,
            staleInserts: d.staleInserts,
            upstreamRows: d.upstreamRows,
            mutualExclusion: d.mutualExclusion,
            ...(d.problem !== undefined ? { problem: d.problem } : {}),
          }))))
          return 0
        }
        for (const diagnosis of diagnoses) {
          io.out(`${diagnosis.wired ? '✔' : '·'} ${diagnosis.name}${diagnosis.wired ? '' : `  (${PACKAGE_NAME} not wired)`}`)
          for (const line of diagnosisLines(diagnosis)) io.out(line)
        }
        return 0
      }
      // clean
      const write = rest.includes('--write')
      const results = []
      let failed = false
      for (const name of names) {
        try {
          const result = await cleanProfile(profilesDir, name, { ownPackage: PACKAGE_NAME, write })
          if (result !== undefined) results.push(result)
        } catch (error) {
          failed = true
          io.err(`✗ ${name}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (json) {
        io.out(JSON.stringify(results.map((r) => ({
          name: r.name,
          removed: r.removed,
          written: r.written,
          backup: r.backupPath ?? null,
          stale: r.stale,
          mutualExclusion: r.mutualExclusion,
          upstreamRows: r.upstreamRows,
          ...(r.problem !== undefined ? { problem: r.problem } : {}),
        }))))
        return failed ? 1 : 0
      }
      for (const r of results) {
        if (r.stale.length === 0) {
          io.out(`· ${r.name}: no stale ${PACKAGE_NAME} insert rows`)
        } else if (r.written) {
          io.out(`✔ ${r.name}: removed ${r.removed} stale insert ${r.removed === 1 ? 'row' : 'rows'} (${describeStaleInserts(r.stale)})`)
          if (r.backupPath !== undefined) io.out(`  backup: ${r.backupPath}`)
        } else {
          io.out(`⚠ ${r.name}: ${r.removed} stale insert ${r.removed === 1 ? 'row' : 'rows'} (${describeStaleInserts(r.stale)})`)
          io.out(`  run \`dshwolf harness clean ${r.name} --write\` to remove ${r.removed === 1 ? 'it' : 'them'}`)
        }
        if (r.problem !== undefined) io.out(`  ⚠ ${r.problem}`)
        for (const line of mutualExclusionLines(r)) io.out(line)
      }
      if (results.some((r) => r.written)) {
        io.out('DSH hot-reloads the profile patch; restart DSH if the change does not take effect.')
      }
      return failed ? 1 : 0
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
