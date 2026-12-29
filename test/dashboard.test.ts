import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startDashboard, dashboardHtml } from '../src/dashboard.ts'
import { WolfBrain } from '../src/brain.ts'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Script } from 'node:vm'

let dir = ''
let brain: WolfBrain
let server: { url: string; close: () => Promise<void> }
let cleanup: () => Promise<void> = async () => {}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openwolf-dash-'))
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src/app.ts'), 'export function app() { return 1 }\n')
  brain = new WolfBrain(dir, '.dshwolf')
  await brain.ensure()
  await brain.recordSessionUsage('sess-1', 'deepseek-v4-flash', 12345)
  await brain.recordSaving('sess-1', 'duplicate_read_denied', 400)
  server = await startDashboard({ brain, token: 'secret123', port: 0 })
  cleanup = () => rm(dir, { recursive: true, force: true })
})

after(async () => {
  await server.close()
  await cleanup()
})

test('dashboard rejects unauthenticated requests', async () => {
  const res = await fetch(`${server.url}/api/report`)
  assert.equal(res.status, 401)
  const res2 = await fetch(`${server.url}/api/report?token=wrong`)
  assert.equal(res2.status, 401)
})

test('dashboard serves the HTML page and report endpoint', async () => {
  const html = await fetch(`${server.url}/?token=secret123`)
  assert.equal(html.status, 200)
  const text = await html.text()
  assert.ok(text.includes('dsh-openwolf'), 'page title')
  assert.ok(text.includes('#anatomy') && text.includes('#activity') && text.includes('#cron') && text.includes('#overview'), 'deep-linkable panels')

  const report = await (await fetch(`${server.url}/api/report?token=secret123`)).json()
  assert.equal(report.totalSessions, 1)
  assert.equal(report.measuredTokens, 12345)
  assert.equal(report.savedTokens, 400)
  assert.equal(report.savedBySource.duplicate_read_denied, 400)
})

test('dashboard status and anatomy endpoints', async () => {
  const status = await (await fetch(`${server.url}/api/status?token=secret123`)).json()
  assert.equal(status.totalFiles, 0) // no scan yet
  assert.equal(typeof status.digestBudget, 'number')
  const anat = await (await fetch(`${server.url}/api/anatomy?token=secret123`)).json()
  assert.ok(anat.markdown.includes('src/app.ts'), 'anatomy lists the fixture file')
  const bugs = await (await fetch(`${server.url}/api/bugs?token=secret123`)).json()
  assert.deepEqual(bugs.bugs, [])
  const cron = await (await fetch(`${server.url}/api/cron?token=secret123`)).json()
  assert.deepEqual(cron.tasks, [])
  assert.equal((await fetch(`${server.url}/api/nope?token=secret123`)).status, 404)
})

test('dashboard context-health endpoint summarizes scan, budgets, injection and sessions', async () => {
  assert.equal((await fetch(`${server.url}/api/context-health`)).status, 401)
  await brain.recordInjection('sess-1', 'digest', 250)
  await brain.updateSession('health-session', () => {})
  const h = await (await fetch(`${server.url}/api/context-health?token=secret123`)).json()
  assert.equal(h.scan.lastScanned, null) // no scan yet
  assert.equal(h.scan.fresh, false)
  assert.equal(h.scan.totalFiles, 0)
  assert.equal(h.budgets.digestTokens, 1500)
  assert.equal(h.budgets.rescanIntervalHours, 6)
  assert.deepEqual(h.budgets.perAgent, {})
  assert.equal(h.budgets.state.statusBudgetTokens, 1000)
  assert.equal(h.handoff.statusPresent, true)
  assert.equal(h.handoff.nextPhaseFilled, false, 'placeholder STATUS is not a filled handoff')
  assert.equal(h.injection.measuredTokens, 12345)
  assert.equal(h.injection.injectedTokens, 250)
  assert.equal(h.injection.savedTokens, 400)
  assert.equal(h.injection.savedBySource.duplicate_read_denied, 400)
  assert.equal(h.injection.bySource.digest, 250)
  assert.ok(Math.abs(h.injection.overheadRatio - 250 / 12345) < 1e-9)
  assert.equal(h.sessions.total, 1)
  assert.equal(h.sessions.tracked, 1)
  assert.ok(h.sessions.stateFiles >= 1, 'per-session state files counted')
  assert.equal(typeof h.sessions.latestStateAt, 'string')
  assert.ok(Array.isArray(h.warnings) && h.warnings.length > 0)
  assert.equal(h.ok, false)
  await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nShip the context-health endpoint.\n')
  const filled = await (await fetch(`${server.url}/api/context-health?token=secret123`)).json()
  assert.equal(filled.handoff.nextPhaseFilled, true, 'filled STATUS is recognized')
  assert.ok(!filled.warnings.some((w: string) => w.includes('Next phase')), 'no handoff warning once filled')
})

