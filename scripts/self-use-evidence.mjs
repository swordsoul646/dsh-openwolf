#!/usr/bin/env node
/**
 * Generate one summary row for the release-time savings table in
 * `docs/SELF-USE-EVIDENCE.md`.
 *
 * The row is derived only from `.dshwolf/token-ledger.json` (injected and
 * saved tokens). The summary table lives between the `self-use-evidence:summary`
 * markers at the top; the archived historical snapshots below are untouched.
 * Re-running the same version replaces its row; a new version is inserted at
 * the top. This is a local pre-release step; CI does not run it because the
 * `.dshwolf/` data is not committed.
 *
 * Usage: node scripts/self-use-evidence.mjs --version <version>
 *        [--dir <workspace>] [--out <file>] [--dry-run]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

const SUMMARY_BEGIN = '<!-- self-use-evidence:summary:begin -->'
const SUMMARY_END = '<!-- self-use-evidence:summary:end -->'
const SUMMARY_HEADER = [
  '| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 节省 token | 节省/注入 token |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
].join('\n')

const USAGE = `usage: node scripts/self-use-evidence.mjs --version <version> [options]

  --version <version> expected release version, e.g. v0.15.0 (required; a bare
                      version like 0.15.0 is also accepted)
  --dir <workspace>   workspace containing .dshwolf/ (default: repo root)
  --out <file>        output Markdown file (default: <dir>/docs/SELF-USE-EVIDENCE.md)
  --dry-run           print the summary row without writing the file
  -h, --help          show this help
`

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function num(value) {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function formatNumber(value) {
  return Math.round(num(value)).toLocaleString('en-US')
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function localIso(date) {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

function normalizeVersion(value) {
  if (value === undefined || String(value).trim() === '') {
    throw new Error('missing --version; pass the expected release version (e.g. --version v0.15.0)')
  }
  const raw = String(value).trim()
  if (/[\r\n|]/.test(raw)) throw new Error('version must not contain newlines or "|"')
  const version = raw.startsWith('v') ? raw : `v${raw}`
  if (!/^v[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) {
    throw new Error(`invalid version: ${raw}`)
  }
  return version
}

function sourceListOf(map) {
  if (map === null || typeof map !== 'object') return []
  return Object.entries(map)
    .map(([key, value]) => ({ key, tokens: num(value) }))
    .filter((source) => source.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
}

function sourceTotalsFromSessions(sessions, field) {
  const totals = {}
  for (const session of sessions) {
    const map = session?.[field]
    if (map === null || typeof map !== 'object') continue
    for (const [key, value] of Object.entries(map)) {
      totals[key] = (totals[key] ?? 0) + num(value)
    }
  }
  return totals
}

function hasSources(map) {
  return map !== null && typeof map === 'object' && Object.keys(map).length > 0
}

/**
 * Collect the current snapshot from `.dshwolf/token-ledger.json`.
 */
export function collectEvidence(dir) {
  const brainDir = join(dir, '.dshwolf')
  const ledgerPath = join(brainDir, 'token-ledger.json')
  if (!existsSync(ledgerPath)) {
    throw new Error(`token ledger not found: ${ledgerPath}`)
  }
  const ledger = readJson(ledgerPath)
  const sessions = Array.isArray(ledger.sessions) ? ledger.sessions : []
  const lifetime = ledger.lifetime && typeof ledger.lifetime === 'object' ? ledger.lifetime : {}
  const warnings = []

  const measured = sessions.reduce((sum, session) => sum + num(session?.measured_tokens), 0)
  const sessionInjected = sessions.reduce((sum, session) => sum + num(session?.injected_tokens), 0)
  const sessionSaved = sessions.reduce((sum, session) => sum + num(session?.saved_tokens), 0)
  const lifetimeInjected = num(lifetime.injected_tokens)
  const lifetimeSaved = num(lifetime.saved_tokens)
  const injected = lifetime.injected_tokens !== undefined ? lifetimeInjected : sessionInjected
  const saved = lifetime.saved_tokens !== undefined ? lifetimeSaved : sessionSaved
  const sessionCount = num(lifetime.total_sessions) || sessions.length

  if (lifetime.total_sessions !== undefined && num(lifetime.total_sessions) !== sessions.length) {
    warnings.push(
      `lifetime.total_sessions=${formatNumber(lifetime.total_sessions)} 与 sessions 行数=${formatNumber(sessions.length)} 不一致`,
    )
  }
  if (lifetime.injected_tokens !== undefined && lifetimeInjected !== sessionInjected) {
    warnings.push(
      `lifetime.injected_tokens=${formatNumber(lifetimeInjected)} 与 sessions 注入合计=${formatNumber(sessionInjected)} 不一致`,
    )
  }
  if (lifetime.saved_tokens !== undefined && lifetimeSaved !== sessionSaved) {
    warnings.push(
      `lifetime.saved_tokens=${formatNumber(lifetimeSaved)} 与 sessions 节省合计=${formatNumber(sessionSaved)} 不一致`,
    )
  }

  const injectedBySource = hasSources(lifetime.injected_by_source)
    ? lifetime.injected_by_source
    : sourceTotalsFromSessions(sessions, 'injected_by_source')
  const savedBySource = hasSources(lifetime.saved_by_source)
    ? lifetime.saved_by_source
    : sourceTotalsFromSessions(sessions, 'saved_by_source')
  const injectedSources = sourceListOf(injectedBySource)
  const savedSources = sourceListOf(savedBySource)
  const injectedSourceTotal = injectedSources.reduce((sum, source) => sum + source.tokens, 0)
  const savedSourceTotal = savedSources.reduce((sum, source) => sum + source.tokens, 0)
  if (injectedSourceTotal > 0 && injected > 0 && injectedSourceTotal !== injected) {
    warnings.push(
      `injected_by_source 合计=${formatNumber(injectedSourceTotal)} 与注入合计=${formatNumber(injected)} 不一致`,
    )
  }
  if (savedSourceTotal > 0 && saved > 0 && savedSourceTotal !== saved) {
    warnings.push(
      `saved_by_source 合计=${formatNumber(savedSourceTotal)} 与节省合计=${formatNumber(saved)} 不一致`,
    )
  }

  return {
    sessionCount,
    sessionsRows: sessions.length,
    measured,
    injected,
    saved,
    net: saved - injected,
    injectedBySource,
    savedBySource,
    injectedSources,
    savedSources,
    warnings,
  }
}

