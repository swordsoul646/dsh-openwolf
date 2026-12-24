import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  applyImportGraph,
  buildFocusedMap,
  checkIndexFreshness,
  compareIndexToStats,
  computeImportance,
  contentRootHash,
  contentSnapshot,
  estimateTokens,
  extractImportSpecifiers,
  findEntries,
  resolveImportGraph,
  sha256Hex,
  statSnapshot,
} from '../src/query.ts'
import { refreshMapFromIndex, scanCodebase } from '../src/scanner.ts'
import type { FileEntry, ScanOptions } from '../src/types.ts'

const opts: ScanOptions = {
  maxFiles: 1000,
  maxFileBytes: 1 << 20,
  symbols: true,
  symbolBackend: 'regex',
  symbolThresholdTokens: 500,
  hidden: false,
  extraIgnore: [],
  useGitignore: false,
  sortBy: 'path',
}

function makeEntry(path: string, extra: Partial<FileEntry> = {}): FileEntry {
  return {
    path,
    size: 1,
    lines: 1,
    symbols: [],
    summary: '',
    lang: 'ts',
    tokens: 1,
    skipped: false,
    ...extra,
  }
}

test('extractImportSpecifiers handles TS/JS import forms in source order', () => {
  const text = [
    "import { a } from './a'",
    "import type { B } from '../types'",
    "import './side-effect'",
    "export * from './reexport'",
    "const c = require('./cjs')",
    "const d = await import('./dynamic')",
    "import fs from 'node:fs'",
  ].join('\n')
  assert.deepEqual(extractImportSpecifiers(text, 'ts'), [
    './a', '../types', './side-effect', './reexport', './cjs', './dynamic', 'node:fs',
  ])
})

test('extractImportSpecifiers handles Python, Go, Rust, Java and C forms', () => {
  assert.deepEqual(
    extractImportSpecifiers([
      'import os, sys as system',
      'from . import sibling',
      'from .pkg.util import helper',
      'from collections import OrderedDict, defaultdict',
    ].join('\n'), 'py'),
    [
      'os', 'sys', '.', '.sibling', '.pkg.util', '.pkg.util.helper',
      'collections', 'collections.OrderedDict', 'collections.defaultdict',
    ],
  )
  assert.deepEqual(
    extractImportSpecifiers([
      'package main',
      'import "fmt"',
      'import (',
      '\t"example.com/app/svc"',
      '\talias "os"',
      ')',
    ].join('\n'), 'go'),
    ['example.com/app/svc', 'os', 'fmt'],
  )
  assert.deepEqual(
    extractImportSpecifiers([
      'use crate::foo::{Bar, baz::Qux};',
      'use super::*;',
      'mod child;',
      'use std::collections::HashMap;',
    ].join('\n'), 'rs'),
    ['crate::foo::Bar', 'crate::foo::baz::Qux', 'super', 'std::collections::HashMap', 'self::child'],
  )
  assert.deepEqual(
    extractImportSpecifiers([
      'package com.acme;',
      'import com.acme.util.Helper;',
      'import static com.acme.util.Helper.run;',
      'import com.acme.model.*;',
    ].join('\n'), 'java'),
    ['com.acme.util.Helper', 'com.acme.util.Helper.run', 'com.acme.model.*'],
  )
  assert.deepEqual(
    extractImportSpecifiers('#include <stdio.h>\n#include "local/util.h"\n', 'c'),
    ['stdio.h', 'local/util.h'],
  )
})

