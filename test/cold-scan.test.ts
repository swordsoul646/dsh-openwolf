import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import { scanCodebase } from '../src/scanner.ts'
import { WolfBrain } from '../src/brain.ts'
import * as openwolf from '../src/index.ts'
import type { ScanOptions } from '../src/types.ts'

const opts: ScanOptions = {
  maxFiles: 1000,
  maxFileBytes: 1 << 20,
  symbols: true,
  hidden: false,
  extraIgnore: ['node_modules', '*.log', '.dshwolf'],
  useGitignore: true,
  sortBy: 'path',
}

test('wolf_scan cold start verifies the durable index without a prior refresh', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cold-'))
  try {
    await writeFile(join(root, 'note.txt'), 'hello\n')
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const map = await scanCodebase(root, opts)
    await brain.writeAnatomyIndex(map)
    await brain.writeScanState({
      last_scanned: new Date().toISOString(),
      total_files: map.totalFiles,
      total_lines: map.totalLines,
    })

    const app = new Context()
    app.plugin(SystemPrompt)
    app.plugin(ToolRuntime)
    app.plugin(openwolf, { watch: false, injectAgentsMd: false, skillsEnabled: false, digestEnabled: false })
    let tools
    for (let i = 0; i < 200; i++) {
      tools = app.get('tools')
      if (tools !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(tools, 'tools service mounted')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const result = await tools.execute({
      callId: CallId('cold-scan'),
      name: 'wolf_scan',
      arguments: {},
      signal: new AbortController().signal,
      agent: { session: { header: { cwd: root } } },
    })
    assert.notEqual(result.isError, true)
    assert.equal(result.value?.fresh, true)
    assert.match(result.value?.report ?? '', /checked 1 indexed files/)
    assert.match(result.value?.report ?? '', /INDEX FRESH/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('wolf_refresh output stays lossless JSON when AGENTS.md injection is off', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-refresh-'))
  try {
    await writeFile(join(root, 'note.txt'), 'hello\n')
    const app = new Context()
    app.plugin(SystemPrompt)
    app.plugin(ToolRuntime)
    app.plugin(openwolf, { watch: false, injectAgentsMd: false, skillsEnabled: false, digestEnabled: false })
    let tools
    for (let i = 0; i < 200; i++) {
      tools = app.get('tools')
      if (tools !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(tools, 'tools service mounted')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const result = await tools.execute({
      callId: CallId('refresh-off'),
      name: 'wolf_refresh',
      arguments: {},
      signal: new AbortController().signal,
      agent: { session: { header: { cwd: root } } },
    })
    assert.notEqual(result.isError, true)
    const value = result.value as Record<string, unknown>
    assert.equal(value.injected, false)
    assert.equal('agentsMd' in value, false)
    assert.ok(Object.values(value).every((v) => v !== undefined), 'no undefined-valued fields')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
