/**
 * The standalone local dashboard server — an independent implementation of
 * the reference project's dashboard: binds 127.0.0.1, requires a token
 * (timing-safe) for every request, and serves a deep-linkable single-page
 * panel over the `.dshwolf/` brain data (tokens, context health, anatomy,
 * handoff, bugs). Zero dependencies: node:http + node:crypto.
 *
 * @module dsh-openwolf/dashboard
 */

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  WolfBrain, estimateTokens, type Ledger,
  DEFAULT_RESCAN_INTERVAL_HOURS, DEFAULT_SESSION_DIGEST_BUDGET_TOKENS,
} from './brain.ts'
import { scanCodebase, refreshMapFromIndex, DEFAULT_IGNORE_PATTERNS } from './scanner.ts'
import { currentGitHead, anatomyStaleReason, extractSection, parseFrontmatter } from './digest.ts'
import type { CodeMap, ScanOptions } from './types.ts'

/** Dashboard server options. */
export interface DashboardOptions {
  brain: WolfBrain
  /** Shared-secret token; every request must send it as `?token=` or `Authorization: Bearer`. */
  token: string
  /** Bind host (default 127.0.0.1). */
  host?: string
  /** Bind port (default 3310). */
  port?: number
  /** Brain-file poll interval for SSE refresh detection (default 2000ms). */
  ssePollMs?: number
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

/** The single-page dashboard HTML (self-contained, no external assets). */
export function dashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>dsh-openwolf dashboard</title>
<style>
  :root { --bg:#0e1116; --panel:#171c24; --line:#232a35; --fg:#dbe4f0; --muted:#8b97a8; --accent:#4d6bfe; --ok:#35c07a; --warn:#e6a23c; --bad:#e55b5b; }
  * { box-sizing:border-box; }
  body { margin:0; font:14px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace; background:var(--bg); color:var(--fg); }
  header { padding:14px 20px; border-bottom:1px solid var(--line); display:flex; gap:14px; align-items:baseline; }
  header h1 { font-size:15px; margin:0; color:var(--accent); }
  header a { color:var(--muted); text-decoration:none; font-size:12px; }
  header a.active { color:var(--fg); }
  main { padding:20px; display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); }
  section { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:14px; }
  section h2 { margin:0 0 10px; font-size:12px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); }
  .muted { color:var(--muted); } .ok { color:var(--ok); } .warn { color:var(--warn); } .bad { color:var(--bad); }
  table { width:100%; border-collapse:collapse; font-size:12px; }
  th,td { text-align:left; padding:4px 6px; border-bottom:1px solid var(--line); }
  th { color:var(--muted); font-weight:normal; }
  code { background:#0b0e13; padding:1px 4px; border-radius:4px; }
  pre { white-space:pre-wrap; font-size:12px; }
</style>
</head>
<body>
<header>
  <h1>dsh-openwolf</h1>
  <a href="#overview" id="nav-overview">overview</a>
  <a href="#tokens" id="nav-tokens">tokens</a>
  <a href="#health" id="nav-health">context health</a>
  <a href="#anatomy" id="nav-anatomy">anatomy</a>
  <a href="#handoff" id="nav-handoff">handoff</a>
  <a href="#activity" id="nav-activity">activity</a>
  <a href="#cron" id="nav-cron">cron</a>
  <a href="#bugs" id="nav-bugs">bugs</a>
  <span id="live" class="muted" title="re-renders the active panel every 30s">live · 30s</span>
</header>
<main id="main"><section><h2>loading…</h2></section></main>
<script>
const TOKEN = new URLSearchParams(location.search).get('token') || localStorage.getItem('wolf-token') || '';
if (!TOKEN && location.search.includes('token=')) localStorage.setItem('wolf-token', TOKEN);
const H = { 'Authorization': 'Bearer ' + TOKEN };
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
async function get(path) {
  const r = await fetch('/api' + path, { headers: H });
  if (r.status === 401) throw new Error('unauthorized — start with --token and pass ?token=' + TOKEN);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function section(title, body) { const s = document.createElement('section'); s.appendChild(el('h2', title)); s.appendChild(body); return s; }
function kv(list) { const t = document.createElement('table'); for (const [k, v] of list) { const tr = document.createElement('tr'); tr.appendChild(el('td', k)); tr.appendChild(el('td', String(v))); t.appendChild(tr); } return t; }
async function renderTokens() {
  const d = await get('/report');
  main.innerHTML = '';
  const injected = d.injectedTokens || 0;
  const saved = d.savedTokens || 0;
  const measured = d.measuredTokens || 0;
  const overhead = typeof d.overheadRatio === 'number'
    ? (d.overheadRatio * 100).toFixed(1) + '% of measured'
    : (measured > 0 ? (injected / measured * 100).toFixed(1) + '% of measured' : 'n/a');
  const sourceRows = Object.entries(d.injectedBySource || {}).sort((a, b) => b[1] - a[1]);
  const savedSourceRows = Object.entries(d.savedBySource || {}).sort((a, b) => b[1] - a[1]);
  main.appendChild(section('Tokens', kv([
    ['sessions', d.totalSessions], ['measured', d.measuredTokens + ' tok'],
    ['estimated', d.estimatedTokens + ' tok'],
    ['injected by openwolf', injected + ' tok'],
    ['saved by openwolf (est.)', saved + ' tok'],
    ['overhead vs measured', overhead],
    ...sourceRows.map(([source, tokens]) => ['injected · ' + source, tokens + ' tok']),
    ...savedSourceRows.map(([source, tokens]) => ['saved · ' + source, tokens + ' tok']),
    ...(d.sessions || []).slice(-5).map(s => ['session ' + String(s.session_id).slice(0, 8), (s.measured_tokens ?? 0) + ' tok · ' + (s.agent ?? '')]),
  ])));
}
async function renderHealth() {
  const d = await get('/context-health');
  main.innerHTML = '';
  const s = d.scan || {};
  main.appendChild(section('Context health', kv([
    ['status', d.ok ? 'healthy' : 'attention'],
    ['scan', s.lastScanned || 'never'],
    ['scan age', (typeof s.ageHours === 'number') ? s.ageHours + 'h' : 'n/a'],
    ['fresh', s.fresh ? 'yes' : 'no'],
    ['files', s.totalFiles], ['lines', s.totalLines],
    ['git HEAD moved', s.gitHeadMoved ? '⚠ yes' : 'no'],
    ['staleness', s.staleReason || 'none'],
    ['partial scan', s.partial ? '⚠ yes' : 'no'],
  ])));
  const b = d.budgets || {};
  const st = b.state || {};
  main.appendChild(section('Budgets', kv([
    ['digest budget', b.digestTokens + ' tok'],
    ['rescan interval', b.rescanIntervalHours + 'h'],
    ['STATUS.md', st.statusTokens + ' / ' + st.statusBudgetTokens + ' tok' + (st.statusOverBudget ? ' ⚠ over' : '')],
    ['next phase filled', (d.handoff && d.handoff.nextPhaseFilled) ? 'yes' : 'no'],
  ])));
  const inj = d.injection || {};
  const sourceRows = Object.entries(inj.bySource || {}).sort((a, b) => b[1] - a[1]);
  const injRows = [
    ['injected tokens', (inj.injectedTokens || 0) + ' tok'],
    ['saved tokens (est.)', (inj.savedTokens || 0) + ' tok'],
    ['measured tokens', (inj.measuredTokens || 0) + ' tok'],
    ['overhead ratio', typeof inj.overheadRatio === 'number' ? (inj.overheadRatio * 100).toFixed(1) + '%' : 'n/a'],
  ];
  for (const row of sourceRows) injRows.push(['source · ' + row[0], row[1] + ' tok']);
  main.appendChild(section('Injection overhead', kv(injRows)));
  const ses = d.sessions || {};
  main.appendChild(section('Sessions', kv([
    ['sessions', ses.total], ['ledger rows', ses.tracked],
    ['state files', ses.stateFiles], ['latest state', ses.latestStateAt || 'never'],
  ])));
  const warnBox = document.createElement('div');
  const warnings = d.warnings || [];
  if (warnings.length) { for (const line of warnings) warnBox.appendChild(el('div', '⚠ ' + line, 'warn')); }
  else warnBox.appendChild(el('div', 'no warnings', 'ok'));
  main.appendChild(section('Warnings', warnBox));
}
async function renderAnatomy() {
  const d = await get('/anatomy');
  main.innerHTML = '';
  const pre = el('pre'); pre.textContent = d.markdown; main.appendChild(section('Anatomy', pre));
}
async function renderHandoff() {
  const d = await get('/status');
  main.innerHTML = '';
  const pre = el('pre'); pre.textContent = d.statusMarkdown || '(empty)';
  main.appendChild(section('STATUS.md handoff', pre));
}
async function renderOverview() {
  const d = await get('/status');
  main.innerHTML = '';
  main.appendChild(section('Overview', kv([
    ['workspace', d.root || '—'], ['files', d.totalFiles], ['lines', d.totalLines],
    ['last scan', d.lastScanned || 'never'], ['git HEAD', (d.gitHead || '—').slice(0, 12)],
  ])));
}
async function renderActivity() {
  const d = await get('/memory');
  main.innerHTML = '';
  const list = document.createElement('div');
  // Parse memory.md table rows without backticks: | time | action | files | outcome | tokens |
  for (const row of (d.markdown || '').split('\\n')) {
    const parts = row.split('|').map((s) => s.trim());
    if (parts.length >= 6 && /^\\d{4}-\\d{2}-\\d{2}/.test(parts[1] || '')) {
      list.appendChild(el('div', parts[1] + '  ' + parts[2] + '  ' + parts[3] + '  (' + parts[4] + ')', 'muted'));
    }
  }
  if (!list.childNodes.length) list.appendChild(el('div', '(no activity logged yet)', 'muted'));
  main.appendChild(section('Activity timeline', list));
}
async function renderCron() {
  const d = await get('/cron');
  main.innerHTML = '';
  const list = document.createElement('div');
  for (const t of (d.tasks || [])) {
    list.appendChild(el('div', '⏱ ' + t.id + ' ' + t.name + '  "' + t.expr + '" → ' + t.action + ' ' + (t.enabled ? '' : '(disabled)')));
    if (t.last_run) list.appendChild(el('div', '   last ' + t.last_run.slice(0, 16) + ' ' + (t.last_status || ''), 'muted'));
  }
  if (!(d.tasks || []).length) list.appendChild(el('div', '(no cron tasks)', 'muted'));
  main.appendChild(section('Cron tasks', list));
}
async function renderBugs() {
  const d = await get('/bugs');
  main.innerHTML = '';
  const list = document.createElement('div');
  for (const b of (d.bugs || []).slice().reverse()) {
    list.appendChild(el('div', '❌ ' + b.error_message + '  →  ' + b.fix));
    if (b.file) list.appendChild(el('div', '   ' + b.file, 'muted'));
  }
  main.appendChild(section('Buglog (' + (d.bugs || []).length + ')', list));
}
const PANELS = { '#overview': renderOverview, '#tokens': renderTokens, '#health': renderHealth, '#anatomy': renderAnatomy, '#handoff': renderHandoff, '#activity': renderActivity, '#cron': renderCron, '#bugs': renderBugs };
let refreshing = false;
async function boot() {
  const run = PANELS[location.hash] || renderOverview;
  try { await run(); } catch (e) {
    main.innerHTML = '';
    main.appendChild(section('error', el('pre', String(e && e.message || e))));
  }
}
window.addEventListener('hashchange', boot);
boot();
// Live view: prefer Server-Sent Events (instant refresh when brain files
// change); fall back to a 30s poll if the SSE stream cannot connect. Both
// pause while the tab is hidden or a refresh is in flight.
function refreshNow() {
  if (document.hidden || refreshing) return;
  refreshing = true;
  boot().finally(() => { refreshing = false; });
}
let pollTimer = null;
function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(refreshNow, 30000);
}
function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
let sse = null;
try {
  sse = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN));
  sse.addEventListener('refresh', refreshNow);
  sse.onopen = stopPoll; // SSE is live; the poll is only a fallback
  sse.onerror = startPoll; // connection dropped → poll covers; EventSource reconnects on its own
} catch (e) { sse = null; startPoll(); }
</script>
</body>
</html>
`
}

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

/** Token report data shared by the standalone dashboard and the DSH panel route. */
export async function dashboardReportData(brain: WolfBrain) {
  const ledger = await brain.readLedger()
  const injectedTokens = ledger.sessions.reduce((s, x) => s + (x.injected_tokens ?? 0), 0)
  const savedTokens = ledger.lifetime.saved_tokens
    ?? ledger.sessions.reduce((s, x) => s + (x.saved_tokens ?? 0), 0)
  const measuredTokens = ledger.sessions.reduce((s, x) => s + (x.measured_tokens ?? 0), 0)
  return {
    totalSessions: ledger.lifetime.total_sessions,
    measuredTokens,
    estimatedTokens: ledger.sessions.reduce((s, x) => s + (x.estimated_tokens ?? 0), 0),
    injectedTokens,
    injectedBySource: sourceTotals(ledger),
    savedTokens,
    savedBySource: savedSourceTotals(ledger),
    overheadRatio: measuredTokens > 0 ? injectedTokens / measuredTokens : null,
    sessions: ledger.sessions.slice(-10),
  }
}

/** Context-health data shared by the standalone dashboard and the DSH panel route. */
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
  const measuredTokens = ledger.sessions.reduce((s, x) => s + (x.measured_tokens ?? 0), 0)
  const estimatedTokens = ledger.sessions.reduce((s, x) => s + (x.estimated_tokens ?? 0), 0)
  const injectedTokens = ledger.sessions.reduce((s, x) => s + (x.injected_tokens ?? 0), 0)
  const savedTokens = ledger.lifetime.saved_tokens
    ?? ledger.sessions.reduce((s, x) => s + (x.saved_tokens ?? 0), 0)
  const bySource = sourceTotals(ledger)
  const savedBySource = savedSourceTotals(ledger)
  const overheadRatio = measuredTokens > 0 ? injectedTokens / measuredTokens : null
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
    injection: { injectedTokens, savedTokens, measuredTokens, estimatedTokens, overheadRatio, bySource, savedBySource },
    sessions: {
      total: ledger.lifetime.total_sessions,
      tracked: ledger.sessions.length,
      stateFiles: sessionState.stateFiles,
      latestStateAt: sessionState.latestStateAt,
    },
    warnings,
  }
}

/** Options for one scan (dashboard reads a fresh snapshot). */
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

/** Anatomy markdown shared by the standalone dashboard and the DSH panel route. */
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

/** The dashboard server handle. */
export interface DashboardServer {
  port: number
  url: string
  close: () => Promise<void>
}

/** Brain files whose changes should push a live `refresh` event. */
const WATCHED_BRAIN_FILES = [
  'token-ledger.json', 'memory.md', 'STATUS.md', 'buglog.json',
  'cron-tasks.json', 'anatomy-index.json', 'hooks/_scan-state.json',
  'hooks/_session.json', // legacy shared session file, still written by empty-session writes
]

/** Brain directories whose file changes push a live `refresh` event. */
const WATCHED_BRAIN_DIRS = ['hooks/sessions']

/** Brain-file mtime poll interval (the SSE push backend). */
const SSE_POLL_MS = 2_000

/** Start the dashboard server. Resolves once listening. */
export async function startDashboard(options: DashboardOptions): Promise<DashboardServer> {
  const { brain, token, host = '127.0.0.1', port = 3310, ssePollMs = SSE_POLL_MS } = options
  const sseClients = new Set<ServerResponse>()
  const brainMtimes = new Map<string, number>()
  const brainDirSignatures = new Map<string, string>()
  // Poll the small set of brain files and push a refresh event to every open
  // SSE client whenever an mtime changes (zero-dep change detection).
  const pollBrain = async (): Promise<void> => {
    for (const rel of WATCHED_BRAIN_FILES) {
      let mtime = 0
      try {
        mtime = (await stat(join(brain.dir, rel))).mtimeMs
      } catch {
        mtime = 0
      }
      if (brainMtimes.get(rel) !== mtime) {
        brainMtimes.set(rel, mtime)
        if (mtime > 0 && sseClients.size > 0) {
          const data = JSON.stringify({ at: new Date().toISOString(), file: rel })
          for (const client of sseClients) client.write(`event: refresh\ndata: ${data}\n\n`)
        }
      }
    }
    // Per-session state lives in hooks/sessions/*.json; watch the directory as
    // a whole (file count + latest mtime) so writes to any session refresh the
    // page, including sessions that did not exist when the server started.
    for (const rel of WATCHED_BRAIN_DIRS) {
      let signature = ''
      try {
        const dir = join(brain.dir, rel)
        const names = (await readdir(dir)).filter((name) => name.endsWith('.json'))
        let latest = 0
        for (const name of names) {
          try {
            latest = Math.max(latest, (await stat(join(dir, name))).mtimeMs)
          } catch {
            // removed between readdir and stat
          }
        }
        if (names.length > 0) signature = `${names.length}:${latest}`
      } catch {
        signature = ''
      }
      const previous = brainDirSignatures.get(rel)
      if (previous !== signature) {
        brainDirSignatures.set(rel, signature)
        const changed = signature !== '' || (previous ?? '') !== ''
        if (changed && sseClients.size > 0) {
          const data = JSON.stringify({ at: new Date().toISOString(), file: rel })
          for (const client of sseClients) client.write(`event: refresh\ndata: ${data}\n\n`)
        }
      }
    }
  }
  const sseTimer = setInterval(() => { void pollBrain() }, ssePollMs)
  sseTimer.unref?.() // the listening socket keeps the process alive; never block exit
  const server: Server = createServer(async (req, res) => {
    const respond = (code: number, body: unknown, contentType = 'application/json') => {
      res.writeHead(code, { 'content-type': contentType, 'cache-control': 'no-store' })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    const authed = () => {
      const q = new URL(req.url ?? '/', 'http://localhost').searchParams.get('token') ?? ''
      const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : ''
      return timingSafeEqualStr(token, q) || timingSafeEqualStr(token, bearer)
    }
    try {
      if (!authed()) return respond(401, { error: 'unauthorized' })
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      if (pathname === '/' || pathname === '/index.html') {
        return respond(200, dashboardHtml(), 'text/html; charset=utf-8')
      }
      if (pathname === '/api/report') {
        return respond(200, await dashboardReportData(brain))
      }
      if (pathname === '/api/context-health') {
        return respond(200, await dashboardContextHealthData(brain))
      }
      if (pathname === '/api/status') {
        const state = await brain.readScanState()
        const head = await currentGitHead(brain.root)
        const statusMarkdown = await brain.readStatus()
        const stale = await anatomyStaleReason(brain, DEFAULT_RESCAN_INTERVAL_HOURS)
        return respond(200, {
          root: brain.root,
          lastScanned: state.last_scanned ?? null,
          totalFiles: state.total_files ?? 0,
          totalLines: state.total_lines ?? 0,
          gitHead: state.git_head ?? null,
          gitHeadMoved: state.git_head !== undefined && head !== null && state.git_head !== head,
          staleReason: stale,
          digestBudget: DEFAULT_SESSION_DIGEST_BUDGET_TOKENS,
          statusMarkdown,
        })
      }
      if (pathname === '/api/anatomy') {
        return respond(200, await dashboardAnatomyData(brain))
      }
      if (pathname === '/api/bugs') {
        return respond(200, await dashboardBugsData(brain))
      }
      if (pathname === '/api/memory') {
        return respond(200, { markdown: await brain.readText(`${brain.dir}/memory.md`) })
      }
      if (pathname === '/api/cron') {
        return respond(200, { tasks: await brain.readCronTasks() })
      }
      if (pathname === '/api/events') {
        // Server-Sent Events: keep the connection open and push `refresh`
        // events when any watched brain file changes on disk.
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        })
        res.write('retry: 2000\n\n') // tell the client to reconnect fast after drops
        sseClients.add(res)
        req.on('close', () => sseClients.delete(res))
        return
      }
      return respond(404, { error: 'not found' })
    } catch (err) {
      respond(500, { error: err instanceof Error ? err.message : String(err) })
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })
  const addr = server.address() as AddressInfo
  return {
    port: addr.port,
    url: `http://${host}:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(sseTimer)
        for (const client of sseClients) {
          try {
            client.end()
          } catch {
            // already closed
          }
        }
        sseClients.clear()
        server.close(() => resolve())
      }),
  }
}
