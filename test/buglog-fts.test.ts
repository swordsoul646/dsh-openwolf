import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WolfBrain } from '../src/brain.ts'
import { scanCodebase } from '../src/scanner.ts'
import {
  buglogFtsPath,
  searchBuglogFts,
  sqliteAvailable,
} from '../src/buglog-fts.ts'
import type { SqliteModule } from '../src/buglog-fts.ts'

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-buglog-fts-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const sampleBugs = [
  {
    id: 'a',
    error_message: 'TypeError: x is not a function',
    fix: 'added a guard',
    file: 'src/index.ts',
  },
  {
    id: 'b',
    error_message: 'ENOENT on missing config',
    fix: 'created defaults',
    file: 'src/config.ts',
  },
]

test('searchBugs ranks entries that match more query terms first', { skip: !sqliteAvailable() }, async () => {
  await withRoot(async (root) => {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const both = await brain.logBug('network timeout while reading login credentials', 'retry login with backoff', 'src/auth.ts')
    await brain.logBug('worker timeout with no progress', 'increase the pool size', 'src/worker.ts')
    await brain.logBug('login rejected', 'reset the session', 'src/auth.ts')

    const hits = await brain.searchBugs('login timeout')
    assert.equal(hits.length, 3)
    assert.equal(hits[0]?.id, both.id, 'the entry containing both terms must rank first')

    // No field contains the literal phrase, so this result can only come from
    // the tokenized FTS index, not from the legacy substring matcher.
    assert.deepEqual(await brain.searchBugs('login timeout', 0), [])
  })
})

test('searchBugs keeps legacy empty-query ordering and no-match behavior', async () => {
  await withRoot(async (root) => {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const first = await brain.logBug('first failure', 'first fix')
    const second = await brain.logBug('second failure', 'second fix')

    const all = await brain.searchBugs('')
    assert.deepEqual(all.map((bug) => bug.id), [second.id, first.id])
    assert.deepEqual((await brain.searchBugs('', 1)).map((bug) => bug.id), [second.id])
    assert.deepEqual(await brain.searchBugs('zzz-definitely-missing-token'), [])
  })
})

test('FTS reports unavailable instead of throwing when SQLite cannot be used', async () => {
  await withRoot(async (root) => {
    const none = await searchBuglogFts(root, sampleBugs, 'TypeError', 10, {
      loadSqlite: () => null,
    })
    assert.equal(none, null)

    const brokenLoader = (): SqliteModule => ({
      DatabaseSync: class {
        constructor() {
          throw new Error('corrupt index')
        }
      } as unknown as SqliteModule['DatabaseSync'],
    })
    const broken = await searchBuglogFts(root, sampleBugs, 'TypeError', 10, {
      loadSqlite: brokenLoader,
    })
    assert.equal(broken, null)
    assert.equal(sqliteAvailable(brokenLoader), false)
    await assert.rejects(stat(buglogFtsPath(root)))
  })
})

test('FTS returns null for empty or tokenless queries', async () => {
  await withRoot(async (root) => {
    assert.equal(await searchBuglogFts(root, sampleBugs, '', 10), null)
    assert.equal(await searchBuglogFts(root, sampleBugs, '  !!!  ', 10), null)
  })
})

test('WolfBrain falls back and logging still works when the index cache is unusable', async () => {
  await withRoot(async (root) => {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    // A file where the cache directory belongs makes SQLite unusable without
    // depending on platform permissions or a real corrupt database.
    await writeFile(join(root, '.dshwolf', 'cache'), 'not a directory', 'utf8')

    const record = await brain.logBug('ENOENT: config.json missing', 'write defaults', 'src/config.ts')
    const hits = await brain.searchBugs('ENOENT')
    assert.deepEqual(hits.map((bug) => bug.id), [record.id])
    assert.deepEqual(await brain.searchBugs('nothing-matches-this'), [])

    await brain.logBug('second failure after fallback', 'second fix')
    assert.equal((await brain.readBuglog()).bugs.length, 2)
  })
})

test('search after logging finds the new bug and keeps older entries searchable', { skip: !sqliteAvailable() }, async () => {
  await withRoot(async (root) => {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const first = await brain.logBug('disk quota exceeded while writing temp file', 'clean the temp directory', 'src/io.ts')
    assert.deepEqual((await brain.searchBugs('quota')).map((bug) => bug.id), [first.id])
    await stat(buglogFtsPath(join(root, '.dshwolf', 'cache')))

    const second = await brain.logBug('socket hang up during login', 'add a retry loop', 'src/http.ts')
    assert.deepEqual((await brain.searchBugs('socket')).map((bug) => bug.id), [second.id])
    assert.deepEqual((await brain.searchBugs('quota')).map((bug) => bug.id), [first.id])
  })
})

test('a bare-array buglog is normalized, indexed, and rebuilt when its content changes', { skip: !sqliteAvailable() }, async () => {
  await withRoot(async (root) => {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const logPath = join(root, '.dshwolf', 'buglog.json')
    await writeFile(logPath, JSON.stringify([
      { error_message: 'ENOENT while loading config', fix: 'created defaults' },
    ]), 'utf8')

    const first = await brain.searchBugs('loading defaults')
    assert.equal(first.length, 1)
    assert.equal(first[0]?.error_message, 'ENOENT while loading config')

    // Overwrite the source of truth without going through logBug: the index
    // must notice the changed records (revision check) and rebuild.
    await writeFile(logPath, JSON.stringify([
      { error_message: 'ENOENT while loading config', fix: 'created defaults' },
      { error_message: 'permission denied on socket', fix: 'relaxed socket file mode' },
    ]), 'utf8')
    const second = await brain.searchBugs('socket permission')
    assert.equal(second.length, 1)
    assert.match(second[0]?.error_message ?? '', /permission denied/)
  })
})

test('the derived index under .dshwolf is excluded from code scans', async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, '.dshwolf', 'cache'), { recursive: true })
    await writeFile(join(root, 'src', 'app.ts'), 'export const answer = 42\n', 'utf8')
    await writeFile(buglogFtsPath(join(root, '.dshwolf', 'cache')), 'derived index placeholder', 'utf8')

    const map = await scanCodebase(root, {
      maxFiles: 1000,
      maxFileBytes: 1 << 20,
      symbols: true,
      // Even when dot-paths are otherwise included, the plugin's brain-dir
      // ignore rule must keep the derived cache out of the map.
      hidden: true,
      extraIgnore: ['.dshwolf'],
      useGitignore: true,
      sortBy: 'path',
    })
    assert.ok(map.files.some((file) => file.path === 'src/app.ts'))
    assert.ok(
      !map.files.some((file) => file.path.startsWith('.dshwolf/') || file.path.includes('buglog-fts.db')),
      'the disposable index must never enter the anatomy map',
    )
  })
})
