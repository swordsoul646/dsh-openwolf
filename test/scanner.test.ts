import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  scanCodebase, summarizeFile, resolveInside, dirsFromFiles, refreshMapFromIndex,
  mergePartialMap, walkWorkspace, DEFAULT_IGNORE_PATTERNS,
} from '../src/scanner.ts'
import type { ScanOptions } from '../src/types.ts'

const opts: ScanOptions = {
  maxFiles: 1000,
  maxFileBytes: 1 << 20,
  symbols: true,
  hidden: false,
  extraIgnore: ['node_modules', '*.log'],
  useGitignore: true,
  sortBy: 'path',
}

let root = ''
let cleanup: () => Promise<void> = async () => {}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'openwolf-test-'))
  cleanup = () => rm(root, { recursive: true, force: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await mkdir(join(root, '.hidden-dir'), { recursive: true })
  await writeFile(join(root, 'src/index.ts'), [
    'export const version = "1.0.0"',
    'export function createApp() { return {} }',
    'class Server {',
    '  async listen() {}',
    '}',
    '',
  ].join('\n'))
  await writeFile(join(root, 'src/server.go'), [
    'package main',
    'func main() {}',
    'type Config struct { Port int }',
    '',
  ].join('\n'))
  await writeFile(join(root, 'README.md'), '# Demo\n\nA tiny fixture project.\n')
  await writeFile(join(root, 'node_modules/dep.js'), 'module.exports = 1\n')
  await writeFile(join(root, '.hidden-dir/secret.txt'), 'hidden\n')
  await writeFile(join(root, 'debug.log'), 'log line\n')
  await writeFile(join(root, '.gitignore'), 'dist/\n*.log\n')
})

after(async () => {
  await cleanup()
})

test('scanCodebase builds a compact map with ignores applied', async () => {
  const map = await scanCodebase(root, opts)
  assert.equal(map.root, root)
  assert.equal(map.totalFiles, 3)
  const paths = map.files.map((f) => f.path)
  assert.deepEqual(paths, ['README.md', 'src/index.ts', 'src/server.go'])
  const index = map.files.find((f) => f.path === 'src/index.ts')!
  assert.equal(index.lang, 'ts')
  assert.equal(index.lines, 5)
  // auto backend resolves to lezer for ts: source order, with end lines.
  assert.deepEqual(index.symbols, ['version', 'createApp', 'Server'])
  assert.ok((index.symbolLines ?? []).every((s) => typeof s.endLine === 'number' && typeof s.tokens === 'number'))
  // Language-aware description: exports summary replaces the bare first line.
  assert.equal(index.summary, 'Exports version, createApp')
  const readme = map.files.find((f) => f.path === 'README.md')!
  assert.equal(readme.lang, 'md')
  // dirs aggregates
  const srcDir = map.dirs.find((d) => d.path === 'src')!
  assert.equal(srcDir.files, 2)
  assert.ok(srcDir.lines >= 4)
})

test('scanCodebase honors maxFiles cap', async () => {
  const capped = await scanCodebase(root, { ...opts, maxFiles: 2 })
  assert.equal(capped.truncated, true)
  assert.equal(capped.files.length, 2)
  assert.ok(capped.skippedFiles >= 1)
})

test('scanCodebase includes hidden entries when hidden=true', async () => {
  const map = await scanCodebase(root, { ...opts, hidden: true })
  assert.ok(map.files.some((f) => f.path === '.hidden-dir/secret.txt'))
})

test('summarizeFile returns a bounded digest', async () => {
  const digest = await summarizeFile(root, 'src/index.ts', opts, 256)
  assert.equal(digest.exists, true)
  assert.equal(digest.lang, 'ts')
  assert.ok((digest.symbols ?? []).includes('createApp'))
  assert.ok((digest.preview ?? '').startsWith('export const'))
})

test('summarizeFile rejects traversal and missing files', async () => {
  assert.equal((await summarizeFile(root, '../outside.ts', opts)).exists, false)
  assert.equal((await summarizeFile(root, 'nope.ts', opts)).exists, false)
  assert.equal((await summarizeFile(root, 'C:\\evil.ts', opts)).exists, false)
})

test('resolveInside contains paths', () => {
  assert.equal(resolveInside(root, 'src/index.ts'), `${root}/src/index.ts`)
  assert.equal(resolveInside(root, '../x'), null)
  assert.equal(resolveInside(root, 'a/../../x'), null)
  assert.equal(resolveInside(root, 'C:\\abs.ts'), null)
  assert.equal(resolveInside(root, '/abs.ts'), null)
})

test('dirsFromFiles aggregates per-directory counts (post-write sync)', () => {
  const files = [
    { path: 'src/a.ts', size: 10, lines: 5, symbols: [], summary: '', lang: 'ts', tokens: 3, skipped: false },
    { path: 'src/deep/b.ts', size: 20, lines: 8, symbols: [], summary: '', lang: 'ts', tokens: 5, skipped: false },
    { path: 'root.ts', size: 30, lines: 3, symbols: [], summary: '', lang: 'ts', tokens: 8, skipped: false },
  ]
  const dirs = dirsFromFiles(files)
  const byPath = new Map(dirs.map((d) => [d.path, d]))
  assert.equal(byPath.get('src')?.files, 2)
  assert.equal(byPath.get('src')?.lines, 13)
  assert.equal(byPath.get('src')?.bytes, 30)
  assert.equal(byPath.get('src/deep')?.files, 1)
  assert.equal(byPath.get('')?.files, 3)
})

