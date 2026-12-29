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

/**
 * Stand-in for dsh-token-optimizer's result policy: a successful large
 * pure-text result is replaced by a small marker unless the decision already
 * carries explicit content (its documented downstream-skip guard).
 */
function transformPlugin(provideService: boolean) {
  return {
    name: provideService ? 'dummy-token-optimizer' : 'dummy-compressor',
    inject: ['tools'],
    apply(ctx: any) {
      if (provideService) {
        ctx.provide('tokenOptimizerArchive', {
          spillIdFor: () => `sha256:${'0'.repeat(64)}`,
          has: async () => false,
          retrieve: async () => undefined,
        })
      }
      ctx.on('tools/post-execute', async (exec: any, result: any, next: any) => {
        const decision = await next()
        if (result.isError === true || decision.kind !== 'accept') return decision
        if (Object.hasOwn(decision, 'value') || Object.hasOwn(decision, 'content')) return decision
        if (exec.parent !== undefined || exec.name === 'retrieve_spill') return decision
        const text = (result.content ?? [])
          .map((block: any) => (block.type === 'text' ? block.text : ''))
          .join('')
        if (text.length < 1200) return decision
        return { kind: 'accept', content: [{ type: 'text', text: '[SPILL_ID: fake] trimmed' }] }
      })
    },
  }
}

const optimizer = transformPlugin(true)
const plainCompressor = transformPlugin(false)

async function mount(
  root: string,
  order: 'openwolf-first' | 'optimizer-first',
  config: Record<string, unknown> = {},
  other: any = optimizer,
) {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  const wolfConfig = {
    watch: false,
    skillsEnabled: false,
    digestEnabled: false,
    ...config,
  }
  if (order === 'openwolf-first') {
    app.plugin(openwolf, wolfConfig)
    app.plugin(other)
  } else {
    app.plugin(other)
    app.plugin(openwolf, wolfConfig)
  }
  let tools: any
  for (let i = 0; i < 200; i++) {
    tools = app.get('tools')
    if (tools !== undefined) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(tools, 'tools service mounted')
  await new Promise((resolve) => setTimeout(resolve, 50))
  return { app, tools }
}

function agentOf(id: string, root: string) {
  return { id, session: { id, header: { cwd: root } } }
}

function call(tools: any, name: string, args: Record<string, unknown>, agent: unknown) {
  return tools.execute({
    callId: CallId(`tool-result-passthrough-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}

function resultText(result: any): string {
  return (result.content ?? [])
    .map((block: any) => (block.type === 'text' ? block.text : ''))
    .join('')
}

function contextText(result: any): string {
  return (result.additionalContexts ?? [])
    .map((m: any) => (m.content ?? []).map((b: any) => (b.type === 'text' ? b.text : '')).join(''))
    .join('\n')
}

async function makeWorkspace(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  await mkdir(join(root, 'src'), { recursive: true })
  for (let i = 0; i < 30; i++) {
    await writeFile(join(root, `src/file-${String(i).padStart(2, '0')}.ts`), `export const value${i} = ${i}\n`)
  }
  return root
}

test('wolf_map stays verbatim when token-optimizer registers after openwolf', async () => {
  const root = await makeWorkspace('openwolf-map-verbatim-')
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await brain.appendCerebrum('Do-Not-Repeat', 'keep the map complete')
    const { tools } = await mount(root, 'openwolf-first', { reinjectionInterval: 1 })
    const result = await call(tools, 'wolf_map', { maxBytes: 16384 }, agentOf('map-after', root))
    const text = resultText(result)
    assert.ok(text.length > 1200, 'the map is large enough to trigger the optimizer')
    assert.match(text, /# Code Map/)
    assert.match(text, /src\/file-29\.ts/)
    assert.doesNotMatch(text, /\[SPILL_ID: fake\]/)
    assert.match(contextText(result), /Do-Not-Repeat/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('wolf_map stays verbatim when token-optimizer registers before openwolf', async () => {
  const root = await makeWorkspace('openwolf-map-verbatim-rev-')
  try {
    const { tools } = await mount(root, 'optimizer-first')
    const result = await call(tools, 'wolf_map', { maxBytes: 16384 }, agentOf('map-before', root))
    const text = resultText(result)
    assert.match(text, /# Code Map/)
    assert.match(text, /src\/file-29\.ts/)
    assert.doesNotMatch(text, /\[SPILL_ID: fake\]/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('other large tool results still go through the optimizer policy', async () => {
  const root = await makeWorkspace('openwolf-map-verbatim-other-')
  try {
    const { tools } = await mount(root, 'openwolf-first')
    tools.register(defineTool({
      name: 'big_text',
      description: 'dummy large result',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a: unknown, v: unknown) => [{ type: 'text', text: String(v) }] },
      async execute() { return 'x'.repeat(3000) },
    }))
    const result = await call(tools, 'big_text', {}, agentOf('other', root))
    assert.match(resultText(result), /\[SPILL_ID: fake\]/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('without tokenOptimizerArchive, wolf_map is not claimed', async () => {
  const root = await makeWorkspace('openwolf-map-no-to-')
  try {
    const { tools } = await mount(root, 'openwolf-first', {}, plainCompressor)
    const result = await call(tools, 'wolf_map', { maxBytes: 16384 }, agentOf('map-no-to', root))
    assert.match(resultText(result), /\[SPILL_ID: fake\]/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
