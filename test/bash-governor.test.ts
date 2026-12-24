import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  BASH_COMMAND_FAMILIES,
  DEFAULT_BASH_FAMILY_ACTIONS,
  DEFAULT_BASH_GOVERNOR_CONFIG,
  condenseOutput,
  governBashOutput,
  parseBashCommand,
  parseSimpleFileRead,
  writeBashOutputCache,
  type BashReadRange,
} from '../src/bash-governor.ts'

function stripedOutput(lines: number, prefix = 'line'): string {
  return Array.from(
    { length: lines },
    (_, index) => `${prefix} ${String(index + 1).padStart(4, '0')} ${'x'.repeat(100)}`,
  ).join('\n')
}

function grepFlood(files: number, matchesPerFile: number): string {
  const lines: string[] = []
  for (let file = 0; file < files; file++) {
    for (let match = 0; match < matchesPerFile; match++) {
      lines.push(
        `src/file${file}.ts:${match + 1}:match ${match} in file ${file} with some realistic content padding here`,
      )
    }
  }
  return lines.join('\n') + '\n'
}

function gitShowOutput(): string {
  const body: string[] = []
  for (let i = 0; i < 40; i++) {
    body.push(`+added line ${i} with padding to make the diff body much larger than the summary`)
  }
  for (let i = 0; i < 20; i++) {
    body.push(`-removed line ${i} with padding to make the diff body much larger`)
  }
  return [
    'commit abc123',
    'Author: Test <test@example.com>',
    'Date:   Thu Jan 1 00:00:00 2026 +0000',
    '',
    '    fix parser',
    '',
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1,4 @@',
    ...body,
    'diff --git a/src/b.ts b/src/b.ts',
    'index 3333333..4444444 100644',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -3,2 +3,2 @@',
    '+b plus',
    '-b minus',
  ].join('\n')
}

