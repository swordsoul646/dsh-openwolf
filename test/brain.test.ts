import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  WolfBrain, isSensitiveFile, estimateTokens, DEFAULT_CONFIG,
  mergeConfigDefaults, normalizeBuglog,
} from '../src/brain.ts'

let root = ''
let brain: WolfBrain
let cleanup: () => Promise<void> = async () => {}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'openwolf-brain-'))
  brain = new WolfBrain(root, '.dshwolf')
  await brain.ensure()
  cleanup = () => rm(root, { recursive: true, force: true })
})

after(async () => {
  await cleanup()
})

test('ensure creates the .dshwolf/ layout with defaults', async () => {
  const status = await readFile(join(root, '.dshwolf/STATUS.md'), 'utf8')
  assert.match(status, /## 🚀 Next phase/)
  const cerebrum = await readFile(join(root, '.dshwolf/cerebrum.md'), 'utf8')
  assert.match(cerebrum, /## Do-Not-Repeat/)
  const gitignore = await readFile(join(root, '.dshwolf/.gitignore'), 'utf8')
  assert.match(gitignore, /\*/)
  const config = await brain.readConfig()
  assert.equal(config.openwolf.context.state_budgets?.['STATUS.md'], 1000)
  assert.equal((config.openwolf.context as unknown as Record<string, unknown>).sessionDigestBudgetTokens, undefined)
})

test('ensure keeps a user-modified or deliberately removed .gitignore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openwolf-brain-gitignore-'))
  try {
    const local = new WolfBrain(dir, '.dshwolf')
    await local.ensure()
    const gitignore = join(dir, '.dshwolf/.gitignore')
    assert.match(await readFile(gitignore, 'utf8'), /\*/)

    // A team sharing the brain edits .gitignore; ensure must preserve it.
    await writeFile(gitignore, '# shared brain\n!STATUS.md\n!cerebrum.md\n!memory.md\n!buglog.json\n')
    await local.ensure()
    assert.match(await readFile(gitignore, 'utf8'), /# shared brain/)

    // A deliberately removed .gitignore is not re-created once the brain
    // directory already exists.
    await rm(gitignore)
    await local.ensure()
    await assert.rejects(readFile(gitignore, 'utf8'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readConfig deep-merges defaults into partial or malformed config files', async () => {
  const cfgPath = join(root, '.dshwolf/config.json')
  await writeFile(cfgPath, JSON.stringify({
    openwolf: {
      context: { budgets: { 'deepseek-flash': 700 }, state_budgets: { 'STATUS.md': 800 } },
      dashboard: { port: 4010 },
      customFlag: true,
    },
  }), 'utf8')
  const partial = await brain.readConfig()
  assert.equal(partial.openwolf.context.budgets?.['deepseek-flash'], 700)
  assert.equal(partial.openwolf.context.state_budgets?.['STATUS.md'], 800)
  assert.equal(partial.openwolf.context.state_budgets?.['cerebrum.md'], 2000)
  assert.equal(partial.openwolf.dashboard?.port, 4010)
  assert.equal((partial.openwolf as unknown as Record<string, unknown>).customFlag, true)

  await writeFile(cfgPath, JSON.stringify({ openwolf: { context: 'broken', anatomy: [] } }), 'utf8')
  const recovered = await brain.readConfig()
  assert.equal(recovered.openwolf.context.state_budgets?.['STATUS.md'], 1000)
  assert.equal(mergeConfigDefaults(null).openwolf.context.state_budgets?.['cerebrum.md'], 2000)
  await brain.writeConfig(DEFAULT_CONFIG)
})

test('normalizeBuglog accepts bare arrays and drops malformed entries', () => {
  const log = normalizeBuglog([
    { error_message: 'boom', fix: 'guard', file: 'a.ts' },
    'not an object',
    { error_message: 42, fix: null },
    { id: 'keep', error_message: 'x', fix: 'y', at: '2026-01-01T00:00:00.000Z' },
  ])
  assert.equal(log.version, 1)
  assert.equal(log.bugs.length, 2)
  assert.equal(log.bugs[0]?.error_message, 'boom')
  assert.equal(log.bugs[1]?.id, 'keep')
  assert.deepEqual(normalizeBuglog({ version: 2, bugs: 'bad' }), { version: 2, bugs: [] })
})

test('readBuglog normalizes a bare-array file on disk', async () => {
  const bugRoot = await mkdtemp(join(tmpdir(), 'openwolf-buglog-'))
  try {
    const b = new WolfBrain(bugRoot, '.dshwolf')
    await b.ensure()
    await writeFile(join(bugRoot, '.dshwolf/buglog.json'), JSON.stringify([
      { error_message: 'disk boom', fix: 'disk fix' },
    ]), 'utf8')
    const loaded = await b.readBuglog()
    assert.equal(loaded.bugs.length, 1)
    assert.equal(loaded.bugs[0]?.error_message, 'disk boom')
  } finally {
    await rm(bugRoot, { recursive: true, force: true })
  }
})

test('digestBudget uses per-agent workspace budgets, then the panel fallback, then the default', async () => {
  assert.equal(await brain.digestBudget(), 1500)
  assert.equal(await brain.digestBudget('claude', 800), 800)
  await brain.writeConfig({ openwolf: { context: { budgets: { claude: 400 } } } })
  assert.equal(await brain.digestBudget('claude', 800), 400)
  assert.equal(await brain.digestBudget(undefined, 800), 800)
  // A legacy workspace budget key no longer overrides the plugin settings.
  await writeFile(join(root, '.dshwolf/config.json'), JSON.stringify({ openwolf: { context: { sessionDigestBudgetTokens: 900 } } }), 'utf8')
  assert.equal(await brain.digestBudget(undefined, 800), 800)
  await brain.writeConfig(DEFAULT_CONFIG)
})

test('appendCerebrum inserts under an existing section and creates new ones', async () => {
  await brain.appendCerebrum('Do-Not-Repeat', 'never touch lock files')
  let text = await brain.readCerebrum()
  assert.match(text, /## Do-Not-Repeat\n\n- never touch lock files/)
  await brain.appendCerebrum('Conventions', 'use 2-space indent')
  text = await brain.readCerebrum()
  assert.match(text, /## Conventions\n\n- use 2-space indent/)
})

test('appendMemory appends rows and stays append-only', async () => {
  await brain.appendMemory('write', ['src/a.ts'], 'ok', 120)
  await brain.appendMemory('edit', ['src/b.ts'], 'error', 40)
  await brain.flushMemory()
  const memory = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
  const rows = memory.split('\n').filter((l) => l.startsWith('| 2'))
  assert.equal(rows.length, 2)
  assert.match(rows[0] ?? '', /write/)
  assert.match(rows[1] ?? '', /error/)
})

test('logBug + searchBugs round-trip', async () => {
  await brain.logBug('TypeError: x is not a function', 'added a guard', 'src/index.ts')
  await brain.logBug('ENOENT on missing config', 'created defaults')
  const hits = await brain.searchBugs('TypeError')
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.fix, 'added a guard')
  const all = await brain.searchBugs('')
  assert.equal(all.length, 2)
})

test('session state read/write', async () => {
  await brain.writeSession({
    session_id: 's1', started: new Date().toISOString(),
    files_read: { 'src/a.ts': { count: 2, tokens: 100, first_read: new Date().toISOString() } },
    files_written: [], edit_counts: {}, anatomy_hits: 1, anatomy_misses: 0,
    repeated_reads_warned: 1, cerebrum_warnings: 0,
  })
  const session = await brain.readSession('s1')
  assert.equal(session.files_read['src/a.ts']?.count, 2)
  assert.equal(session.anatomy_hits, 1)
})

test('session state is isolated per session id and keeps legacy fallback', async () => {
  await brain.writeSession({
    session_id: 'iso-a', started: new Date().toISOString(),
    files_read: { 'a.ts': { count: 1, tokens: 10, first_read: new Date().toISOString() } },
    files_written: [], edit_counts: {}, anatomy_hits: 1, anatomy_misses: 0,
    repeated_reads_warned: 0, repeated_reads_blocked: 0, cerebrum_warnings: 0,
  })
  await brain.writeSession({
    session_id: 'iso-b', started: new Date().toISOString(),
    files_read: { 'b.ts': { count: 1, tokens: 20, first_read: new Date().toISOString() } },
    files_written: [], edit_counts: {}, anatomy_hits: 0, anatomy_misses: 1,
    repeated_reads_warned: 0, repeated_reads_blocked: 0, cerebrum_warnings: 0,
  })
  const a = await brain.readSession('iso-a')
  const b = await brain.readSession('iso-b')
  assert.ok(a.files_read['a.ts'])
  assert.equal(a.files_read['b.ts'], undefined)
  assert.ok(b.files_read['b.ts'])
  assert.equal(b.files_read['a.ts'], undefined)
  assert.equal(a.repeated_reads_blocked, 0)
})

test('updateSession serializes concurrent read-modify-write updates', async () => {
  await Promise.all(Array.from({ length: 12 }, () =>
    brain.updateSession('conc', (state) => { state.anatomy_hits += 1 })))
  const state = await brain.readSession('conc')
  assert.equal(state.anatomy_hits, 12)
})

test('writeSession prunes stale read tracking and caps written log', async () => {
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
  const fresh = new Date().toISOString()
  await brain.writeSession({
    session_id: 'prune', started: fresh,
    files_read: {
      'old.ts': { count: 9, tokens: 900, first_read: old },
      'recent.ts': { count: 1, tokens: 10, first_read: fresh },
      'bad-date.ts': { count: 1, tokens: 10, first_read: 'not-a-date' },
    },
    files_written: Array.from({ length: 520 }, (_, i) => ({ file: `w${i}.ts`, at: fresh })),
    edit_counts: { 'old.ts': 3, 'recent.ts': 1 },
    anatomy_hits: 0, anatomy_misses: 0, repeated_reads_warned: 0, cerebrum_warnings: 0,
  })
  const session = await brain.readSession('prune')
  assert.ok(session.files_read['recent.ts'], 'recent read kept')
  assert.equal(session.files_read['old.ts'], undefined, '>24h read dropped')
  assert.equal(session.files_read['bad-date.ts'], undefined, 'unparseable read dropped')
  assert.equal(session.files_written.length, 500, 'written log capped at 500')
  assert.equal(session.files_written[0]?.file, 'w20.ts', 'oldest writes dropped')
  assert.equal(session.edit_counts['recent.ts'], 1, 'recent edit count kept')
})

test('scan state round-trip', async () => {
  await brain.writeScanState({ last_scanned: new Date().toISOString(), git_head: 'abc123', total_files: 42 })
  const state = await brain.readScanState()
  assert.equal(state.total_files, 42)
  assert.equal(state.git_head, 'abc123')
})

test('isSensitiveFile denies secrets', () => {
  assert.equal(isSensitiveFile('.env'), true)
  assert.equal(isSensitiveFile('config/.npmrc'), true)
  assert.equal(isSensitiveFile('keys/id_rsa'), true)
  assert.equal(isSensitiveFile('prod/credentials.json'), true)
  assert.equal(isSensitiveFile('src/server.ts'), false)
  // Templates (.env.example) are safe to index; only real secrets are excluded.
  assert.equal(isSensitiveFile('.env.example'), false)
})

test('estimateTokens is a positive char-ratio heuristic', () => {
  assert.equal(estimateTokens(''), 1)
  assert.ok(estimateTokens('a'.repeat(400)) >= 95 && estimateTokens('a'.repeat(400)) <= 105)
})

test('recordSessionUsage upserts by session id', async () => {
  await brain.recordSessionUsage('sess-1', 'claude', 1000)
  await brain.recordSessionUsage('sess-1', 'claude', 2500)
  await brain.recordSessionUsage('sess-2', undefined, 500)
  const ledger = await brain.readLedger()
  assert.equal(ledger.lifetime.total_sessions, 2)
  assert.equal(ledger.sessions.length, 2)
  const s1 = ledger.sessions.find((s) => s.session_id === 'sess-1')
  assert.equal(s1?.measured_tokens, 2500)
})

test('recordInjection accounts overhead per session and source', async () => {
  const ledgerRoot = await mkdtemp(join(tmpdir(), 'openwolf-injection-'))
  try {
    const b = new WolfBrain(ledgerRoot, '.dshwolf')
    await b.ensure()
    await b.recordInjection('inj-session', 'session_digest', 100)
    await b.recordInjection('inj-session', 'anatomy_hint', 50)
    await b.recordInjection('inj-session', 'session_digest', 25)
    const ledger = await b.readLedger()
    const session = ledger.sessions.find((s) => s.session_id === 'inj-session')!
    assert.equal(session.injected_tokens, 175)
    assert.equal(session.injected_by_source?.session_digest, 125)
    assert.equal(session.injected_by_source?.anatomy_hint, 50)
    assert.equal(ledger.lifetime.injected_tokens, 175)
    assert.equal(ledger.lifetime.injected_by_source?.session_digest, 125)
    assert.equal(ledger.lifetime.total_sessions, 1, 'injection-created session is counted')
  } finally {
    await rm(ledgerRoot, { recursive: true, force: true })
  }
})

test('recordInjection-counted session is not recounted when usage arrives later', async () => {
  const ledgerRoot = await mkdtemp(join(tmpdir(), 'openwolf-injection-count-'))
  try {
    const b = new WolfBrain(ledgerRoot, '.dshwolf')
    await b.ensure()
    await b.recordInjection('inj-then-usage', 'session_digest', 100)
    await b.recordSessionUsage('inj-then-usage', 'agent-x', 2000)
    await b.recordInjection('inj-then-usage', 'anatomy_hint', 10)
    const ledger = await b.readLedger()
    assert.equal(ledger.lifetime.total_sessions, 1)
    assert.equal(ledger.sessions.length, 1)
    assert.equal(ledger.sessions[0]?.measured_tokens, 2000)
    assert.equal(ledger.sessions[0]?.injected_tokens, 110)
  } finally {
    await rm(ledgerRoot, { recursive: true, force: true })
  }
})

test('usage write heals a ledger whose session count lagged behind its rows', async () => {
  const ledgerRoot = await mkdtemp(join(tmpdir(), 'openwolf-ledger-heal-'))
  try {
    const b = new WolfBrain(ledgerRoot, '.dshwolf')
    await b.ensure()
    await b.recordInjection('a', 'session_digest', 10)
    await b.recordInjection('b', 'session_digest', 10)
    // Simulate a pre-fix ledger: two rows but the counter only saw one.
    const ledgerPath = join(ledgerRoot, '.dshwolf', 'token-ledger.json')
    const raw = JSON.parse(await readFile(ledgerPath, 'utf8')) as {
      lifetime: { total_sessions: number }
      sessions: unknown[]
    }
    raw.lifetime.total_sessions = 1
    await writeFile(ledgerPath, JSON.stringify(raw, null, 2), 'utf8')
    await b.recordSessionUsage('c', undefined, 300)
    const healed = await b.readLedger()
    assert.equal(healed.sessions.length, 3)
    assert.equal(healed.lifetime.total_sessions, 3)
  } finally {
    await rm(ledgerRoot, { recursive: true, force: true })
  }
})

test('ledger caps retained rows at 500 while the counter keeps counting', async () => {
  const capRoot = await mkdtemp(join(tmpdir(), 'openwolf-ledger-cap-'))
  const b2 = new WolfBrain(capRoot, '.dshwolf')
  await b2.ensure()
  try {
    for (let i = 0; i < 520; i++) {
      await b2.recordSessionUsage(`cap-sess-${i}`, undefined, i)
    }
    const ledger = await b2.readLedger()
    assert.equal(ledger.lifetime.total_sessions, 520, 'true unique-session total kept')
    assert.equal(ledger.sessions.length, 500, 'retained rows capped')
    assert.equal(ledger.sessions[0]?.session_id, 'cap-sess-20', 'oldest rows dropped')
    assert.equal(ledger.sessions[499]?.session_id, 'cap-sess-519', 'newest rows kept')
    // Upserting a still-retained row does not recount it.
    await b2.recordSessionUsage('cap-sess-519', undefined, 9999)
    const after = await b2.readLedger()
    assert.equal(after.lifetime.total_sessions, 520)
    assert.equal(after.sessions[499]?.measured_tokens, 9999)
  } finally {
    await rm(capRoot, { recursive: true, force: true })
  }
})

test('withLock serializes concurrent appends (no lost rows)', async () => {
  const b2 = new WolfBrain(root, '.dshwolf')
  await Promise.all(
    Array.from({ length: 20 }, (_, i) => b2.appendMemory('write', [`f${i}.ts`], 'ok', i)),
  )
  await b2.flushMemory()
  const memory = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
  const rows = memory.split('\n').filter((l) => /f\d+\.ts/.test(l))
  assert.equal(rows.length, 20)
})

test('withLock steals a stale lock', async () => {
  const b2 = new WolfBrain(root, '.dshwolf')
  const { mkdir, utimes } = await import('node:fs/promises')
  const lockPath = join(root, '.dshwolf/.lock')
  await mkdir(lockPath)
  const old = new Date(Date.now() - 11_000)
  await utimes(lockPath, old, old)
  const value = await b2.withLock(() => Promise.resolve(42))
  assert.equal(value, 42)
  // Lock released afterwards.
  await assert.rejects(() => b2.withLock(() => Promise.reject(new Error('x'))), /x/)
  await rm(lockPath, { recursive: true, force: true })
})

test('renderAnatomy produces the human-readable index view', () => {
  const map = {
    root, scannedAt: Date.now(), version: 1,
    totalFiles: 1, totalLines: 3, totalBytes: 30, skippedFiles: 0, truncated: false, elapsedMs: 1,
    files: [{
      path: 'src/a.ts', size: 30, lines: 3, symbols: ['main'], lang: 'ts', tokens: 8,
      symbolLines: [{ name: 'main', line: 1, endLine: 3, tokens: 8 }],
      summary: 'Exports main', mtimeMs: 0, skipped: false,
    }],
    dirs: [{ path: 'src', files: 1, lines: 3, bytes: 30 }],
  }
  const md = brain.renderAnatomy(map)
  assert.match(md, /# Anatomy/)
  assert.match(md, /Files: 1 tracked/)
  assert.match(md, /`src\/a\.ts` \(~8 tok\) — Exports main/)
  assert.match(md, /main L1-3 ~8 tok/)
})

test('syncAnatomy writes once, idempotent, and absorbs manual edits', async () => {
  const map = {
    root, scannedAt: Date.now(), version: 2,
    totalFiles: 1, totalLines: 1, totalBytes: 10, skippedFiles: 0, truncated: false, elapsedMs: 1,
    files: [{
      path: 'x.ts', size: 10, lines: 1, symbols: ['x'], lang: 'ts', tokens: 3,
      symbolLines: [{ name: 'x', line: 1, endLine: 1, tokens: 3 }],
      summary: 'Exports x', mtimeMs: 0, skipped: false,
    }],
    dirs: [],
  }
  const first = await brain.syncAnatomy(map)
  assert.equal(first.changed, true)
  assert.equal(first.absorbed, false)
  // Same map → identical render → no rewrite (idempotent).
  const second = await brain.syncAnatomy(map)
  assert.equal(second.changed, false, 'identical render is a no-op')
  // Human edit: append a note, then resync → absorb additively.
  const anatomyPath = join(root, '.dshwolf/anatomy.md')
  const text = await readFile(anatomyPath, 'utf8')
  await writeFile(anatomyPath, `${text}\n## Human note\n\nkeep this\n`, 'utf8')
  const third = await brain.syncAnatomy({ ...map, scannedAt: Date.now() + 2 })
  assert.equal(third.absorbed, true)
  const final = await readFile(anatomyPath, 'utf8')
  assert.ok(final.includes('keep this'), 'human edit preserved')
  assert.ok(final.includes('Auto-generated index (updated)'), 'fresh index appended')
})
