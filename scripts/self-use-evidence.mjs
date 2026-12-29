#!/usr/bin/env node
/**
 * Generate the current self-use evidence block from the local token ledger.
 *
 * The report is written into `docs/SELF-USE-EVIDENCE.md` between the
 * `self-use-evidence:ledger` markers at the top. The archived historical
 * snapshots below are left untouched. This is a local pre-release step; CI
 * does not run it because the `.dshwolf/` data is not committed.
 *
 * Usage: node scripts/self-use-evidence.mjs --version <version>
 *        [--dir <workspace>] [--out <file>] [--dry-run]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

const SOURCE_LABELS = {
  session_digest: '会话摘要',
  instruction_reinjection: '指令重注入',
  anatomy_hint: 'anatomy 提示',
  self_read_governance: '自读治理',
  duplicate_read_denied: '拒绝重复读',
  bash_output_governor: 'bash 输出压缩',
}

const LEDGER_BEGIN = '<!-- self-use-evidence:ledger:begin -->'
const LEDGER_END = '<!-- self-use-evidence:ledger:end -->'

const USAGE = `usage: node scripts/self-use-evidence.mjs --version <version> [options]

  --version <version> expected release version, e.g. v0.15.0 (required; a bare
                      version like 0.15.0 is also accepted)
  --dir <workspace>   workspace containing .dshwolf/ (default: repo root)
  --out <file>        output Markdown file (default: <dir>/docs/SELF-USE-EVIDENCE.md)
  --dry-run           print the generated block without writing the file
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

function sourceText(sources, total) {
  if (sources.length === 0) return '—'
  return sources
    .map(({ key, tokens }) => {
      const name = SOURCE_LABELS[key] ?? key
      const pct = total > 0 ? `${(tokens / total * 100).toFixed(1)}%` : '—'
      return `${name} ${formatNumber(tokens)}（${pct}）`
    })
    .join('、')
}

/**
 * Render the top ledger block, including its begin/end markers.
 */
export function renderEvidenceBlock(data, { version, now = new Date() } = {}) {
  const stamp = localIso(now)
  const ratio = data.measured > 0 ? `${(data.injected / data.measured * 100).toFixed(2)}%` : '—'
  const lines = [
    LEDGER_BEGIN,
    '## 当前账本快照',
    '',
    `统计时点：${stamp}。${version ? `对应版本：${version}。` : ''}数据源：\`.dshwolf/token-ledger.json\`。`,
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    `| 会话数（lifetime.total_sessions） | ${formatNumber(data.sessionCount)} |`,
    `| 实测 token（sessions[].measured_tokens 合计） | ${formatNumber(data.measured)} |`,
    `| 注入 token（lifetime.injected_tokens） | ${formatNumber(data.injected)}（占实测 ${ratio}） |`,
    `| 节省 token（lifetime.saved_tokens，估算净值） | ${formatNumber(data.saved)} |`,
    `| 净节省（节省 − 注入） | ${formatNumber(data.net)} |`,
    `| 注入构成 | ${sourceText(data.injectedSources, data.injected)} |`,
    `| 节省构成 | ${sourceText(data.savedSources, data.saved)} |`,
    '',
    '口径见文末「口径与局限」。',
    '',
    '### 数据检查',
    '',
  ]
  if (data.warnings.length > 0) {
    lines.push('- 数据检查警告：')
    for (const warning of data.warnings) lines.push(`  - ${warning}`)
  } else {
    lines.push('- 无数据检查警告。')
  }
  lines.push(LEDGER_END)
  return lines.join('\n')
}

/**
 * Replace the top ledger block, or insert it right after the document title.
 */
export function upsertEvidenceBlock(doc, block) {
  const cleanBlock = block.trim()
  const start = doc.indexOf(LEDGER_BEGIN)
  if (start >= 0) {
    const endStart = doc.indexOf(LEDGER_END, start + LEDGER_BEGIN.length)
    if (endStart < 0) throw new Error('found ledger begin marker but no end marker')
    return doc.slice(0, start) + cleanBlock + doc.slice(endStart + LEDGER_END.length)
  }
  if (doc.includes(LEDGER_END)) throw new Error('found ledger end marker but no begin marker')
  const heading = doc.match(/^# .*$/m)
  if (heading && heading.index !== undefined) {
    const insertAt = heading.index + heading[0].length
    const before = doc.slice(0, insertAt)
    const after = doc.slice(insertAt).replace(/^\n+/, '')
    return `${before}\n\n${cleanBlock}\n${after ? `\n${after}` : ''}`
  }
  return `${cleanBlock}\n\n${doc}`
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
    const block = renderEvidenceBlock(data, { version, now })
    if (options.dryRun) {
      process.stdout.write(`${block}\n`)
      for (const warning of data.warnings) console.warn(`warning: ${warning}`)
      return
    }
    if (!existsSync(out)) {
      throw new Error(`output document not found: ${out} (create it first or pass --out)`)
    }
    const doc = readFileSync(out, 'utf8')
    const updated = upsertEvidenceBlock(doc, block)
    writeFileSync(out, updated, 'utf8')
    console.log(`updated ledger snapshot ${version} in ${displayPath(out)}`)
    printSummary(data)
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main()
}
