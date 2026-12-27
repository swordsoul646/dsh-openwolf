#!/usr/bin/env node
/**
 * Generate a self-use evidence snapshot from the local `.dshwolf/` brain.
 *
 * The report is written into `docs/SELF-USE-EVIDENCE.md`: a summary table at
 * the top, then one detailed snapshot block per release version. Re-running
 * the same version replaces both; a new version is inserted at the top of the
 * history. This is a local pre-release step; CI does not run it because the
 * `.dshwolf/` data is not committed.
 *
 * Usage: node scripts/self-use-evidence.mjs --version <version>
 *        [--dir <workspace>] [--out <file>] [--dry-run]
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

const SOURCE_LABELS = {
  session_digest: '会话摘要',
  instruction_reinjection: '指令重注入',
  anatomy_hint: 'anatomy 提示',
  self_read_governance: '自读治理',
}

const SUMMARY_BEGIN = '<!-- self-use-evidence:summary:begin -->'
const SUMMARY_END = '<!-- self-use-evidence:summary:end -->'
const SUMMARY_HEADER = [
  '| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 覆盖 token | 节省/注入 token |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
].join('\n')

const USAGE = `usage: node scripts/self-use-evidence.mjs --version <version> [options]

  --version <version> expected release version, e.g. v0.15.0 (required; a bare
                      version like 0.15.0 is also accepted)
  --dir <workspace>   workspace containing .dshwolf/ (default: repo root)
  --out <file>        output Markdown file (default: <dir>/docs/SELF-USE-EVIDENCE.md)
  --dry-run           print the summary row and snapshot without writing the file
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

function compact(value) {
  const n = num(value)
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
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

function markers(version) {
  return {
    begin: `<!-- self-use-evidence:begin ${version} -->`,
    end: `<!-- self-use-evidence:end ${version} -->`,
  }
}

/**
 * Collect the snapshot data from a workspace's `.dshwolf/` brain.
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
  const injected = sessions.reduce((sum, session) => sum + num(session?.injected_tokens), 0)
  const lifetimeInjected = num(lifetime.injected_tokens)
  const sessionCount = num(lifetime.total_sessions) || sessions.length
  if (lifetime.total_sessions !== undefined && num(lifetime.total_sessions) !== sessions.length) {
    warnings.push(
      `lifetime.total_sessions=${formatNumber(lifetime.total_sessions)} 与 sessions 行数=${formatNumber(sessions.length)} 不一致`,
    )
  }
  if (lifetimeInjected > 0 && injected !== lifetimeInjected) {
    warnings.push(
      `lifetime.injected_tokens=${formatNumber(lifetimeInjected)} 与 sessions 注入合计=${formatNumber(injected)} 不一致`,
    )
  }

  const sources = lifetime.injected_by_source && typeof lifetime.injected_by_source === 'object'
    ? lifetime.injected_by_source
    : {}
  const sourceList = Object.entries(sources)
    .map(([key, value]) => ({ key, tokens: num(value) }))
    .filter((source) => source.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
  const sourceTotal = sourceList.reduce((sum, source) => sum + source.tokens, 0)
  if (sourceTotal > 0 && injected > 0 && sourceTotal !== injected) {
    warnings.push(
      `injected_by_source 合计=${formatNumber(sourceTotal)} 与注入合计=${formatNumber(injected)} 不一致`,
    )
  }

  const indexPath = join(brainDir, 'anatomy-index.json')
  let index = null
  if (existsSync(indexPath)) {
    index = readJson(indexPath)
  } else {
    warnings.push(`未找到 ${indexPath}（索引覆盖按 0 计）`)
  }
  const indexFiles = index
    ? (Array.isArray(index.files) ? index.files : Object.values(index.files ?? {}))
    : []
  const indexTokens = indexFiles.reduce((sum, file) => sum + num(file?.tokens), 0)
  const indexFileCount = index ? (num(index.totalFiles) || indexFiles.length) : 0
  const indexLineCount = index
    ? (num(index.totalLines) || indexFiles.reduce((sum, file) => sum + num(file?.lines), 0))
    : 0

  const hooksDir = join(brainDir, 'hooks', 'sessions')
  let hookedSessions = 0
  let totalReads = 0
  let rangedReads = 0
  const touched = new Map()
  if (existsSync(hooksDir)) {
    for (const name of readdirSync(hooksDir)) {
      if (!name.endsWith('.json')) continue
      let state
      try {
        state = readJson(join(hooksDir, name))
      } catch {
        warnings.push(`无法解析 hook 会话文件：${name}`)
        continue
      }
      const filesRead = state?.files_read
      if (!filesRead || typeof filesRead !== 'object') continue
      const entries = Object.entries(filesRead)
      if (entries.length > 0) hookedSessions++
      for (const [path, record] of entries) {
        const rec = record && typeof record === 'object' ? record : {}
        totalReads += num(rec.count)
        rangedReads += num(rec.ranged)
        // Keep the last recorded token estimate for each file, as the
        // original manual snapshot did.
        touched.set(path, num(rec.tokens))
      }
    }
  } else {
    warnings.push(`未找到 ${hooksDir}（读取行为按 0 计）`)
  }

  const fullReads = Math.max(0, totalReads - rangedReads)
  const touchedTokens = [...touched.values()].reduce((sum, tokens) => sum + tokens, 0)
  const avgMeasured = sessionCount > 0 ? measured / sessionCount : 0
  const avgInjected = sessionCount > 0 ? injected / sessionCount : 0
  const roundedAvgInjected = Math.round(avgInjected)
  const upperBound = sessionCount > 0 && indexTokens > 0
    ? sessionCount * Math.max(0, indexTokens - roundedAvgInjected)
    : 0

  return {
    sessionCount,
    sessionsRows: sessions.length,
    measured,
    injected,
    lifetimeInjected,
    sources: sourceList,
    indexAvailable: index !== null,
    indexFileCount,
    indexLineCount,
    indexTokens,
    hookedSessions,
    totalReads,
    rangedReads,
    fullReads,
    touchedFiles: touched.size,
    touchedTokens,
    avgMeasured,
    avgInjected,
    upperBound,
    warnings,
  }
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
 * Render the one-line summary row shown at the top of the document.
 */
