/**
 * Read-only data builders for the in-app OpenWolf dashboard panel.
 *
 * These back the same-origin `/openwolf/api/*` routes registered on DSH's own
 * web server. The DSH side panel is the only front end.
 *
 * @module dsh-openwolf/dashboard-data
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  WolfBrain, estimateTokens, type Ledger,
  DEFAULT_RESCAN_INTERVAL_HOURS, DEFAULT_SESSION_DIGEST_BUDGET_TOKENS,
  LEDGER_SESSION_CAP,
} from './brain.ts'
import { scanCodebase, refreshMapFromIndex, DEFAULT_IGNORE_PATTERNS } from './scanner.ts'
import { currentGitHead, anatomyStaleReason, extractSection, parseFrontmatter } from './digest.ts'
import type { CodeMap, ScanOptions } from './types.ts'

/** Injection overhead ratio above which context health warns (25% of measured). */
const OVERHEAD_WARN_RATIO = 0.25

/** Prefer the lifetime roll-up; fall back to summing retained session rows. */
function sourceTotals(ledger: Ledger): Record<string, number> {
  const lifetime = ledger.lifetime.injected_by_source
  if (lifetime !== undefined && Object.keys(lifetime).length > 0) return lifetime
  const totals: Record<string, number> = {}
  for (const session of ledger.sessions) {
    for (const [source, tokens] of Object.entries(session.injected_by_source ?? {})) {
      totals[source] = (totals[source] ?? 0) + tokens
    }
  }
  return totals
}

/** Prefer the lifetime roll-up; fall back to summing retained session rows. */
function savedSourceTotals(ledger: Ledger): Record<string, number> {
  const lifetime = ledger.lifetime.saved_by_source
  if (lifetime !== undefined && Object.keys(lifetime).length > 0) return lifetime
  const totals: Record<string, number> = {}
  for (const session of ledger.sessions) {
    for (const [source, tokens] of Object.entries(session.saved_by_source ?? {})) {
      totals[source] = (totals[source] ?? 0) + tokens
    }
  }
  return totals
}

/** Sum per-session fields over the retained ledger window. */
function sessionWindowTotals(ledger: Ledger) {
  const sum = (field: 'injected_tokens' | 'saved_tokens' | 'measured_tokens' | 'estimated_tokens'): number =>
    ledger.sessions.reduce((total, session) => total + (session[field] ?? 0), 0)
  const injectedTokens = sum('injected_tokens')
  const measuredTokens = sum('measured_tokens')
  return {
    injectedTokens,
    savedTokens: sum('saved_tokens'),
    measuredTokens,
    estimatedTokens: sum('estimated_tokens'),
    overheadRatio: measuredTokens > 0 ? injectedTokens / measuredTokens : null,
  }
}

/**
 * Lifetime totals (sessions, injected, saved) plus the retained-session window
 * used for measured/estimated tokens and the overhead ratio. Lifetime fields
 * fall back to the retained rows for ledgers written before they existed.
 */
function ledgerTotals(ledger: Ledger) {
  const window = sessionWindowTotals(ledger)
  return {
    totalSessions: ledger.lifetime.total_sessions,
    injectedTokens: ledger.lifetime.injected_tokens ?? window.injectedTokens,
    savedTokens: ledger.lifetime.saved_tokens ?? window.savedTokens,
    injectedBySource: sourceTotals(ledger),
    savedBySource: savedSourceTotals(ledger),
    window: {
      retainedSessions: ledger.sessions.length,
      sessionCap: LEDGER_SESSION_CAP,
      ...window,
    },
  }
}

