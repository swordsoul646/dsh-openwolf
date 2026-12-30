import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WolfBrain } from '../src/brain.ts'
import {
  dashboardReportData,
  dashboardContextHealthData,
  dashboardAnatomyData,
  dashboardActivityData,
  dashboardBugsData,
} from '../src/dashboard-data.ts'

let dir = ''
let brain: WolfBrain
let cleanup: () => Promise<void> = async () => {}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openwolf-dashdata-'))
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src/app.ts'), 'export function app() { return 1 }\n')
  brain = new WolfBrain(dir, '.dshwolf')
  await brain.ensure()
  await brain.recordSessionUsage('sess-1', 'deepseek-v4-flash', 12345)
  await brain.recordSaving('sess-1', 'duplicate_read_denied', 400)
  await brain.recordInjection('sess-1', 'digest', 250)
  await brain.appendMemory('edit', ['src/app.ts'], 'ok', 12)
  await brain.logBug('fixture error', 'fixture fix', 'src/app.ts')
  cleanup = () => rm(dir, { recursive: true, force: true })
})

after(async () => {
  await cleanup()
})

test('dashboard report data summarizes the token ledger', async () => {
  const report = await dashboardReportData(brain)
  assert.equal(report.totalSessions, 1)
  assert.equal(report.measuredTokens, 12345)
  assert.equal(report.savedTokens, 400)
  assert.equal(report.savedBySource.duplicate_read_denied, 400)
  assert.equal(report.injectedTokens, 250)
})

test('dashboard report keeps lifetime totals apart from the retained-session window', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-dashdata-window-'))
  try {
    const local = new WolfBrain(root, '.dshwolf')
    await local.ensure()
    await writeFile(join(root, '.dshwolf', 'token-ledger.json'), JSON.stringify({
      version: 1,
      lifetime: {
        total_sessions: 600,
        injected_tokens: 5000,
        injected_by_source: { session_digest: 5000 },
        saved_tokens: 2000,
        saved_by_source: { duplicate_read_denied: 2000 },
      },
      sessions: [
        { session_id: 'a', measured_tokens: 10_000, injected_tokens: 100, saved_tokens: 50 },
        { session_id: 'b', measured_tokens: 5_000, injected_tokens: 300, saved_tokens: 150 },
      ],
    }))
    const report = await dashboardReportData(local)
    assert.equal(report.totalSessions, 600)
    assert.equal(report.injectedTokens, 5000, 'lifetime injected tokens, not the retained sum')
    assert.equal(report.savedTokens, 2000)
    assert.equal(report.measuredTokens, 15_000)
    assert.ok(Math.abs(report.overheadRatio - 400 / 15_000) < 1e-9, 'ratio uses the retained window')
    assert.equal(report.window.retainedSessions, 2)
    assert.equal(report.window.sessionCap, 500)
    assert.equal(report.window.injectedTokens, 400)
    assert.equal(report.window.measuredTokens, 15_000)
    const health = await dashboardContextHealthData(local)
    assert.equal(health.injection.injectedTokens, 5000)
    assert.equal(health.injection.window.injectedTokens, 400)
    assert.ok(Math.abs(health.injection.overheadRatio - 400 / 15_000) < 1e-9)
    assert.equal(health.sessions.total, 600)
    assert.equal(health.sessions.tracked, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dashboard context-health data summarizes scan, budgets, injection and sessions', async () => {
  await brain.updateSession('health-session', () => {})
  const h = await dashboardContextHealthData(brain)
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
  const filled = await dashboardContextHealthData(brain)
  assert.equal(filled.handoff.nextPhaseFilled, true, 'filled STATUS is recognized')
  assert.ok(!filled.warnings.some((w: string) => w.includes('Next phase')), 'no handoff warning once filled')
})

test('dashboard anatomy, activity, and bugs data come from the brain', async () => {
  const anat = await dashboardAnatomyData(brain)
  assert.ok(anat.markdown.includes('src/app.ts'), 'anatomy lists the fixture file')
  const activity = await dashboardActivityData(brain)
  assert.equal(activity.rows.length, 1)
  assert.equal(activity.rows[0].action, 'edit')
  assert.match(activity.rows[0].files, /src\/app\.ts/)
  const bugs = await dashboardBugsData(brain)
  assert.equal(bugs.bugs.length, 1)
  assert.equal(bugs.bugs[0].error_message, 'fixture error')
})