test('CJK text files record on-disk byte size and are reused by incremental refresh', async () => {
  const cjkRoot = await mkdtemp(join(tmpdir(), 'openwolf-cjk-'))
  try {
    const name = '台词.txt'
    const content = '第一行台词\n第二行台词\n'
    await writeFile(join(cjkRoot, name), content, 'utf8')
    const map = await scanCodebase(cjkRoot, opts)
    const entry = map.files.find((f) => f.path === name)!
    const st = await stat(join(cjkRoot, name))
    assert.equal(entry.size, st.size)
    assert.equal(entry.size, Buffer.byteLength(content, 'utf8'))
    assert.equal(entry.tokens, Math.max(1, Math.ceil(entry.size / 4)))
    assert.equal(map.totalBytes, st.size)
    const refreshed = await refreshMapFromIndex(
      cjkRoot,
      { files: map.files, dirs: map.dirs, totalFiles: map.totalFiles, totalLines: map.totalLines },
      opts,
    )
    assert.equal(refreshed.reused, 1)
    assert.equal(refreshed.analyzed, 0)
    assert.equal(refreshed.map.files.find((f) => f.path === name)?.size, st.size)
  } finally {
    await rm(cjkRoot, { recursive: true, force: true })
  }
})

test('default exclusions cover lockfiles, agent configs and minified artifacts', () => {
  for (const pattern of ['pnpm-lock.yaml', 'package-lock.json', '*.min.js', '*.map', '.claude', '.codex', '.opencode', '.DS_Store']) {
    assert.ok(DEFAULT_IGNORE_PATTERNS.includes(pattern), `missing default exclusion ${pattern}`)
  }
})

test('scanner skips Python virtualenvs even when the directory name is not .venv', async () => {
  const venvRoot = await mkdtemp(join(tmpdir(), 'openwolf-venv-'))
  try {
    await mkdir(join(venvRoot, 'myenv', 'lib'), { recursive: true })
    await writeFile(join(venvRoot, 'myenv', 'pyvenv.cfg'), 'home = /usr/bin\n')
    await writeFile(join(venvRoot, 'myenv', 'lib', 'module.py'), 'def hidden(): pass\n')
    await writeFile(join(venvRoot, 'main.py'), 'print(1)\n')
    const map = await scanCodebase(venvRoot, opts)
    assert.deepEqual(map.files.map((f) => f.path), ['main.py'])
  } finally {
    await rm(venvRoot, { recursive: true, force: true })
  }
})

test('partial scans merge with the previous index instead of dropping entries', async () => {
  const partialRoot = await mkdtemp(join(tmpdir(), 'openwolf-partial-'))
  try {
    await writeFile(join(partialRoot, 'a.ts'), 'export const a = 1\n')
    await writeFile(join(partialRoot, 'b.ts'), 'export const b = 2\n')
    const full = await scanCodebase(partialRoot, opts)
    const partial = await scanCodebase(partialRoot, { ...opts, maxFiles: 1 })
    assert.equal(partial.truncated, true)
    const merged = mergePartialMap(partial, full)
    assert.equal(merged.files.length, 2)
    assert.equal(merged.totalFiles, 2)
    assert.deepEqual(merged.files.map((f) => f.path).sort(), ['a.ts', 'b.ts'])
  } finally {
    await rm(partialRoot, { recursive: true, force: true })
  }
})

test('nested .dshwolf boundaries prune subtrees and are reported', async () => {
  const scopeRoot = await mkdtemp(join(tmpdir(), 'openwolf-scope-'))
  try {
    await mkdir(join(scopeRoot, 'src'), { recursive: true })
    await mkdir(join(scopeRoot, 'sub', '.dshwolf'), { recursive: true })
    await mkdir(join(scopeRoot, 'sub', 'deep'), { recursive: true })
    await mkdir(join(scopeRoot, '.dshwolf'), { recursive: true })
    await writeFile(join(scopeRoot, 'src', 'app.ts'), 'export const app = 1\n')
    await writeFile(join(scopeRoot, 'sub', 'inner.ts'), 'export const inner = 1\n')
    await writeFile(join(scopeRoot, 'sub', 'deep', 'deeper.ts'), 'export const deeper = 1\n')
    await writeFile(join(scopeRoot, '.dshwolf', 'anatomy.md'), '# brain\n')

    const map = await scanCodebase(scopeRoot, opts)
    assert.deepEqual(map.files.map((f) => f.path), ['src/app.ts'])
    assert.deepEqual(map.scopes, [{ path: 'sub', marker: '.dshwolf' }])

    // Root's own marker never prunes the root; it stays content-ignored even
    // when hidden entries are scanned, and detection is independent of hidden.
    const hiddenMap = await scanCodebase(scopeRoot, { ...opts, hidden: true })
    assert.deepEqual(hiddenMap.files.map((f) => f.path), ['src/app.ts'])
    assert.deepEqual(hiddenMap.scopes, [{ path: 'sub', marker: '.dshwolf' }])

    const walked = await walkWorkspace(scopeRoot, opts)
    assert.deepEqual(walked.files, ['src/app.ts'])
    assert.deepEqual(walked.scopes, [{ path: 'sub', marker: '.dshwolf' }])
  } finally {
    await rm(scopeRoot, { recursive: true, force: true })
  }
})