test('dashboardHtml is self-contained', () => {
  const html = dashboardHtml()
  assert.ok(!html.includes('http://'), 'no external assets')
  assert.ok(html.includes('localStorage'), 'token persistence')
})

test('dashboardHtml serves a parseable client script with preserved escapes', () => {
  const html = dashboardHtml()
  const match = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(match, 'client script present')
  const script = match[1]!
  assert.ok(script.includes(".split('\\n')"), 'newline escape preserved for the activity parser')
  assert.ok(script.includes('/^\\d{4}-\\d{2}-\\d{2}/'), 'date regex escapes preserved')
  assert.doesNotThrow(() => new Script(script), 'served client script parses as JavaScript')
})

test('dashboardHtml has 30s auto-refresh with an in-flight guard', () => {
  const html = dashboardHtml()
  assert.ok(html.includes('live · 30s'), 'live badge present')
  assert.ok(html.includes('setInterval'), 'auto-refresh interval wired')
  assert.ok(html.includes('document.hidden'), 'paused when the tab is hidden')
  assert.ok(html.includes('refreshing'), 'no stacked refreshes')
})

test('dashboardHtml prefers Server-Sent Events with a poll fallback', () => {
  const html = dashboardHtml()
  assert.ok(html.includes("new EventSource('/api/events?token='"), 'SSE wired with token')
  assert.ok(html.includes("sse.addEventListener('refresh', refreshNow)"), 'refresh event handled')
  assert.ok(html.includes('sse.onopen = stopPoll'), 'poll stops once SSE is live')
  assert.ok(html.includes('sse.onerror = startPoll'), 'poll resumes on SSE drop')
})

test('dashboard SSE pushes a refresh event when a brain file changes', async () => {
  const ac = new AbortController()
  const res = await fetch(`${server.url}/api/events?token=secret123`, { signal: ac.signal })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
  const reader = res.body?.getReader()
  assert.ok(reader, 'streaming body available')
  const decoder = new TextDecoder()
  // Let the server prime its mtime map, then touch a watched brain file
  // (buglog.json) and expect a push.
  await new Promise((r) => setTimeout(r, 2500))
  await brain.logBug('sse-live-test', 'verified')
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 6000))
  const collect = (async (): Promise<string | null> => {
    let buf = ''
    for (;;) {
      const { done, value } = await reader!.read()
      if (done) return null
      buf += decoder.decode(value, { stream: true })
      if (buf.includes('event: refresh')) return buf
    }
  })()
  const out = await Promise.race([collect, timeout])
  ac.abort()
  assert.ok(out !== null && out.includes('event: refresh'), 'refresh event pushed after a brain change')
})

test('dashboard SSE refreshes when a per-session state file changes under hooks/sessions', async () => {
  // A short poll interval keeps this test fast without changing the default.
  const fast = await startDashboard({ brain, token: 'secret123', port: 0, ssePollMs: 40 })
  try {
    const ac = new AbortController()
    const res = await fetch(`${fast.url}/api/events?token=secret123`, { signal: ac.signal })
    assert.equal(res.status, 200)
    const reader = res.body?.getReader()
    assert.ok(reader, 'streaming body available')
    const decoder = new TextDecoder()
    await new Promise((r) => setTimeout(r, 200))
    await brain.updateSession('sse-session-1', () => {})
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000))
    const collect = (async (): Promise<string | null> => {
      let buf = ''
      for (;;) {
        const { done, value } = await reader!.read()
        if (done) return null
        buf += decoder.decode(value, { stream: true })
        if (buf.includes('"file":"hooks/sessions"')) return buf
      }
    })()
    const out = await Promise.race([collect, timeout])
    ac.abort()
    assert.ok(out !== null, 'refresh event pushed for hooks/sessions change')
  } finally {
    await fast.close()
  }
})