test('parseBashCommand recognizes simple single-file reads with line ranges', () => {
  const cases: Array<{ command: string; path: string; range: BashReadRange }> = [
    { command: 'cat src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'cat -n src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'cat --number src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'cat -- src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'head -n 20 src/a.ts', path: 'src/a.ts', range: { kind: 'head', count: 20 } },
    { command: 'head -20 src/a.ts', path: 'src/a.ts', range: { kind: 'head', count: 20 } },
    { command: 'head --lines=15 src/a.ts', path: 'src/a.ts', range: { kind: 'head', count: 15 } },
    { command: 'head -n +2 src/a.ts', path: 'src/a.ts', range: { kind: 'head', count: 2 } },
    { command: 'head src/a.ts', path: 'src/a.ts', range: { kind: 'head', count: 10 } },
    { command: 'tail -n 20 src/a.ts', path: 'src/a.ts', range: { kind: 'tail', count: 20 } },
    { command: 'tail -20 src/a.ts', path: 'src/a.ts', range: { kind: 'tail', count: 20 } },
    { command: 'tail -n -2 src/a.ts', path: 'src/a.ts', range: { kind: 'tail', count: 2 } },
    { command: 'tail -n +5 src/a.ts', path: 'src/a.ts', range: { kind: 'from', start: 5 } },
    { command: "sed -n '10,20p' src/a.ts", path: 'src/a.ts', range: { kind: 'lines', start: 10, end: 20 } },
    { command: "sed -n '7p' src/a.ts", path: 'src/a.ts', range: { kind: 'lines', start: 7, end: 7 } },
    { command: "sed -n '12,$p' src/a.ts", path: 'src/a.ts', range: { kind: 'from', start: 12 } },
    { command: "sed -n 'p' src/a.ts", path: 'src/a.ts', range: { kind: 'all' } },
    { command: "sed -nE '1,3p' src/a.ts", path: 'src/a.ts', range: { kind: 'lines', start: 1, end: 3 } },
    { command: "sed -n -e '4,6p' src/a.ts", path: 'src/a.ts', range: { kind: 'lines', start: 4, end: 6 } },
    { command: 'nl -ba src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'nl -w 3 src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'tac src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'cat "src/my file.ts"', path: 'src/my file.ts', range: { kind: 'all' } },
    { command: 'LC_ALL=C cat src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'command cat src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'env FOO=1 cat src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: 'env -u FOO cat src/a.ts', path: 'src/a.ts', range: { kind: 'all' } },
    { command: '  cat src/a.ts\n', path: 'src/a.ts', range: { kind: 'all' } },
  ]
  for (const item of cases) {
    const parsed = parseBashCommand(item.command)
    assert.equal(parsed.family, 'file-read', item.command)
    assert.deepEqual(parsed.read, { path: item.path, range: item.range }, item.command)
  }
})

test('simple-read recognition rejects pipes, chains, redirections, expansions, and unknown options', () => {
  const notReads = [
    'cat a.txt b.txt',
    'cat a.txt | head',
    'cat a.txt > out',
    'cat a.txt && cat b.txt',
    'cat "$FILE"',
    'cat src/*.ts',
    'head -n $N a.txt',
    'head -c 10 a.txt',
    'tail -f log.txt',
    "sed 's/a/b/' a.txt",
    "sed -n '/x/p' a.txt",
    "sed -n -e '1p' -e '2p' a.txt",
    "sed -n '1,2p;3,4p' a.txt",
    "sed -n '0,2p' a.txt",
    'sed -n -f script.sed a.txt',
    'nl -w 5',
    'test -f a.txt',
  ]
  for (const command of notReads) {
    assert.equal(parseBashCommand(command).read, undefined, command)
  }
  assert.deepEqual(parseSimpleFileRead("sed -n '5,8p' src/a.ts"), {
    path: 'src/a.ts',
    range: { kind: 'lines', start: 5, end: 8 },
  })
  assert.equal(parseSimpleFileRead('cat a.txt b.txt'), null)
  const parsed = parseBashCommand('  cat src/a.ts\n')
  assert.equal(parsed.command, '  cat src/a.ts\n')
})

test('parseBashCommand classifies grep, git, test, build, and chained commands', () => {
  const cases: Array<[string, string]> = [
    ['cat src/a.ts', 'file-read'],
    ['head -n 2 src/a.ts', 'file-read'],
    ['rg -n foo src', 'grep'],
    ['grep -rn foo .', 'grep'],
    ['git grep foo', 'grep'],
    ['git show HEAD', 'git-show'],
    ['git --no-pager show HEAD', 'git-show'],
    ['git -C repo show HEAD', 'git-show'],
    ['git diff --stat', 'git-diff'],
    ['git log -p', 'git-diff'],
    ['git status', 'git'],
    ['git log --oneline', 'git'],
    ['diff -u a b', 'diff'],
    ['npm test', 'test'],
    ['pnpm run build', 'build'],
    ['npm run test:unit', 'test'],
    ['npm run typecheck', 'build'],
    ['npx vitest run', 'test'],
    ['pnpm exec vitest', 'test'],
    ['deno task test', 'test'],
    ['bun test', 'test'],
    ['node --test test/a.test.ts', 'test'],
    ['pytest -q', 'test'],
    ['python -m pytest', 'test'],
    ['python setup.py test', 'test'],
    ['go test ./...', 'test'],
    ['go build ./...', 'build'],
    ['cargo build', 'build'],
    ['cargo test', 'test'],
    ['tsc --noEmit', 'build'],
    ['make test', 'test'],
    ['make', 'build'],
    ['cd repo && npm test', 'test'],
    ['cat log | grep error', 'grep'],
    ['cat file | head', 'file-read'],
    ['ls -la', 'generic'],
    ['echo hi', 'generic'],
    ['npm install', 'generic'],
    ['test -f file', 'generic'],
  ]
  for (const [command, expected] of cases) {
    assert.equal(parseBashCommand(command).family, expected, command)
  }
})

test('default config keeps test/build advisory and other families on', () => {
  assert.equal(DEFAULT_BASH_GOVERNOR_CONFIG.mode, 'on')
  assert.equal(DEFAULT_BASH_GOVERNOR_CONFIG.thresholdTokens, 2000)
  assert.equal(DEFAULT_BASH_GOVERNOR_CONFIG.minSavingsRatio, 0.3)
  assert.equal(DEFAULT_BASH_GOVERNOR_CONFIG.families.test, 'suggest')
  assert.equal(DEFAULT_BASH_GOVERNOR_CONFIG.families.build, 'suggest')
  for (const family of BASH_COMMAND_FAMILIES) {
    if (family !== 'test' && family !== 'build') {
      assert.equal(DEFAULT_BASH_FAMILY_ACTIONS[family], 'on', family)
    }
  }
})

test('condenseOutput returns the documented five-field shape', () => {
  const result = condenseOutput('cat src/a.ts', 'small')
  assert.deepEqual(Object.keys(result).sort(), ['changed', 'family', 'originalTokens', 'savedTokens', 'text'])
})

test('grep condensation keeps per-file counts and first matches', () => {
  const output = grepFlood(8, 30)
  const result = condenseOutput('rg -n match src', output, {
    originalPath: '.dshwolf/cache/bash/grep.log',
  })
  assert.equal(result.family, 'grep')
  assert.equal(result.changed, true)
  assert.equal(result.originalTokens, Math.ceil(output.length / 4))
  assert.ok(result.savedTokens > 0)
  assert.match(result.text, /grep: 240 matches in 8 files/)
  assert.match(result.text, /src\/file0\.ts \(30 matches\)/)
  assert.match(result.text, /… 27 more matches in this file/)
  assert.ok(result.text.includes('Full original (~'))
  assert.ok(result.text.includes('.dshwolf/cache/bash/grep.log'))
  assert.ok(!result.text.includes('match 3 in file 0'))
  assert.ok(result.text.length < output.length)
})

test('grep condensation caps shown files and summarizes hidden ones', () => {
  const output = grepFlood(25, 30)
  const result = condenseOutput('rg -n match src', output, {
    thresholdTokens: 100,
    grepMaxFiles: 2,
    grepMatchesPerFile: 1,
  })
  assert.equal(result.changed, true)
  assert.ok(result.text.includes('src/file0.ts (30 matches)'))
  assert.ok(result.text.includes('… 23 more files, 690 matches; counts only:'))
  assert.ok(result.text.includes('src/file2.ts (30 matches)'))
  assert.ok(result.text.includes('src/file24.ts (30 matches)'))
})

test('grep condensation clips very long match lines with a factual marker', () => {
  const long = 'x'.repeat(1000)
  const lines: string[] = []
  for (let file = 0; file < 10; file++) {
    for (let match = 0; match < 20; match++) {
      lines.push(`src/f${file}.ts:${match + 1}:match ${long}`)
    }
  }
  const result = condenseOutput('rg match', lines.join('\n'), {
    thresholdTokens: 100,
    grepMatchMaxChars: 80,
    grepMatchesPerFile: 1,
    grepMaxFiles: 2,
  })
  assert.ok(result.text.includes('+926 chars'))
})

test('grep condensation handles heading and single-file formats', () => {
  const heading: string[] = []
  for (let file = 0; file < 5; file++) {
    heading.push(`src/h${file}.ts`)
    for (let match = 0; match < 30; match++) {
      heading.push(`${match + 1}:heading match ${match} ${'h'.repeat(60)}`)
    }
  }
  const headingResult = condenseOutput('rg --heading foo', heading.join('\n') + '\n', {
    thresholdTokens: 100,
  })
  assert.equal(headingResult.family, 'grep')
  assert.equal(headingResult.changed, true)
  assert.ok(headingResult.text.includes('src/h0.ts (30 matches)'))

  const single: string[] = []
  for (let match = 0; match < 300; match++) {
    single.push(`${match + 1}:single match ${match} ${'s'.repeat(60)}`)
  }
  const singleResult = condenseOutput('grep -n foo file.txt', single.join('\n') + '\n', {
    thresholdTokens: 100,
  })
  assert.equal(singleResult.family, 'grep')
  assert.equal(singleResult.changed, true)
  assert.ok(singleResult.text.includes('(single file)'))
  assert.ok(singleResult.text.includes('grep: 300 matches in 1 file'))
})

test('git show keeps the commit header and per-file diff stats', () => {
  const output = gitShowOutput()
  const result = condenseOutput('git show HEAD', output, {
    thresholdTokens: 10,
    originalPath: '.dshwolf/cache/bash/show.log',
  })
  assert.equal(result.family, 'git-show')
  assert.equal(result.changed, true)
  assert.ok(result.text.includes('commit abc123'))
  assert.ok(result.text.includes('Author: Test'))
  assert.ok(result.text.includes('fix parser'))
  assert.ok(result.text.includes('Files changed (2 files, +41 -21):'))
  assert.ok(result.text.includes('src/a.ts: +40 -20'))
  assert.ok(result.text.includes('src/b.ts: +1 -1'))
  assert.ok(!result.text.includes('added line 0'))
  assert.ok(!result.text.includes('diff --git'))
  assert.ok(result.text.includes('.dshwolf/cache/bash/show.log'))
})

test('git diff condenses to per-file stats and a git-show blob uses the window', () => {
  const diff = gitShowOutput().split('\n')
  const firstDiff = diff.findIndex((line) => line.startsWith('diff --git '))
  const result = condenseOutput('git diff', diff.slice(firstDiff).join('\n'), { thresholdTokens: 10 })
  assert.equal(result.family, 'git-diff')
  assert.equal(result.changed, true)
  assert.ok(result.text.includes('Files changed'))
  assert.ok(!result.text.includes('commit abc123'))

  const blob = stripedOutput(400, 'blob')
  const blobResult = condenseOutput('git show HEAD:src/big.ts', blob, { thresholdTokens: 100 })
  assert.equal(blobResult.family, 'git-show')
  assert.equal(blobResult.changed, true)
  assert.ok(blobResult.text.includes('omitted'))
  assert.ok(blobResult.text.includes('blob 0001'))
  assert.ok(blobResult.text.includes('blob 0400'))
})

test('git show --stat keeps every per-file stat line instead of windowing it', () => {
  const statLines = 150
  const lines = ['commit abc123', 'Author: Test', '', '    big change', '']
  for (let index = 0; index < statLines; index++) {
    lines.push(` src/file${String(index).padStart(3, '0')}.ts | ${index + 2} ++-`)
  }
  lines.push(` ${statLines} files changed, 300 insertions(+), 150 deletions(-)`)
  const output = lines.join('\n')
  const result = condenseOutput('git show --stat HEAD', output, {
    thresholdTokens: 10,
    headLines: 2,
    tailLines: 2,
  })
  assert.equal(result.family, 'git-show')
  assert.equal(result.changed, false)
  assert.equal(result.text, output)
  assert.ok(result.text.includes('src/file000.ts'))
  assert.ok(result.text.includes('src/file149.ts'))
})

test('file-read and generic windows keep head/tail lines and report omitted ranges', () => {
  const output = stripedOutput(100)
  const fileResult = condenseOutput('cat src/big.txt', output, {
    thresholdTokens: 100,
    headLines: 2,
    tailLines: 2,
  })
  assert.equal(fileResult.family, 'file-read')
  assert.equal(fileResult.changed, true)
  assert.ok(fileResult.text.includes('line 0001'))
  assert.ok(fileResult.text.includes('line 0100'))
  assert.ok(fileResult.text.includes('96 lines omitted: lines 3-98 of 100'))
  assert.ok(!fileResult.text.includes('line 0050'))

  const generic = condenseOutput('ls -la', output, {
    thresholdTokens: 100,
    headLines: 2,
    tailLines: 2,
  })
  assert.equal(generic.family, 'generic')
  assert.equal(generic.changed, true)
})

test('test and build output is advisory by default and replaceable only when enabled', () => {
  const output = stripedOutput(300, 'test')
  const testDefault = condenseOutput('npm test', output, { thresholdTokens: 100 })
  assert.equal(testDefault.family, 'test')
  assert.equal(testDefault.changed, false)
  assert.notEqual(testDefault.text, output)
  assert.ok(testDefault.savedTokens > 0)

  const testOn = condenseOutput('npm test', output, { thresholdTokens: 100, families: { test: 'on' } })
  assert.equal(testOn.changed, true)

  const buildDefault = condenseOutput('pnpm run build', output, { thresholdTokens: 100 })
  assert.equal(buildDefault.family, 'build')
  assert.equal(buildDefault.changed, false)

  const buildOn = condenseOutput('pnpm run build', output, {
    thresholdTokens: 100,
    families: { build: 'on' },
  })
  assert.equal(buildOn.changed, true)

  const suggested = condenseOutput('cat src/big.txt', output, { thresholdTokens: 100, mode: 'suggest' })
  assert.equal(suggested.changed, false)
  assert.notEqual(suggested.text, output)

  const off = condenseOutput('cat src/big.txt', output, { mode: 'off', thresholdTokens: 100 })
  assert.equal(off.changed, false)
  assert.equal(off.text, output)
  assert.equal(off.savedTokens, 0)

  const familyOff = condenseOutput('cat src/big.txt', output, {
    thresholdTokens: 100,
    families: { 'file-read': 'off' },
  })
  assert.equal(familyOff.text, output)
})

test('changed requires both the 2000-token threshold and 30% savings', () => {
  const atThreshold = condenseOutput('cat src/big.txt', 'a'.repeat(8000), {
    headChars: 100,
    tailChars: 100,
  })
  assert.equal(atThreshold.originalTokens, 2000)
  assert.equal(atThreshold.changed, true)

  const belowThreshold = condenseOutput('cat src/big.txt', 'a'.repeat(7996), {
    headChars: 100,
    tailChars: 100,
  })
  assert.equal(belowThreshold.originalTokens, 1999)
  assert.equal(belowThreshold.changed, false)
  assert.equal(belowThreshold.text, 'a'.repeat(7996))

  const lowSavings = condenseOutput('cat src/big.txt', 'a'.repeat(8000))
  assert.equal(lowSavings.originalTokens, 2000)
  assert.equal(lowSavings.changed, false)
  assert.equal(lowSavings.savedTokens, 0)

  const enoughSavings = condenseOutput('cat src/big.txt', 'a'.repeat(12000))
  assert.equal(enoughSavings.changed, true)
})

test('minSavingsRatio is configurable', () => {
  const lowered = condenseOutput('cat src/big.txt', 'a'.repeat(8000), { minSavingsRatio: 0.2 })
  assert.equal(lowered.changed, true)
  const raised = condenseOutput('cat src/big.txt', 'a'.repeat(12000), { minSavingsRatio: 0.99 })
  assert.equal(raised.changed, false)
})

test('stderr output is never condensed', () => {
  const output = stripedOutput(300)
  const result = condenseOutput('cat src/big.txt', output, {
    thresholdTokens: 100,
    stream: 'stderr',
  })
  assert.equal(result.family, 'file-read')
  assert.equal(result.changed, false)
  assert.equal(result.text, output)
  assert.equal(result.savedTokens, 0)
})

test('CJK, surrogate pairs, and large outputs are handled safely', () => {
  const emoji = '开头' + '😀'.repeat(5000) + '结尾'
  const emojiResult = condenseOutput('cat emoji.txt', emoji, { thresholdTokens: 10 })
  assert.equal(emojiResult.changed, true)
  assert.ok(emojiResult.text.includes('开头'))
  assert.ok(emojiResult.text.includes('结尾'))
  const unpaired = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  assert.equal(unpaired.test(emojiResult.text), false)

  const cjk = '汉'.repeat(20000)
  const cjkResult = condenseOutput('cat cjk.txt', cjk, { thresholdTokens: 10 })
  assert.equal(cjkResult.changed, true)
  assert.ok(cjkResult.savedTokens > 0)

  const huge = stripedOutput(1000, 'row')
  const hugeResult = condenseOutput('cat huge.txt', huge)
  assert.equal(hugeResult.changed, true)
  assert.ok(hugeResult.text.length < huge.length / 4)
  assert.ok(hugeResult.savedTokens > 10000)
})

test('writeBashOutputCache writes the original under .dshwolf/cache/bash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bash-cache-'))
  try {
    const output = 'original\noutput\n'
    const result = await writeBashOutputCache(root, 'run-1', output)
    assert.equal(result.saved, true)
    if (!result.saved) return
    assert.equal(result.path, '.dshwolf/cache/bash/run-1.log')
    assert.equal(result.bytes, Buffer.byteLength(output, 'utf8'))
    assert.equal(await readFile(result.absolutePath, 'utf8'), output)

    const escaped = await writeBashOutputCache(root, '../../escape', output)
    assert.equal(escaped.saved, true)
    if (escaped.saved) {
      assert.ok(escaped.path.startsWith('.dshwolf/cache/bash/'))
      assert.ok(!escaped.path.split('/').includes('..'))
      assert.equal(await readFile(escaped.absolutePath, 'utf8'), output)
    }

    const fallback = await writeBashOutputCache(root, 'brain', output, { brainDir: '../outside' })
    assert.equal(fallback.saved, true)
    if (fallback.saved) assert.ok(fallback.path.startsWith('.dshwolf/'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('writeBashOutputCache reports failure instead of a pointer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bash-cache-fail-'))
  try {
    const blocker = join(root, 'not-a-dir')
    await writeFile(blocker, 'x')
    const result = await writeBashOutputCache(blocker, 'id', 'output')
    assert.equal(result.saved, false)
    if (!result.saved) assert.ok(result.reason.length > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('governBashOutput saves the original before returning a pointer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bash-govern-'))
  try {
    const output = 'a'.repeat(12000)
    const result = await governBashOutput(root, 'cat src/big.txt', output, {
      id: 'g1',
      thresholdTokens: 10,
    })
    assert.equal(result.cache.saved, true)
    if (!result.cache.saved) return
    assert.equal(result.cache.path, '.dshwolf/cache/bash/g1.log')
    assert.equal(await readFile(result.cache.absolutePath, 'utf8'), output)
    assert.ok(result.text.includes(result.cache.path))
    assert.equal(result.changed, true)

    const small = await governBashOutput(root, 'cat small.txt', 'small', { id: 'g2' })
    assert.equal(small.cache.saved, false)
    if (!small.cache.saved) assert.equal(small.cache.reason, 'output was not condensed')
    assert.equal(small.text, 'small')

    const noCache = await governBashOutput(root, 'cat src/big.txt', output, {
      id: 'g3',
      thresholdTokens: 10,
      saveOriginal: false,
    })
    assert.equal(noCache.cache.saved, false)
    if (!noCache.cache.saved) assert.equal(noCache.cache.reason, 'cache disabled')
    assert.ok(!noCache.text.includes('.dshwolf/cache/bash'))
    assert.ok(noCache.text.includes('not saved'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('governBashOutput never points at an unwritten cache entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bash-govern-fail-'))
  try {
    const blocker = join(root, 'not-a-dir')
    await writeFile(blocker, 'x')
    const result = await governBashOutput(blocker, 'cat src/big.txt', 'a'.repeat(12000), {
      id: 'fail',
      thresholdTokens: 10,
    })
    assert.equal(result.cache.saved, false)
    assert.ok(!result.text.includes('.dshwolf/cache/bash'))
    assert.ok(result.text.includes('not saved'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