export function renderSummaryRow(data, { version, now = new Date() }) {
  const date = localIso(now).slice(0, 10)
  const coverage = data.indexAvailable ? formatNumber(data.indexTokens) : '—'
  const pair = data.injected > 0
    ? `${formatNumber(data.touchedTokens)} / ${formatNumber(data.injected)}`
    : '—'
  return `| ${date} | ${version} | ${formatNumber(data.sessionCount)} | ${formatNumber(data.measured)} | ${formatNumber(data.injected)} | ${coverage} | ${pair} |`
}

/**
 * Insert or replace one row in the top summary table.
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

/**
 * Render one snapshot block (including its begin/end markers).
 */
export function renderSnapshot(data, { version, now = new Date() }) {
  const stamp = localIso(now)
  const date = stamp.slice(0, 10)
  const lines = [
    markers(version).begin,
    `## ${version} — ${date}`,
    '',
    `统计时点：${stamp}。数据源：\`.dshwolf/token-ledger.json\`、\`.dshwolf/anatomy-index.json\`、\`.dshwolf/hooks/sessions/\`。`,
    '',
    '### 账本',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    `| 会话数（lifetime.total_sessions） | ${formatNumber(data.sessionCount)} |`,
    `| 实测 token（harness token meter） | ${formatNumber(data.measured)} |`,
    `| dsh-openwolf 注入 token | ${formatNumber(data.injected)}（占实测 ${data.measured > 0 ? `${(data.injected / data.measured * 100).toFixed(2)}%` : '—'}） |`,
    `| 每会话平均 | ${data.sessionCount > 0 ? `实测约 ${compact(data.avgMeasured)}；注入约 ${formatNumber(data.avgInjected)}` : '—'} |`,
    `| 索引覆盖 | ${data.indexAvailable ? `${formatNumber(data.indexFileCount)} 个文件 / ${formatNumber(data.indexLineCount)} 行 / 全文约 ${formatNumber(data.indexTokens)} token` : '—'} |`,
  ]

  const sourceText = data.sources.length > 0
    ? data.sources
      .map(({ key, tokens }) => {
        const name = SOURCE_LABELS[key] ?? key
        const pct = data.injected > 0 ? `${(tokens / data.injected * 100).toFixed(1)}%` : '—'
        return `${name} ${formatNumber(tokens)}（${pct}）`
      })
      .join('、')
    : '—'
  lines.push(`| 注入构成 | ${sourceText} |`, '', '### 读取行为', '')

  if (data.totalReads > 0) {
    lines.push(
      `- ${formatNumber(data.hookedSessions)} 个留存会话有读取记录；共 ${formatNumber(data.totalReads)} 次读取：**${formatNumber(data.rangedReads)} 次切片读（ranged），${formatNumber(data.fullReads)} 次全文读**。`,
      `- 触及 ${formatNumber(data.touchedFiles)} 个不同文件；若全部按整文件读取，成本为 **${formatNumber(data.touchedTokens)} token**（约 ${compact(data.touchedTokens)}）。这是“被替代的整文件读取成本”，不是精确的节省量。`,
      `- 量级速记：约 ${compact(data.injected)} 注入 token，对应约 ${compact(data.touchedTokens)} 的整文件读取需求由按需切片替代（口径见「口径与局限」）。`,
    )
  } else {
    lines.push('- 留存会话中没有文件读取记录。')
  }

  lines.push('', '### 备注', '')
  if (data.upperBound > 0) {
    lines.push(
      `- 理论整仓上限（仅量级参考）：${formatNumber(data.sessionCount)} × (${formatNumber(data.indexTokens)} − ${formatNumber(data.avgInjected)}) ≈ ${compact(data.upperBound)} token。`,
    )
  }
  if (data.warnings.length > 0) {
    lines.push('- 数据检查警告：')
    for (const warning of data.warnings) lines.push(`  - ${warning}`)
  } else {
    lines.push('- 无数据检查警告。')
  }
  lines.push(markers(version).end)
  return lines.join('\n')
}

