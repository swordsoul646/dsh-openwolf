import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { scanCodebase } from '../src/scanner.ts'
import { renderMap } from '../src/render.ts'
import type { ScanOptions } from '../src/types.ts'

const opts: ScanOptions = {
  maxFiles: 1000,
  maxFileBytes: 1 << 20,
  symbols: true,
  hidden: false,
  extraIgnore: ['node_modules'],
  useGitignore: true,
  sortBy: 'path',
}

let root = ''
let cleanup: () => Promise<void> = async () => {}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'openwolf-render-'))
  cleanup = () => rm(root, { recursive: true, force: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/index.ts'), 'export function main() {}\n')
  await writeFile(join(root, 'src/util.ts'), 'export const util = 1\n')
  await writeFile(join(root, 'README.md'), '# Demo\n')
})

after(async () => {
  await cleanup()
})

test('renderMap produces grouped markdown with symbols', async () => {
  const map = await scanCodebase(root, opts)
  const { text, truncated } = renderMap(map, 65536)
  assert.equal(truncated, false)
  assert.match(text, /# Code Map/)
  assert.match(text, /## src/)
  assert.match(text, /`src\/index\.ts`/)
  assert.match(text, /main/)
})

test('renderMap truncates at the byte budget', async () => {
  const map = await scanCodebase(root, opts)
  const { text, truncated } = renderMap(map, 128)
  assert.equal(truncated, true)
  assert.ok(text.length <= 128 + 64)
})
