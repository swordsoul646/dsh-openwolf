import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime, defineTool } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as openwolf from '../src/index.ts'
import { WolfBrain } from '../src/brain.ts'

async function mount(root: string, config: Record<string, unknown> = {}) {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  const wolfFiber = app.plugin(openwolf, {
    watch: false,
    skillsEnabled: false,
    digestEnabled: false,
    interceptReads: true,
    interceptWrites: true,
    ...config,
  }) as unknown as { dispose?: () => Promise<void> }
  app.plugin({
    name: 'dummy-scope-tools',
    inject: ['tools'],
    apply(ctx: any) {
      ctx.tools.register(defineTool({
        name: 'read',
        description: 'dummy read',
        parameters: {
          file_path: { type: 'string', required: true },
          offset: { type: 'number' },
          limit: { type: 'number' },
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, v: unknown) => [{ type: 'text', text: String(v) }] },
        async execute(args: { file_path: string }) { return `content of ${args.file_path}` },
      }))
      ctx.tools.register(defineTool({
        name: 'write',
        description: 'dummy write',
        parameters: {
          file_path: { type: 'string', required: true },
          content: { type: 'string' },
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, v: unknown) => [{ type: 'text', text: String(v) }] },
        async execute(args: { file_path: string }) { return `wrote ${args.file_path}` },
      }))
    },
  })
  let tools: any
  for (let i = 0; i < 200; i++) {
    tools = app.get('tools')
    if (tools !== undefined) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(tools, 'tools service mounted')
  await new Promise((resolve) => setTimeout(resolve, 50))
  return {
    app,
    tools,
    dispose: async () => {
      await wolfFiber.dispose?.().catch(() => {})
    },
  }
}

function agentOf(id: string, root: string) {
  return { id, session: { id, header: { cwd: root } } }
}

