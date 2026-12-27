import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WolfBrain, normalizeBuglog, planBuglogArchive } from '../src/brain.ts'
import { main } from '../bin/wolf.mjs'

function bug(id: string, at: string) {
  return { id, error_message: `uniquetoken${id} error`, fix: `fix ${id}`, at }
}

test('planBuglogArchive keeps the latest records and archives old ones', () => {
  const bugs = [
    bug('a', '2020-01-01T00:00:00.000Z'),
    bug('b', '2020-01-02T00:00:00.000Z'),
    bug('c', '2024-01-01T00:00:00.000Z'),
    bug('d', '2024-01-02T00:00:00.000Z'),
  ]
  const plan = planBuglogArchive(bugs, { days: 30, keepLatest: 2, now: new Date('2024-02-01T00:00:00.000Z') })
  assert.deepEqual(plan.archived.map((record) => record.id), ['a', 'b'])
  assert.deepEqual(plan.kept.map((record) => record.id), ['c', 'd'])

  // The newest `keepLatest` records survive even when they are old too.
  const allOld = planBuglogArchive(bugs, { days: 1, keepLatest: 2, now: new Date('2030-01-01T00:00:00.000Z') })
  assert.deepEqual(allOld.kept.map((record) => record.id), ['c', 'd'])
  assert.deepEqual(allOld.archived.map((record) => record.id), ['a', 'b'])
})

test('normalizeBuglog preserves archive pointers', () => {
  const archives = [{ file: '.dshwolf/archive/buglog-x.json', archivedAt: '2024-01-02T00:00:00.000Z', count: 3 }]
  const log = normalizeBuglog({
    version: 1,
    bugs: [bug('a', '2024-01-01T00:00:00.000Z')],
    archives,
  })
  assert.deepEqual(log.archives, archives)
})

test('archiveBuglog moves stale records with a restore pointer and search excludes them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bug-archive-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await writeFile(
      join(root, '.dshwolf/buglog.json'),
      JSON.stringify({
        version: 1,
        bugs: [
          bug('a', '2020-01-01T00:00:00.000Z'),
          bug('b', '2020-01-02T00:00:00.000Z'),
          bug('c', '2024-01-01T00:00:00.000Z'),
        ],
      }),
      'utf8',
    )
    const due = await brain.buglogArchiveDue({ days: 30, keepLatest: 1, now: new Date('2024-02-01T00:00:00.000Z') })
    assert.deepEqual(due, { due: true, total: 3, archiveable: 2 })

    const result = await brain.archiveBuglog({ days: 30, keepLatest: 1, now: new Date('2024-02-01T00:00:00.000Z') })
    assert.equal(result.archived, 2)
    assert.equal(result.kept, 1)
    assert.ok(result.archive !== null)

    const archived = JSON.parse(await readFile(join(root, result.archive!), 'utf8'))
    assert.deepEqual(archived.bugs.map((record: { id: string }) => record.id), ['a', 'b'])
    const live = JSON.parse(await readFile(join(root, '.dshwolf/buglog.json'), 'utf8'))
    assert.deepEqual(live.bugs.map((record: { id: string }) => record.id), ['c'])
    assert.equal(live.archives.length, 1)
    assert.equal(live.archives[0].count, 2)
    assert.match(live.archives[0].file, /archive\/buglog-/)

    // Archived records are no longer part of the live search surface.
    assert.equal((await brain.searchBugs('uniquetokena')).length, 0)
    assert.equal((await brain.searchBugs('uniquetokenc')).length, 1)

    // A second run has nothing left to archive.
    const again = await brain.archiveBuglog({ days: 30, keepLatest: 1, now: new Date('2024-02-01T00:00:00.000Z') })
    assert.equal(again.archived, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dshwolf bug archive trims through the CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bug-archive-cli-'))
  const out: string[] = []
  const err: string[] = []
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await writeFile(
      join(root, '.dshwolf/buglog.json'),
      JSON.stringify({
        version: 1,
        bugs: [
          bug('a', '2020-01-01T00:00:00.000Z'),
          bug('b', '2020-01-02T00:00:00.000Z'),
          bug('c', '2025-01-01T00:00:00.000Z'),
        ],
      }),
      'utf8',
    )
    const code = await main(
      ['bug', 'archive', '--days=30', '--keep=1', root],
      { out: (line: string) => { out.push(line) }, err: (line: string) => { err.push(line) } },
      { cwd: root },
    )
    assert.equal(code, 0, err.join('\n'))
    assert.match(out.join('\n'), /archived 2 bug record\(s\)/)
    const live = JSON.parse(await readFile(join(root, '.dshwolf/buglog.json'), 'utf8'))
    assert.deepEqual(live.bugs.map((record: { id: string }) => record.id), ['c'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