/**
 * Insert a snapshot after the `## 快照历史` heading, or replace the snapshot
 * with the same version if it already exists.
 */
export function upsertSnapshot(doc, block, version) {
  const { begin, end } = markers(version)
  const cleanBlock = block.trim()
  const start = doc.indexOf(begin)
  if (start >= 0) {
    const endStart = doc.indexOf(end, start + begin.length)
    if (endStart < 0) throw new Error(`found begin marker for "${version}" but no end marker`)
    const before = doc.slice(0, start)
    const after = doc.slice(endStart + end.length).replace(/^\n+/, '')
    return after
      ? `${before}${cleanBlock}\n\n${after}`
      : `${before}${cleanBlock}\n`
  }

  const heading = '## 快照历史'
  const headingIndex = doc.indexOf(heading)
  if (headingIndex < 0) {
    return `${doc.trimEnd()}\n\n${heading}\n\n${cleanBlock}\n`
  }
  const lineEnd = doc.indexOf('\n', headingIndex + heading.length)
  const insertAt = lineEnd < 0 ? doc.length : lineEnd + 1
  const before = doc.slice(0, insertAt).replace(/\s+$/, '')
  const after = doc.slice(insertAt).replace(/^\n+/, '')
  return `${before}\n\n${cleanBlock}\n${after ? `\n${after}` : ''}`.replace(/\s+$/, '') + '\n'
}

function parseArgs(argv) {
  const options = { dir: repoRoot, out: undefined, version: undefined, dryRun: false, help: false }
  for (let i = 0; i < argv.length; i++) {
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
  console.log(`sessions ${formatNumber(data.sessionCount)} · measured ${formatNumber(data.measured)} · injected ${formatNumber(data.injected)} (${ratio})`)
  console.log(`reads ${formatNumber(data.totalReads)} (${formatNumber(data.rangedReads)} ranged) · touched ${formatNumber(data.touchedFiles)} files · full-read cost ${formatNumber(data.touchedTokens)}`)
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
    const summaryRow = renderSummaryRow(data, { version, now })
    const block = renderSnapshot(data, { version, now })
    if (options.dryRun) {
      process.stdout.write(`${summaryRow}\n\n${block}\n`)
      for (const warning of data.warnings) console.warn(`warning: ${warning}`)
      return
    }
    if (!existsSync(out)) {
      throw new Error(`output document not found: ${out} (create it first or pass --out)`)
    }
    const doc = readFileSync(out, 'utf8')
    const updated = upsertSnapshot(upsertSummaryRow(doc, summaryRow, version), block, version)
    writeFileSync(out, updated, 'utf8')
    console.log(`updated snapshot ${version} in ${displayPath(out)}`)
    printSummary(data)
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main()
}
