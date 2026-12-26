import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WolfBrain } from '../src/brain.ts'
import {
  extractSection, buildSessionDigest, anatomyStaleReason, buildSessionDigestWithWarning,
  parseFrontmatter, extractTopRules,
} from '../src/digest.ts'

let root = ''
let brain: WolfBrain
let cleanup: () => Promise<void> = async () => {}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'openwolf-digest-'))
  brain = new WolfBrain(root, '.dshwolf')
  await brain.ensure()
  cleanup = () => rm(root, { recursive: true, force: true })
})

after(async () => {
  await cleanup()
})

test('extractSection grabs one ## heading block', () => {
  const md = '## 🚀 Next phase\n\nfinish the port\n\n## ✅ Done\n\nthings\n'
  assert.equal(extractSection(md, /^## 🚀/), '## 🚀 Next phase\n\nfinish the port')
  assert.equal(extractSection('no heading', /^## 🚀/), '')
})

test('buildSessionDigest is a progressive index with filled STATUS and top 3 rules', async () => {
  await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nship v0.2\n\n## ✅ Done\n')
  await brain.appendCerebrum('Do-Not-Repeat', 'do not rm -rf dist')
  await brain.logBug('segfault on init', 'added null check')
  await brain.writeScanState({ last_scanned: new Date().toISOString(), total_files: 7 })
  const digest = await buildSessionDigest(brain, 2000)
  assert.match(digest, /Project memory \(read on demand\)/)
  assert.match(digest, /\.dshwolf\/STATUS\.md/)
  assert.match(digest, /\.dshwolf\/cerebrum\.md/)
  assert.match(digest, /🚀 Next phase/)
  assert.match(digest, /ship v0.2/)
  assert.match(digest, /Do-Not-Repeat/)
  assert.match(digest, /do not rm -rf dist/)
  assert.doesNotMatch(digest, /Known bugs already fixed/)
  assert.match(digest, /anatomy\.md/)
})

test('parseFrontmatter and extractTopRules handle frontmatter and newest-first rule ordering', () => {
  const parsed = parseFrontmatter('---\ndescription: project status\nalways: true\nbudget: 400\n---\n# STATUS\n\n## 🚀 Next phase\n\nwork\n')
  assert.equal(parsed.meta.description, 'project status')
  assert.equal(parsed.meta.always, true)
  assert.equal(parsed.meta.budget, 400)
  assert.match(parsed.body, /^# STATUS/)
  const md = '## Do-Not-Repeat\n\n- one\n- two\n- three\n- four\n\n## Other\n'
  assert.deepEqual(extractTopRules(md, 3), ['- one', '- two', '- three'])
})

test('appendCerebrum prepends, so the digest takes the newest Do-Not-Repeat rules', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openwolf-dnr-order-'))
  try {
    const local = new WolfBrain(dir, '.dshwolf')
    await local.ensure()
    await local.appendCerebrum('Do-Not-Repeat', 'older rule')
    await local.appendCerebrum('Do-Not-Repeat', 'newer rule')
    assert.deepEqual(extractTopRules(await local.readCerebrum(), 1), ['- newer rule'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('unfilled STATUS placeholders and the staleness banner are not injected', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-progressive-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    const defaultDigest = await buildSessionDigest(b, 2000)
    assert.doesNotMatch(defaultDigest, /Describe the next phase here/)
    assert.doesNotMatch(defaultDigest, /^## 🚀/m)
    await b.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nreal work\n')
    await b.writeScanState({ last_scanned: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), git_head: 'abc' })
    const digest = await buildSessionDigestWithWarning(b, 2000, 6)
    assert.match(digest, /real work/)
    assert.doesNotMatch(digest, /anatomy may be stale/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})

test('frontmatter always: true content is injected within the digest budget', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-always-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    await b.writeStatus('---\ndescription: always-loaded status\nalways: true\n---\n# STATUS\n\nalways body text\n')
    const digest = await buildSessionDigest(b, 2000)
    assert.match(digest, /always-loaded status/)
    assert.match(digest, /always body text/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})

test('OPENWOLF.md operating protocol is injected directly without a trust-store gate', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-protocol-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    await writeFile(join(r, '.dshwolf', 'OPENWOLF.md'), '# Protocol\n\nPROTOCOL_MARKER: read the brain first.\n')
    const digest = await buildSessionDigest(b, 2000)
    assert.match(digest, /<openwolf-protocol>/)
    assert.match(digest, /PROTOCOL_MARKER/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})

test('buildSessionDigest truncates STATUS instead of dropping it at low budgets', async () => {
  const r2 = await mkdtemp(join(tmpdir(), 'openwolf-digest-budget-'))
  const b2 = new WolfBrain(r2, '.dshwolf')
  await b2.ensure()
  try {
    await b2.writeStatus('# STATUS\n\n## 🚀 Next phase\n\n' + 'x'.repeat(6000) + '\n')
    // 6000 chars ≈ 1400 tokens > 50 budget → the section is truncated to fit.
    const small = await buildSessionDigest(b2, 50)
    assert.ok(small.length > 0)
    assert.match(small, /🚀 Next phase/)
    assert.match(small, /…/)
    // 2000 budget admits a larger (still capped) section.
    const large = await buildSessionDigest(b2, 2000)
    assert.ok(extractSection(large, /^## 🚀/) !== '')
  } finally {
    await rm(r2, { recursive: true, force: true })
  }
})

test('anatomyStaleReason: age-based staleness', async () => {
  await brain.writeScanState({ last_scanned: new Date(Date.now() - 1000 * 60 * 60 * 12).toISOString(), git_head: 'abc' })
  const reason = await anatomyStaleReason(brain, 6)
  assert.ok(reason !== null && /12h/.test(reason))
  await brain.writeScanState({ last_scanned: new Date().toISOString(), git_head: 'abc' })
  assert.equal(await anatomyStaleReason(brain, 6), null)
  await brain.writeScanState({})
  assert.equal(await anatomyStaleReason(brain, 6), null)
})

test('buildSessionDigestWithWarning no longer prepends a staleness warning', async () => {
  await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nsmall\n')
  await brain.writeScanState({ last_scanned: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(), git_head: 'abc' })
  const digest = await buildSessionDigestWithWarning(brain, 2000, 6)
  assert.doesNotMatch(digest, /anatomy may be stale/)
  assert.match(digest, /Next phase/)
})

test('buildSessionDigest honors a caller-supplied estimator', async () => {
  await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\n' + 'y'.repeat(40) + '\n')
  // A tiny budget still admits a truncated STATUS prefix.
  const tight = await buildSessionDigest(brain, 50, (text) => text.length)
  assert.ok(tight.length > 0)
  assert.match(tight, /…/)
  // Char-ratio (~4 chars/token) admits at least one high-priority section.
  const loose = await buildSessionDigest(brain, 100)
  assert.ok(loose.length > 0)
  assert.match(await buildSessionDigest(brain, 400), /Next phase/)
  // …but a greedy estimator that prices every char as 10 tokens leaves only a tiny prefix.
  const greedy = await buildSessionDigest(brain, 100, (text) => text.length * 10)
  assert.ok(greedy.length > 0)
  assert.match(greedy, /…/)
})

test('buildSessionDigestWithWarning passes the estimator through', async () => {
  await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nsmall\n')
  await brain.writeScanState({ last_scanned: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(), git_head: 'abc' })
  // Greedy estimator: only a tiny truncated STATUS prefix fits.
  const digest = await buildSessionDigestWithWarning(brain, 100, 6, (text) => text.length * 10)
  assert.ok(digest.length > 0)
  assert.match(digest, /…/)
  assert.doesNotMatch(digest, /small/)
})

test('STATUS next-phase gets its own cap and is truncated instead of dropped', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-status-cap-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    await b.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nSTART_MARKER\n\n' + 'x'.repeat(4000) + '\n\nEND_MARKER\n')
    await b.appendCerebrum('Do-Not-Repeat', 'KEEP_THIS_RULE')
    const digest = await buildSessionDigest(b, 2000, (text) => Math.ceil(text.length / 4), 'auto', 100)
    assert.match(digest, /START_MARKER/)
    assert.match(digest, /…/)
    assert.doesNotMatch(digest, /END_MARKER/)
    assert.match(digest, /KEEP_THIS_RULE/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})

test('statusBudget=0 falls back to the total budget and still truncates STATUS', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-status-nocap-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    await b.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nSTART_MARKER\n\n' + 'x'.repeat(4000) + '\n\nEND_MARKER\n')
    const digest = await buildSessionDigest(b, 500, (text) => Math.ceil(text.length / 4), 'auto', 0)
    assert.match(digest, /START_MARKER/)
    assert.match(digest, /…/)
    assert.doesNotMatch(digest, /END_MARKER/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})

test('over-budget cerebrum adds a local memory-pressure reminder to the digest', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-cerebrum-pressure-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    const cfg = await b.readConfig()
    cfg.openwolf.context.state_budgets = { ...(cfg.openwolf.context.state_budgets ?? {}), 'cerebrum.md': 5 }
    await b.writeConfig(cfg)
    const over = await buildSessionDigest(b, 2000)
    assert.match(over, /## Memory pressure/)
    assert.match(over, /cerebrum\.md is ~\d+ tokens \(budget 5\)/)
    assert.match(over, /tell the user to compress/)

    const relaxed = await b.readConfig()
    relaxed.openwolf.context.state_budgets = { ...(relaxed.openwolf.context.state_budgets ?? {}), 'cerebrum.md': 100000 }
    await b.writeConfig(relaxed)
    const under = await buildSessionDigest(b, 2000)
    assert.doesNotMatch(under, /## Memory pressure/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})

test('an explicit cerebrumBudget overrides the workspace state budget', async () => {
  const r = await mkdtemp(join(tmpdir(), 'openwolf-digest-cerebrum-override-'))
  const b = new WolfBrain(r, '.dshwolf')
  await b.ensure()
  try {
    const cfg = await b.readConfig()
    cfg.openwolf.context.state_budgets = { ...(cfg.openwolf.context.state_budgets ?? {}), 'cerebrum.md': 100000 }
    await b.writeConfig(cfg)
    const estimate = (text: string): number => Math.ceil(text.length / 4)
    const over = await buildSessionDigest(b, 2000, estimate, 'auto', 600, 5)
    assert.match(over, /## Memory pressure/)
    assert.match(over, /budget 5\)/)
    const under = await buildSessionDigest(b, 2000, estimate, 'auto', 600, 100000)
    assert.doesNotMatch(under, /## Memory pressure/)
  } finally {
    await rm(r, { recursive: true, force: true })
  }
})
