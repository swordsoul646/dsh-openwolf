import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WolfBrain, planStatusArchive } from '../src/brain.ts'

const STATUS_TEXT = `# STATUS

## 🚀 Next phase

next phase stays

## ✅ Done

- newest done
- second done
- older one
- older two

## 🧭 Notes

- note stays
`

test('planStatusArchive keeps the newest Done entries and leaves Next phase/Notes alone', () => {
  const plan = planStatusArchive(STATUS_TEXT, {
    keepEntries: 2,
    archiveRel: '.dshwolf/archive/STATUS-test.md',
    archivedAt: '2026-12-26T00:00:00.000Z',
  })
  assert.equal(plan.archived, 2)
  assert.equal(plan.kept, 2)
  assert.match(plan.archivedText, /older one/)
  assert.match(plan.archivedText, /older two/)
  assert.doesNotMatch(plan.archivedText, /newest done/)
  assert.ok(plan.nextText !== null)
  assert.match(plan.nextText, /next phase stays/)
  assert.match(plan.nextText, /note stays/)
  assert.match(plan.nextText, /- newest done/)
  assert.match(plan.nextText, /- second done/)
  assert.doesNotMatch(plan.nextText, /older one/)
  assert.match(plan.nextText, /archived 2 older Done entries to \.dshwolf\/archive\/STATUS-test\.md/)
})

test('planStatusArchive is a no-op when Done has no more than keepEntries', () => {
  const plan = planStatusArchive(STATUS_TEXT, {
    keepEntries: 4,
    archiveRel: '.dshwolf/archive/STATUS-test.md',
    archivedAt: '2026-12-26T00:00:00.000Z',
  })
  assert.equal(plan.archived, 0)
  assert.equal(plan.kept, 4)
  assert.equal(plan.nextText, null)
})

test('archiveStatus only archives when over budget and is idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-status-archive-core-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await writeFile(join(root, '.dshwolf/STATUS.md'), STATUS_TEXT, 'utf8')

    const skipped = await brain.archiveStatus({ keepEntries: 2, budgetTokens: 10000 })
    assert.deepEqual(skipped, { archived: 0, kept: 0, archive: null })

    const result = await brain.archiveStatus({ keepEntries: 2, budgetTokens: 1 })
    assert.equal(result.archived, 2)
    assert.equal(result.kept, 2)
    assert.ok(result.archive !== null)
    assert.match(result.archive, /^\.dshwolf\/archive\/STATUS-/)

    const live = await readFile(join(root, '.dshwolf/STATUS.md'), 'utf8')
    assert.match(live, /next phase stays/)
    assert.match(live, /note stays/)
    assert.match(live, /- newest done/)
    assert.match(live, /- second done/)
    assert.doesNotMatch(live, /older one/)
    assert.match(live, /archived 2 older Done entries to \.dshwolf\/archive\/STATUS-/)

    const archived = await readFile(join(root, result.archive), 'utf8')
    assert.match(archived, /older one/)
    assert.match(archived, /older two/)

    const again = await brain.archiveStatus({ keepEntries: 2, budgetTokens: 1 })
    assert.deepEqual(again, { archived: 0, kept: 2, archive: null })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