/**
 * Render the release-time summary row shown in the top savings table.
 */
export function renderSummaryRow(data, { version, now = new Date() } = {}) {
  const date = localIso(now).slice(0, 10)
  const pair = data.injected > 0 || data.saved > 0
    ? `${formatNumber(data.saved)} / ${formatNumber(data.injected)}`
    : '—'
  return `| ${date} | ${version} | ${formatNumber(data.sessionCount)} | ${formatNumber(data.measured)} | ${formatNumber(data.injected)} | ${formatNumber(data.saved)} | ${pair} |`
}

function summaryRowVersion(row) {
  const cells = row.split('|').map((cell) => cell.trim())
  return cells[2] ?? ''
}

function parseSummaryRows(inner) {
  return inner
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .filter((line) => !line.includes('检查日期'))
    .filter((line) => line.replace(/[|\s:-]/g, '') !== '')
}

function summaryBlock(rows) {
  return `${SUMMARY_BEGIN}\n${SUMMARY_HEADER}\n${rows.join('\n')}\n${SUMMARY_END}`
}

/**
 * Insert or replace one row in the top savings table.
 */
export function upsertSummaryRow(doc, row, version) {
  const start = doc.indexOf(SUMMARY_BEGIN)
  const end = doc.indexOf(SUMMARY_END, start)
  if (start >= 0 && end > start) {
    const inner = doc.slice(start + SUMMARY_BEGIN.length, end)
    const rows = parseSummaryRows(inner)
    const index = rows.findIndex((existing) => summaryRowVersion(existing) === version)
    if (index >= 0) rows[index] = row
    else rows.unshift(row)
    return doc.slice(0, start) + summaryBlock(rows) + doc.slice(end + SUMMARY_END.length)
  }
  if (start >= 0 || end >= 0) {
    throw new Error('summary table markers are incomplete')
  }
  const block = summaryBlock([row])
  const heading = doc.match(/^# .*$/m)
  if (heading && heading.index !== undefined) {
    const insertAt = heading.index + heading[0].length
    const before = doc.slice(0, insertAt)
    const after = doc.slice(insertAt).replace(/^\n+/, '')
    return `${before}\n\n${block}\n${after ? `\n${after}` : ''}`
  }
  return `${block}\n\n${doc}`
}

function parseArgs(argv) {
  const options = { dir: repoRoot, out: undefined, version: undefined, dryRun: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run') { options.dryRun = true; continue }
    if (arg === '-h' || arg === '--help') { options.help = true; continue }
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`)
    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined
    let value = inline
    if (value === undefined) {
      if (i + 1 >= argv.length) throw new Error(`${name} requires a value`)
      value = argv[++i]
    }
    if (name === '--dir') options.dir = value
    else if (name === '--out') options.out = value
    else if (name === '--version') options.version = value
    else throw new Error(`unknown option: ${name}`)
  }
  return options
}

function displayPath(file) {
  const rel = relative(process.cwd(), file)
  return rel && !rel.startsWith('..') ? rel : file
}

function printSummary(data) {
  const ratio = data.measured > 0 ? `${(data.injected / data.measured * 100).toFixed(2)}%` : '—'
  console.log(`sessions ${formatNumber(data.sessionCount)} · measured ${formatNumber(data.measured)} · injected ${formatNumber(data.injected)} (${ratio}) · saved ${formatNumber(data.saved)} · net ${formatNumber(data.net)}`)
  for (const warning of data.warnings) console.warn(`warning: ${warning}`)
}

function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
    return
  }
  if (options.help) {
    console.log(USAGE)
    return
  }

  try {
    const dir = resolve(options.dir)
    const out = options.out ? resolve(options.out) : join(dir, 'docs', 'SELF-USE-EVIDENCE.md')
    const version = normalizeVersion(options.version)
    const now = new Date()
    const data = collectEvidence(dir)
    const row = renderSummaryRow(data, { version, now })
    if (options.dryRun) {
      process.stdout.write(`${row}\n`)
      for (const warning of data.warnings) console.warn(`warning: ${warning}`)
      return
    }
    if (!existsSync(out)) {
      throw new Error(`output document not found: ${out} (create it first or pass --out)`)
    }
    const doc = readFileSync(out, 'utf8')
    const updated = upsertSummaryRow(doc, row, version)
    writeFileSync(out, updated, 'utf8')
    console.log(`updated summary ${version} in ${displayPath(out)}`)
    printSummary(data)
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main()
}