/** Summarize the STATUS.md handoff for the context-health endpoint. */
function statusHandoffSummary(markdown: string, budgetTokens: number): {
  present: boolean
  nextPhaseFilled: boolean
  tokens: number
  overBudget: boolean
} {
  const present = markdown.trim() !== ''
  const section = extractSection(parseFrontmatter(markdown).body, /^## 🚀/)
  const body = section.split(/\r?\n/).slice(1).join('\n').trim()
  const nextPhaseFilled =
    body !== '' &&
    !/^_.*_$/s.test(body) &&
    !/Describe the next phase here/i.test(body) &&
    !/^(todo|tbd|placeholder)$/i.test(body)
  const tokens = present ? estimateTokens(markdown, 'prose') : 0
  return { present, nextPhaseFilled, tokens, overBudget: present && tokens > budgetTokens }
}

/** Count per-session state files and report the most recent activity. */
async function summarizeSessionState(brain: WolfBrain): Promise<{ stateFiles: number; latestStateAt: string | null }> {
  const dir = join(brain.dir, 'hooks/sessions')
  let stateFiles = 0
  let latest = 0
  try {
    for (const name of await readdir(dir)) {
      if (!name.endsWith('.json')) continue
      stateFiles += 1
      try {
        latest = Math.max(latest, (await stat(join(dir, name))).mtimeMs)
      } catch {
        // file removed between readdir and stat
      }
    }
  } catch {
    // no sessions directory yet
  }
  return { stateFiles, latestStateAt: latest > 0 ? new Date(latest).toISOString() : null }
}

/** Token report data for the DSH panel route. */
export async function dashboardReportData(brain: WolfBrain) {
  const ledger = await brain.readLedger()
  const totals = ledgerTotals(ledger)
  return {
    totalSessions: totals.totalSessions,
    measuredTokens: totals.window.measuredTokens,
    estimatedTokens: totals.window.estimatedTokens,
    injectedTokens: totals.injectedTokens,
    injectedBySource: totals.injectedBySource,
    savedTokens: totals.savedTokens,
    savedBySource: totals.savedBySource,
    overheadRatio: totals.window.overheadRatio,
    window: totals.window,
    sessions: ledger.sessions.slice(-10),
  }
}

/** Context-health data for the DSH panel route. */
export async function dashboardContextHealthData(
  brain: WolfBrain,
  rescanIntervalHours: number = DEFAULT_RESCAN_INTERVAL_HOURS,
) {
  const [state, config, head, statusMarkdown, ledger, sessionState] = await Promise.all([
    brain.readScanState(),
    brain.readConfig(),
    currentGitHead(brain.root),
    brain.readStatus(),
    brain.readLedger(),
    summarizeSessionState(brain),
  ])
  const staleReason = await anatomyStaleReason(brain, rescanIntervalHours)
  const totals = ledgerTotals(ledger)
  const { measuredTokens, estimatedTokens, overheadRatio } = totals.window
  const { injectedTokens, savedTokens, injectedBySource: bySource, savedBySource } = totals
  const statusBudget =
    config.openwolf.context.state_budgets?.['STATUS.md'] ??
    DEFAULT_SESSION_DIGEST_BUDGET_TOKENS
  const handoff = statusHandoffSummary(statusMarkdown, statusBudget)
  const lastScanned = state.last_scanned ?? null
  const scannedMs = lastScanned !== null ? new Date(lastScanned).getTime() : Number.NaN
  const ageHours = Number.isFinite(scannedMs) ? Math.max(0, (Date.now() - scannedMs) / 3_600_000) : null
  const warnings: string[] = []
  if (lastScanned === null) warnings.push('no code-map scan recorded yet — run a refresh')
  else if (staleReason !== null) warnings.push(`code map may be stale: ${staleReason}`)
  if (state.partial === true) warnings.push('the last scan was partial (file cap or skipped files)')
  if (!handoff.nextPhaseFilled) warnings.push('STATUS.md has no filled "## 🚀 Next phase" handoff yet')
  if (handoff.overBudget) warnings.push(`STATUS.md is ${handoff.tokens} tokens, over its ${statusBudget}-token budget`)
  if (overheadRatio !== null && overheadRatio > OVERHEAD_WARN_RATIO) {
    warnings.push(`injected context is ${Math.round(overheadRatio * 100)}% of measured tokens`)
  }
  return {
    ok: warnings.length === 0,
    status: warnings.length === 0 ? 'healthy' : 'attention',
    checkedAt: new Date().toISOString(),
    scan: {
      lastScanned,
      ageHours: ageHours === null ? null : Math.round(ageHours * 10) / 10,
      fresh: lastScanned !== null && staleReason === null,
      staleReason,
      gitHead: state.git_head ?? null,
      gitHeadMoved: state.git_head !== undefined && head !== null && state.git_head !== head,
      totalFiles: state.total_files ?? 0,
      totalLines: state.total_lines ?? 0,
      partial: state.partial === true,
    },
    budgets: {
      digestTokens: DEFAULT_SESSION_DIGEST_BUDGET_TOKENS,
      rescanIntervalHours,
      perAgent: config.openwolf.context.budgets ?? {},
      state: {
        statusTokens: handoff.tokens,
        statusBudgetTokens: statusBudget,
        statusOverBudget: handoff.overBudget,
      },
    },
    handoff: {
      statusPresent: handoff.present,
      nextPhaseFilled: handoff.nextPhaseFilled,
    },
    injection: {
      injectedTokens, savedTokens, measuredTokens, estimatedTokens, overheadRatio,
      bySource, savedBySource, window: totals.window,
    },
    sessions: {
      total: ledger.lifetime.total_sessions,
      tracked: ledger.sessions.length,
      stateFiles: sessionState.stateFiles,
      latestStateAt: sessionState.latestStateAt,
    },
    warnings,
  }
}

/** Options for one scan (the panel reads a fresh snapshot). */
function scanOptions(): ScanOptions {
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

/** Anatomy markdown for the DSH panel route. */
export async function dashboardAnatomyData(brain: WolfBrain) {
  // Incremental: reuse the durable index, re-analyze only drifted files.
  const index = await brain.readAnatomyIndex()
  let map: CodeMap
  if (index !== null && index.files.length > 0) {
    map = (await refreshMapFromIndex(brain.root, index, scanOptions())).map
  } else {
    map = await scanCodebase(brain.root, scanOptions())
  }
  return { markdown: brain.renderAnatomy(map) }
}

/** Activity rows parsed from memory.md for the dashboard timeline. */
export async function dashboardActivityData(brain: WolfBrain) {
  const markdown = await brain.readText(`${brain.dir}/memory.md`)
  const rows: Array<{ time: string; action: string; files: string; outcome: string; tokens: string }> = []
  for (const line of markdown.split(/\r?\n/)) {
    const parts = line.split('|').map((s) => s.trim())
    if (parts.length >= 6 && /^\d{4}-\d{2}-\d{2}/.test(parts[1] ?? '')) {
      rows.push({
        time: parts[1] ?? '',
        action: parts[2] ?? '',
        files: parts[3] ?? '',
        outcome: parts[4] ?? '',
        tokens: parts[5] ?? '',
      })
    }
  }
  return { rows }
}

/** Recent buglog entries for the dashboard bug list. */
export async function dashboardBugsData(brain: WolfBrain) {
  const log = await brain.readBuglog()
  return { bugs: log.bugs.slice(-50) }
}