test('scope marker configuration recognizes custom names but not .wolf by default', async () => {
  const markerRoot = await mkdtemp(join(tmpdir(), 'openwolf-marker-'))
  try {
    await mkdir(join(markerRoot, 'sub', '.wolf'), { recursive: true })
    await mkdir(join(markerRoot, 'mod', '.custom'), { recursive: true })
    await writeFile(join(markerRoot, 'sub', 'keep.ts'), 'export const keep = 1\n')
    await writeFile(join(markerRoot, 'sub', '.wolf', 'note.ts'), 'export const note = 1\n')
    await writeFile(join(markerRoot, 'mod', 'keep.ts'), 'export const keepMod = 1\n')
    await writeFile(join(markerRoot, 'mod', '.custom', 'note.ts'), 'export const noteMod = 1\n')

    // `.wolf` is not a boundary: the parent still indexes its sibling files.
    const byDefault = await scanCodebase(markerRoot, { ...opts, hidden: true })
    assert.ok(byDefault.files.some((f) => f.path === 'sub/keep.ts'))
    assert.ok(byDefault.files.some((f) => f.path === 'mod/keep.ts'))
    assert.ok(byDefault.files.some((f) => f.path === 'mod/.custom/note.ts'))
    assert.deepEqual(byDefault.scopes, [])

    const custom = await scanCodebase(markerRoot, {
      ...opts, hidden: true, scopeMarkers: ['.dshwolf', '.custom'],
    })
    assert.ok(custom.files.some((f) => f.path === 'sub/.wolf/note.ts'))
    assert.ok(!custom.files.some((f) => f.path.startsWith('mod/')))
    assert.deepEqual(custom.scopes, [{ path: 'mod', marker: '.custom' }])
  } finally {
    await rm(markerRoot, { recursive: true, force: true })
  }
})

test('partial merge drops entries under confirmed boundaries but keeps cap-unscanned files', async () => {
  const mergeRoot = await mkdtemp(join(tmpdir(), 'openwolf-scope-merge-'))
  try {
    await mkdir(join(mergeRoot, 'sub'), { recursive: true })
    await writeFile(join(mergeRoot, 'a.ts'), 'export const a = 1\n')
    await writeFile(join(mergeRoot, 'b.ts'), 'export const b = 1\n')
    await writeFile(join(mergeRoot, 'sub', 'x.ts'), 'export const x = 1\n')
    const full = await scanCodebase(mergeRoot, opts)
    assert.ok(full.files.some((f) => f.path === 'sub/x.ts'))
    assert.deepEqual(full.scopes, [])

    await mkdir(join(mergeRoot, 'sub', '.dshwolf'), { recursive: true })
    const partial = await scanCodebase(mergeRoot, { ...opts, maxFiles: 1 })
    assert.equal(partial.truncated, true)
    assert.deepEqual(partial.scopes, [{ path: 'sub', marker: '.dshwolf' }])
    assert.ok(!partial.files.some((f) => f.path === 'sub/x.ts'))

    const merged = mergePartialMap(partial, full, partial.scopes!.map((scope) => scope.path))
    assert.deepEqual(merged.files.map((f) => f.path).sort(), ['a.ts', 'b.ts'])
    assert.deepEqual(merged.scopes, [{ path: 'sub', marker: '.dshwolf' }])
  } finally {
    await rm(mergeRoot, { recursive: true, force: true })
  }
})

test('removing a scope marker reindexes the subtree and removes the boundary', async () => {
  const toggleRoot = await mkdtemp(join(tmpdir(), 'openwolf-scope-toggle-'))
  try {
    await mkdir(join(toggleRoot, 'sub', '.dshwolf'), { recursive: true })
    await writeFile(join(toggleRoot, 'sub', 'x.ts'), 'export const x = 1\n')
    const bounded = await scanCodebase(toggleRoot, opts)
    assert.deepEqual(bounded.files, [])
    assert.deepEqual(bounded.scopes, [{ path: 'sub', marker: '.dshwolf' }])

    await rm(join(toggleRoot, 'sub', '.dshwolf'), { recursive: true, force: true })
    const reopened = await scanCodebase(toggleRoot, opts)
    assert.deepEqual(reopened.files.map((f) => f.path), ['sub/x.ts'])
    assert.deepEqual(reopened.scopes, [])
  } finally {
    await rm(toggleRoot, { recursive: true, force: true })
  }
})