function call(tools: any, name: string, args: Record<string, unknown>, agent: unknown) {
  return tools.execute({
    callId: CallId(`scope-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}

function contextText(result: any): string {
  return (result.additionalContexts ?? [])
    .map((m: any) => (m.content ?? []).map((b: any) => (b.type === 'text' ? b.text : '')).join(''))
    .join('\n')
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

test('parent map excludes nested scope files and reports the boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-scope-map-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'sub', '.dshwolf'), { recursive: true })
    await writeFile(join(root, 'src', 'app.ts'), 'export const app = 1\n')
    await writeFile(join(root, 'sub', 'inner.ts'), 'export const inner = 1\n')
    await writeFile(join(root, 'sub', '.dshwolf', 'STATUS.md'), '# sub brain\n')
    const { tools } = await mount(root)
    const agent = agentOf('scope-map-agent', root)

    const refreshed = await call(tools, 'wolf_refresh', {}, agent)
    assert.notEqual(refreshed.isError, true)
    assert.equal(refreshed.value?.totalFiles, 1)

    const map = await call(tools, 'wolf_map', {}, agent)
    assert.equal(map.value?.totalFiles, 1)
    assert.match(String(map.value?.map ?? ''), /Nested scopes excluded: sub \(\.dshwolf\)/)
    assert.doesNotMatch(String(map.value?.map ?? ''), /sub\/inner\.ts/)

    const brain = new WolfBrain(root, '.dshwolf')
    const index = await brain.readAnatomyIndex()
    assert.deepEqual(index?.files.map((f) => f.path), ['src/app.ts'])
    assert.deepEqual(index?.scopes, [{ path: 'sub', marker: '.dshwolf' }])
    const scanState = await brain.readScanState()
    assert.deepEqual(scanState.scopes, [{ path: 'sub', marker: '.dshwolf' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('read and write tracking skip files inside a nested scope boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-scope-hooks-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'sub', '.dshwolf'), { recursive: true })
    await mkdir(join(root, 'deep'), { recursive: true })
    await writeFile(join(root, 'src', 'app.ts'), 'export const app = 1\n')
    await writeFile(join(root, 'sub', 'inner.ts'), 'export const inner = 1\n')
    await writeFile(join(root, 'deep', 'x.ts'), 'export const x = 1\n')
    const { tools } = await mount(root, { duplicateReadMode: 'warn' })
    const agent = agentOf('scope-hooks-agent', root)
    const brain = new WolfBrain(root, '.dshwolf')

    // Warm the cache so the nested boundary is known.
    await call(tools, 'wolf_refresh', {}, agent)
    await call(tools, 'read', { file_path: 'sub/inner.ts' }, agent)
    const second = await call(tools, 'read', { file_path: 'sub/inner.ts' }, agent)
    assert.doesNotMatch(contextText(second), /anatomy:|already read this session/)
    await call(tools, 'write', { file_path: 'sub/inner.ts', content: 'changed' }, agent)
    let session = await brain.readSession('scope-hooks-agent')
    assert.equal(session.files_read['sub/inner.ts'], undefined)
    assert.equal(session.files_written.length, 0)
    assert.equal(session.edit_counts['sub/inner.ts'], undefined)

    // Parent-scope files are still tracked normally.
    await call(tools, 'read', { file_path: 'src/app.ts' }, agent)
    const rootSecond = await call(tools, 'read', { file_path: 'src/app.ts' }, agent)
    assert.match(contextText(rootSecond), /already read this session/)
    await call(tools, 'write', { file_path: 'src/app.ts', content: 'changed' }, agent)
    session = await brain.readSession('scope-hooks-agent')
    assert.ok(session.files_written.some((w) => w.file === 'src/app.ts'))

    // A marker created after the cache was warmed still blocks parent writes
    // via the on-disk fallback check.
    await mkdir(join(root, 'deep', '.dshwolf'), { recursive: true })
    await call(tools, 'write', { file_path: 'deep/x.ts', content: 'changed' }, agent)
    session = await brain.readSession('scope-hooks-agent')
    assert.equal(session.files_written.some((w) => w.file === 'deep/x.ts'), false)
    assert.equal(session.edit_counts['deep/x.ts'], undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('watcher refreshes the parent map when a nested marker appears and disappears', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-scope-watch-'))
  let dispose: (() => Promise<void>) | undefined
  try {
    await mkdir(join(root, 'sub'), { recursive: true })
    await writeFile(join(root, 'a.ts'), 'export const a = 1\n')
    await writeFile(join(root, 'sub', 'x.ts'), 'export const x = 1\n')
    const mounted = await mount(root, { watch: true, debounceMs: 50 })
    const { tools } = mounted
    dispose = mounted.dispose
    const agent = agentOf('scope-watch-agent', root)
    const brain = new WolfBrain(root, '.dshwolf')
    const initial = await call(tools, 'wolf_map', {}, agent)
    assert.equal(initial.value?.totalFiles, 2)
    // Let chokidar finish its initial scan before adding the marker.
    await new Promise((resolve) => setTimeout(resolve, 300))

    await mkdir(join(root, 'sub', '.dshwolf'), { recursive: true })
    await waitFor(async () => (await brain.readScanState()).scopes?.length === 1)
    const bounded = await call(tools, 'wolf_map', {}, agent)
    assert.equal(bounded.value?.totalFiles, 1)
    assert.match(String(bounded.value?.map ?? ''), /Nested scopes excluded: sub \(\.dshwolf\)/)

    await rm(join(root, 'sub', '.dshwolf'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    await waitFor(async () => ((await brain.readScanState()).scopes ?? []).length === 0)
    const reopened = await call(tools, 'wolf_map', {}, agent)
    assert.equal(reopened.value?.totalFiles, 2)
  } finally {
    // Close the chokidar watcher so the test process can exit.
    await dispose?.().catch(() => {})
    // A debounced refresh may still be writing scan state right after
    // dispose(); retry ENOTEMPTY instead of flaking the suite.
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
