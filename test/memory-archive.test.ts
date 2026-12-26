import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WolfBrain, planMemoryArchive } from '../src/brain.ts'

const NOW = new Date(2026, 0, 31, 12, 0, 0) // local time

function memoryText(): string {
  const oldRows = Array.from({ length: 25 }, (_, i) => `| 2025-12-01 00:${String(i).padStart(2, '0')} | edit | \`row-${String(i).padStart(2, '0')}.ts\` | ok | 1 |`)
  const recentRows = Array.from({ length: 5 }, (_, i) => `| 2026-01-30 00:${String(i).padStart(2, '0')} | edit | \`row-${String(25 + i).padStart(2, '0')}.ts\` | ok | 1 |`)
  return `# Memory\n\nChronological action log.\n\n| Time | Action | File(s) | Outcome | ~Tokens |\n|------|--------|---------|---------|--------|\n${[...oldRows, ...recentRows].join('\n')}\n`
}

test('planMemoryArchive keeps the newest rows and archives only old rows', () => {
  const plan = planMemoryArchive(memoryText(), { days: 30, keepLatest: 20, now: NOW })
  assert.equal(plan.rows, 30)
  assert.equal(plan.archiveable, 10)
  assert.equal(plan.archivedLines.length, 10)
  assert.match(plan.archivedLines[0]!, /row-00/)
  assert.match(plan.archivedLines[9]!, /row-09/)
  assert.ok(plan.nextText !== null)
  assert.doesNotMatch(plan.nextText, /row-00/)
  assert.match(plan.nextText, /row-10/)
  assert.match(plan.nextText, /row-29/)

  // With no keep floor, every old row is archived; a huge threshold archives nothing.
  const noKeep = planMemoryArchive(memoryText(), { days: 30, keepLatest: 0, now: NOW })
  assert.equal(noKeep.archiveable, 25)
  const none = planMemoryArchive(memoryText(), { days: 1000, keepLatest: 20, now: NOW })
  assert.equal(none.archiveable, 0)
  assert.equal(none.nextText, null)
})

test('archiveMemory writes the archive file, leaves a pointer, and is idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-archive-core-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await writeFile(join(root, '.dshwolf/memory.md'), memoryText(), 'utf8')

    assert.equal((await brain.memoryArchiveDue({ days: 30, keepLatest: 20, now: NOW })).due, true)

    const result = await brain.archiveMemory({ days: 30, keepLatest: 20, now: NOW })
    assert.equal(result.archived, 10)
    assert.equal(result.kept, 20)
    assert.ok(result.archive !== null)
    assert.match(result.archive, /^\.dshwolf\/archive\/memory-/)

    const live = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
    assert.doesNotMatch(live, /row-00/)
    assert.match(live, /row-10/)
    assert.match(live, /row-29/)
    assert.match(live, /archived 10 older memory row\(s\) to \.dshwolf\/archive\/memory-/)
    assert.equal(live.split('\n').filter((line) => /^\| 2025-12-01/.test(line)).length, 15)

    const archived = await readFile(join(root, result.archive), 'utf8')
    assert.match(archived, /^# Archived memory \(10 rows, archived /)
    assert.match(archived, /row-00/)
    assert.match(archived, /row-09/)
    assert.doesNotMatch(archived, /row-10/)
    assert.deepEqual(await readdir(join(root, '.dshwolf/archive')), [result.archive.split('/').at(-1)])

    const again = await brain.archiveMemory({ days: 30, keepLatest: 20, now: NOW })
    assert.deepEqual(again, { archived: 0, kept: 20, archive: null })
    assert.equal((await brain.memoryArchiveDue({ days: 30, keepLatest: 20, now: NOW })).due, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