test('scanner records content hashes and resolves workspace imports across languages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-query-scan-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'pkg'), { recursive: true })
    await mkdir(join(root, 'app'), { recursive: true })
    await mkdir(join(root, 'svc'), { recursive: true })
    await mkdir(join(root, 'cmd'), { recursive: true })
    await mkdir(join(root, 'src', 'foo'), { recursive: true })
    await mkdir(join(root, 'src', 'main', 'java', 'com', 'acme', 'util'), { recursive: true })
    await writeFile(join(root, 'src/a.ts'), [
      "import { b } from './b'",
      "import { b as b2 } from './b.js'",
      "import fs from 'node:fs'",
      'export function a() { return b() + b2() }',
      '',
    ].join('\n'))
    await writeFile(join(root, 'src/b.ts'), 'export function b() { return 1 }\n')
    await writeFile(join(root, 'src/c.ts'), "import { a } from './a'\nexport const c = a\n")
    await writeFile(join(root, 'app/main.py'), 'from pkg import util\nfrom .local import x\n')
    await writeFile(join(root, 'app/local.py'), 'x = 1\n')
    await writeFile(join(root, 'pkg/util.py'), 'def helper():\n    return 1\n')
    await writeFile(join(root, 'cmd/main.go'), 'package main\nimport "example.com/demo/svc"\nfunc main() {}\n')
    await writeFile(join(root, 'svc/handler.go'), 'package svc\nfunc Handle() {}\n')
    await writeFile(join(root, 'svc/types.go'), 'package svc\ntype T struct{}\n')
    await writeFile(join(root, 'src/lib.rs'), 'mod foo;\n')
    await writeFile(join(root, 'src/foo.rs'), 'use crate::bar::Thing;\nmod sub;\n')
    await writeFile(join(root, 'src/bar.rs'), 'pub struct Thing;\n')
    await writeFile(join(root, 'src/foo/sub.rs'), 'pub fn sub() {}\n')
    await writeFile(join(root, 'src/main/java/com/acme/App.java'),
      'package com.acme;\nimport com.acme.util.Helper;\npublic class App {}\n')
    await writeFile(join(root, 'src/main/java/com/acme/util/Helper.java'),
      'package com.acme.util;\npublic class Helper {}\n')

    const map = await scanCodebase(root, opts)
    const byPath = new Map(map.files.map((file) => [file.path, file]))
    const ats = byPath.get('src/a.ts')!
    assert.deepEqual(ats.importSpecifiers, ['./b', './b.js', 'node:fs'])
    assert.deepEqual(ats.imports, ['src/b.ts'])
    assert.equal(ats.hash, sha256Hex(await readFile(join(root, 'src/a.ts'))))
    assert.deepEqual(byPath.get('src/c.ts')!.imports, ['src/a.ts'])
    assert.deepEqual(byPath.get('src/b.ts')!.imports, [])
    assert.deepEqual(byPath.get('app/main.py')!.imports, ['app/local.py', 'pkg/util.py'])
    assert.deepEqual(byPath.get('cmd/main.go')!.imports, ['svc/handler.go', 'svc/types.go'])
    assert.deepEqual(byPath.get('src/lib.rs')!.imports, ['src/foo.rs'])
    assert.deepEqual(byPath.get('src/foo.rs')!.imports, ['src/bar.rs', 'src/foo/sub.rs'])
    assert.deepEqual(byPath.get('src/main/java/com/acme/App.java')!.imports,
      ['src/main/java/com/acme/util/Helper.java'])
    assert.ok(map.files.every((file) => typeof file.hash === 'string' && /^[0-9a-f]{64}$/.test(file.hash)))

    const refreshed = await refreshMapFromIndex(
      root,
      { files: map.files, dirs: map.dirs, totalFiles: map.totalFiles, totalLines: map.totalLines },
      opts,
    )
    assert.equal(refreshed.reused, map.files.length)
    assert.equal(refreshed.analyzed, 0)
    const again = refreshed.map.files.find((file) => file.path === 'src/a.ts')!
    assert.deepEqual(again.imports, ['src/b.ts'])
    assert.equal(again.hash, ats.hash)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('resolveImportGraph drops unresolved and self edges without inventing dependencies', () => {
  const files = [
    makeEntry('src/a.ts', {
      importSpecifiers: ['./b', './missing', 'react', '@scope/pkg', './a'],
    }),
    makeEntry('src/b.ts', { importSpecifiers: [] }),
  ]
  const graph = resolveImportGraph(files)
  assert.deepEqual(graph['src/a.ts'], ['src/b.ts'])
  assert.deepEqual(graph['src/b.ts'], [])
  assert.deepEqual(resolveImportGraph([]), {})
  assert.deepEqual(applyImportGraph(files)[0]!.imports, ['src/b.ts'])
  assert.deepEqual(applyImportGraph([makeEntry('legacy.ts', { imports: ['kept.ts'] })])[0]!.imports, ['kept.ts'])
})

test('computeImportance ranks widely imported files above leaves', () => {
  const files = [
    makeEntry('a.ts', { imports: ['hub.ts'] }),
    makeEntry('b.ts', { imports: ['hub.ts'] }),
    makeEntry('c.ts', { imports: ['hub.ts'] }),
    makeEntry('hub.ts'),
  ]
  const ranks = computeImportance(files)
  assert.equal(Object.keys(ranks).length, 4)
  assert.ok(ranks['hub.ts']! > ranks['a.ts']!)
  for (const file of files) assert.ok(ranks[file.path]! > 0)
  const total = Object.values(ranks).reduce((sum, value) => sum + value, 0)
  assert.ok(Math.abs(total - 1) < 1e-9)
  assert.deepEqual(computeImportance([]), {})
  const uniform = computeImportance([makeEntry('x.ts'), makeEntry('y.ts')])
  assert.equal(uniform['x.ts'], 0.5)
  assert.equal(uniform['y.ts'], 0.5)
})

test('computeImportance ignores imports that do not resolve to indexed files', () => {
  const ranks = computeImportance([
    makeEntry('a.ts', { imports: ['missing.ts'] }),
    makeEntry('b.ts', { imports: ['missing.ts'] }),
  ])
  assert.equal(ranks['a.ts'], 0.5)
  assert.equal(ranks['b.ts'], 0.5)
})

test('findEntries matches path, symbols and summary, then ranks by importance', () => {
  const files = [
    makeEntry('src/query.ts', {
      symbols: ['findEntries', 'buildFocusedMap'],
      summary: 'Index query engine',
      lines: 120,
      tokens: 300,
    }),
    makeEntry('src/scanner.ts', { symbols: ['scanCodebase'], summary: 'Workspace scanner' }),
    makeEntry('docs/notes.md', { lang: 'md', summary: 'Needle documentation' }),
  ]
  const needle = findEntries(files, 'needle')
  assert.equal(needle.length, 1)
  assert.equal(needle[0]!.path, 'docs/notes.md')
  assert.deepEqual(needle[0]!.matched, ['summary'])
  const symbolHit = findEntries(files, 'buildFocusedMap')
  assert.equal(symbolHit[0]!.path, 'src/query.ts')
  assert.ok(symbolHit[0]!.matched.includes('symbol'))
  const pathHit = findEntries(files, 'query')
  assert.equal(pathHit[0]!.path, 'src/query.ts')
  assert.ok(pathHit[0]!.matched.includes('path'))
  assert.deepEqual(findEntries(files, 'no-such-term-xyz'), [])
  assert.equal(findEntries(files, 'query', { limit: 1 }).length, 1)
})

test('findEntries lets import importance break summary-match ties', () => {
  const files = [
    makeEntry('a.ts', { summary: 'needle alpha', imports: ['b.ts'] }),
    makeEntry('b.ts', { summary: 'needle beta' }),
    makeEntry('c.ts', { summary: 'needle gamma' }),
  ]
  const hits = findEntries(files, 'needle')
  assert.equal(hits.length, 3)
  assert.equal(hits[0]!.path, 'b.ts')
  assert.ok(hits[0]!.importance > hits[2]!.importance)
})

test('findEntries file mode returns one file description and symbol list', () => {
  const files = [
    makeEntry('src/query.ts', {
      symbols: ['findEntries'],
      symbolLines: [{ name: 'findEntries', line: 10, endLine: 20 }],
      summary: 'Query engine',
    }),
    makeEntry('src/other.ts'),
  ]
  const hits = findEntries(files, 'ignored when file is set', { file: './src/query.ts' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0]!.path, 'src/query.ts')
  assert.equal(hits[0]!.summary, 'Query engine')
  assert.deepEqual(hits[0]!.symbols, ['findEntries'])
  assert.deepEqual(hits[0]!.symbolLines, [{ name: 'findEntries', line: 10, endLine: 20 }])
  assert.deepEqual(findEntries(files, '', { file: 'src/missing.ts' }), [])
  assert.equal(findEntries(files, '', { file: 'query.ts' })[0]?.path, 'src/query.ts')
})

test('buildFocusedMap selects focus plus neighbors and stays inside the token budget', () => {
  const files = [
    makeEntry('src/query.ts', {
      summary: 'Index query engine',
      symbols: ['findEntries'],
      imports: ['src/types.ts'],
      lines: 300,
      tokens: 1000,
    }),
    makeEntry('src/types.ts', { summary: 'Shared types', lines: 100, tokens: 300 }),
    makeEntry('src/scanner.ts', {
      summary: 'Workspace scanner',
      imports: ['src/query.ts'],
      lines: 400,
      tokens: 1200,
    }),
    makeEntry('docs/notes.md', { lang: 'md', summary: 'Unrelated notes', lines: 10, tokens: 50 }),
  ]

  const focused = buildFocusedMap(files, { focus: 'query', budgetTokens: 2000 })
  assert.ok(focused.includes('`src/query.ts`'))
  assert.ok(focused.includes('`src/types.ts`'))
  assert.ok(focused.includes('`src/scanner.ts`'))
  assert.ok(!focused.includes('docs/notes.md'))
  assert.ok(estimateTokens(focused) <= 2000)

  const directory = buildFocusedMap(files, { focus: 'src', budgetTokens: 2000 })
  assert.ok(directory.includes('`src/query.ts`'))
  assert.ok(!directory.includes('docs/notes.md'))

  const tight = buildFocusedMap(files, { focus: 'query', budgetTokens: 60 })
  assert.ok(estimateTokens(tight) <= 60)
  assert.ok(tight.includes('omitted (budget 60 tokens)'))

  const recent = buildFocusedMap(files, { recentPaths: ['src/types.ts'], budgetTokens: 1500 })
  const recentLines = recent.split('\n').filter((line) => line.startsWith('- `'))
  assert.ok(recentLines[0]?.startsWith('- `src/types.ts`'))
  assert.ok(estimateTokens(recent) <= 1500)

  const noMatch = buildFocusedMap(files, { focus: 'zzz-does-not-exist', budgetTokens: 200 })
  assert.ok(noMatch.includes('No files match'))
  assert.ok(estimateTokens(noMatch) <= 200)
})

test('contentRootHash is order independent and changes with content or path', () => {
  const a = makeEntry('a.ts', { hash: sha256Hex('alpha') })
  const b = makeEntry('b.ts', { hash: sha256Hex('beta') })
  const root = contentRootHash([a, b])
  assert.equal(root.length, 64)
  assert.equal(root, contentRootHash([b, a]))
  assert.notEqual(root, contentRootHash([a, makeEntry('b.ts', { hash: sha256Hex('changed') })]))
  assert.notEqual(root, contentRootHash([a, makeEntry('c.ts', { hash: b.hash })]))
  assert.notEqual(root, contentRootHash([a]))
  assert.equal(contentRootHash([]), contentRootHash([]))
})

test('compareIndexToStats reports fresh, changed, added, removed and content changes', () => {
  const index = [
    makeEntry('src/a.ts', { size: 10, mtimeMs: 1000, hash: 'h1' }),
    makeEntry('src/b.ts', { size: 20, mtimeMs: 2000, hash: 'h2' }),
    makeEntry('src/c.ts', { size: 30, mtimeMs: 3000, hash: 'h3' }),
    makeEntry('src/d.ts', { size: 40, mtimeMs: 4000 }),
  ]
  const current = [
    { path: 'src/a.ts', size: 10, mtimeMs: 1000, hash: 'h1' },
    { path: 'src/b.ts', size: 21, mtimeMs: 2001, hash: 'h2x' },
    { path: 'src/d.ts', size: 40, mtimeMs: 4000 },
    { path: 'src/e.ts', size: 50, mtimeMs: 5000, hash: 'h5' },
  ]
  const report = compareIndexToStats(index, current)
  assert.equal(report.fresh, false)
  assert.deepEqual(report.changed, ['src/b.ts'])
  assert.deepEqual(report.added, ['src/e.ts'])
  assert.deepEqual(report.removed, ['src/c.ts'])
  assert.deepEqual(report.contentChanged, ['src/b.ts'])
  assert.deepEqual(report.missingHash, ['src/d.ts'])
  assert.equal(report.rootHash, contentRootHash(index))
  assert.equal(report.currentRootHash, null)

  const clean = compareIndexToStats(
    [index[0]!],
    [{ path: 'src/a.ts', size: 10, mtimeMs: 1000, hash: 'h1' }],
  )
  assert.equal(clean.fresh, true)
  assert.equal(clean.currentRootHash, clean.rootHash)

  const withinTolerance = compareIndexToStats(
    [makeEntry('x.ts', { size: 5, mtimeMs: 1000, hash: 'x' })],
    [{ path: 'x.ts', size: 5, mtimeMs: 1000.5, hash: 'x' }],
  )
  assert.equal(withinTolerance.fresh, true)
})

test('statSnapshot/contentSnapshot drive freshness checks against a real scan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-query-fresh-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src/a.ts'), 'export const a = 1\n')
    const stats = await statSnapshot(root, ['src/a.ts', 'src/missing.ts', '../outside.ts'])
    assert.equal(stats.length, 1)
    assert.equal(stats[0]!.path, 'src/a.ts')
    const content = await contentSnapshot(root, ['src/a.ts'])
    assert.equal(content[0]!.hash, sha256Hex('export const a = 1\n'))

    const map = await scanCodebase(root, opts)
    const report = compareIndexToStats(map.files, content)
    assert.equal(report.fresh, true)
    assert.equal(report.currentRootHash, report.rootHash)
    const checked = await checkIndexFreshness(root, map.files)
    assert.equal(checked.fresh, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
