import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { exportOpenWolf, MARKER_START } from '../src/export-openwolf.ts'
import { main } from '../bin/wolf.mjs'

const CEREBRUM = [
  '# Cerebrum',
  '',
  '## Preferences',
  '',
  '- preference one',
  '- preference two',
  '',
  '## Conventions',
  '',
  '- convention one',
  '',
].join('\n')

const STATUS_TEXT = '# STATUS\n\n## 🚀 Next phase\n\n- finish export\n\n## ✅ Done\n\n- export started\n'

function bug(overrides = {}) {
  return {
    id: 'bug-1',
    error_message: 'TypeError: boom',
    fix: 'added guard',
    file: 'src/app.ts',
    at: '2026-12-31T00:00:00.000Z',
    ...overrides,
  }
}

async function makeDshwolf(root) {
  const dir = join(root, '.dshwolf')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'cerebrum.md'), CEREBRUM)
  await writeFile(join(dir, 'buglog.json'), `${JSON.stringify({ version: 1, bugs: [bug(), bug({ id: 'bug-2', error_message: 'other', file: 'src/b.ts' })] }, null, 2)}\n`)
  await writeFile(join(dir, 'STATUS.md'), STATUS_TEXT)
  await writeFile(join(dir, 'memory.md'), '# Memory\n\n| Time | Action |\n')
  return dir
}

test('export-openwolf creates .wolf memory files when the OpenWolf brain is absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-export-gen-'))
  try {
    await makeDshwolf(root)
    const report = await exportOpenWolf(root)
    assert.equal(report.found, true)
    assert.equal(report.cerebrum.created, true)
    assert.equal(report.cerebrum.entries, 3)
    assert.equal(report.bugs.added, 2)
    assert.equal(report.status.action, 'created')
    assert.equal(report.marker, 'absent')
    assert.equal(report.backup, null)
    assert.equal(await readFile(join(root, '.wolf/cerebrum.md'), 'utf8'), CEREBRUM)
    const buglog = JSON.parse(await readFile(join(root, '.wolf/buglog.json'), 'utf8'))
    assert.equal(buglog.bugs.length, 2)
    assert.equal(await readFile(join(root, '.wolf/STATUS.md'), 'utf8'), STATUS_TEXT)
    assert.deepEqual((await readdir(join(root, '.wolf'))).sort(), ['STATUS.md', 'buglog.json', 'cerebrum.md'])
    await assert.rejects(stat(join(root, '.wolf-backups')))
    await assert.rejects(stat(join(root, '.wolf/memory.md')))
    const again = await exportOpenWolf(root)
    assert.deepEqual(again.changed, [])
    assert.equal(again.marker, 'absent')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('export-openwolf merges into an existing .wolf brain, backs it up and marks OPENWOLF.md', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-export-merge-'))
  try {
    await makeDshwolf(root)
    const wolf = join(root, '.wolf')
    await mkdir(wolf, { recursive: true })
    await writeFile(join(wolf, 'OPENWOLF.md'), '# OpenWolf\n\nKeep this protocol.\n')
    await writeFile(join(wolf, 'cerebrum.md'), '# Cerebrum\n\n## Preferences\n\n- existing preference\n')
    await writeFile(join(wolf, 'buglog.json'), `${JSON.stringify({ version: 1, bugs: [bug({ id: 'their', fix: 'their fix' })] }, null, 2)}\n`)
    await writeFile(join(wolf, 'STATUS.md'), '# STATUS — OpenWolf\n\n## ✅ Done\n\n- their work\n')
    const old = new Date(Date.now() - 60_000)
    await utimes(join(wolf, 'STATUS.md'), old, old)
    const report = await exportOpenWolf(root)
    assert.equal(report.cerebrum.created, false)
    assert.equal(report.cerebrum.entries, 3)
    const cerebrum = await readFile(join(wolf, 'cerebrum.md'), 'utf8')
    assert.ok(cerebrum.includes('existing preference'))
    assert.ok(cerebrum.includes('preference one'))
    assert.ok(cerebrum.includes('## Conventions'))
    assert.equal(report.bugs.added, 1)
    assert.equal(report.bugs.skipped, 1)
    const buglog = JSON.parse(await readFile(join(wolf, 'buglog.json'), 'utf8'))
    assert.equal(buglog.bugs.length, 2)
    assert.equal(buglog.bugs[0].fix, 'their fix')
    assert.equal(report.status.action, 'overwritten')
    assert.equal(await readFile(join(wolf, 'STATUS.md'), 'utf8'), STATUS_TEXT)
    assert.equal(report.marker, 'added')
    const openwolf = await readFile(join(wolf, 'OPENWOLF.md'), 'utf8')
    assert.ok(openwolf.startsWith('# OpenWolf\n\nKeep this protocol.\n'))
    assert.ok(openwolf.includes(MARKER_START))
    assert.ok(report.backup !== null)
    assert.ok(report.backup.startsWith(join(root, '.wolf-backups')))
    assert.equal(await readFile(join(report.backup, 'cerebrum.md'), 'utf8'), '# Cerebrum\n\n## Preferences\n\n- existing preference\n')
    assert.equal(await readFile(join(report.backup, 'OPENWOLF.md'), 'utf8'), '# OpenWolf\n\nKeep this protocol.\n')
    const again = await exportOpenWolf(root)
    assert.deepEqual(again.changed, [])
    assert.equal(again.marker, 'present')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('export-openwolf status policy and dry-run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-export-status-'))
  try {
    await makeDshwolf(root)
    const wolf = join(root, '.wolf')
    await mkdir(wolf, { recursive: true })
    await writeFile(join(wolf, 'STATUS.md'), '# STATUS — OpenWolf\n\n- theirs\n')
    const future = new Date(Date.now() + 60_000)
    await utimes(join(wolf, 'STATUS.md'), future, future)
    const kept = await exportOpenWolf(root, { status: 'auto', backup: false })
    assert.equal(kept.status.action, 'kept')
    const forced = await exportOpenWolf(root, { status: 'overwrite', backup: false })
    assert.equal(forced.status.action, 'overwritten')
    assert.equal(await readFile(join(wolf, 'STATUS.md'), 'utf8'), STATUS_TEXT)
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const dryRoot = await mkdtemp(join(tmpdir(), 'openwolf-export-dry-'))
  try {
    await makeDshwolf(dryRoot)
    const dry = await exportOpenWolf(dryRoot, { dryRun: true })
    assert.ok(dry.changed.includes('cerebrum.md'))
    await assert.rejects(stat(join(dryRoot, '.wolf')))
  } finally {
    await rm(dryRoot, { recursive: true, force: true })
  }
})

test('export-openwolf CLI previews, writes and shows help', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-export-cli-'))
  try {
    await makeDshwolf(root)
    let out = ''
    let err = ''
    const io = { out: (s) => { out += `${s}\n` }, err: (s) => { err += `${s}\n` } }
    assert.equal(await main(['export-openwolf', '--help'], io), 0)
    assert.match(out, /usage: dshwolf export-openwolf/)
    out = ''
    assert.equal(await main(['export-openwolf', root, '--dry-run'], io), 0)
    assert.match(out, /export-openwolf:/)
    assert.match(out, /dry-run/)
    await assert.rejects(stat(join(root, '.wolf')))
    out = ''
    assert.equal(await main(['export-openwolf', root], io), 0)
    assert.match(out, /cerebrum\.md\s+created/)
    assert.match(out, /marker\s+absent/)
    assert.equal(err, '')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
