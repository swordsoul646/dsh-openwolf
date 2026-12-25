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

async function mount(root: string, duplicateReadMode: 'warn' | 'deny' | 'off') {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  app.plugin(openwolf, {
    watch: false,
    skillsEnabled: false,
    digestEnabled: false,
    interceptReads: true,
    interceptWrites: true,
    duplicateReadMode,
  })
  app.plugin({
    name: 'dummy-read-write-tools',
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
  return { app, tools }
}

function agentOf(id: string, root: string) {
  return { id, session: { id, header: { cwd: root } } }
}

function call(tools: any, name: string, args: Record<string, unknown>, agent: unknown) {
  return tools.execute({
    callId: CallId(`read-tracking-${name}-${Math.random().toString(36).slice(2)}`),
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

test('read tracking warns only for unchanged duplicate full reads, ignores ranged reads, and clears on write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-read-track-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src/a.ts'), 'export const a = 1\n')
    const { tools } = await mount(root, 'warn')

    const warnAgent = agentOf('agent-warn', root)
    await call(tools, 'read', { file_path: 'src/a.ts' }, warnAgent)
    const second = await call(tools, 'read', { file_path: 'src/a.ts' }, warnAgent)
    assert.match(contextText(second), /already read this session/)

    const rangedAgent = agentOf('agent-ranged', root)
    await call(tools, 'read', { file_path: 'src/a.ts', offset: 1, limit: 1 }, rangedAgent)
    const fullAfterRange = await call(tools, 'read', { file_path: 'src/a.ts' }, rangedAgent)
    assert.doesNotMatch(contextText(fullAfterRange), /already read this session/)

    const writeAgent = agentOf('agent-write', root)
    await call(tools, 'read', { file_path: 'src/a.ts' }, writeAgent)
    await call(tools, 'write', { file_path: 'src/a.ts', content: 'changed' }, writeAgent)
    const brain = new WolfBrain(root, '.dshwolf')
    assert.equal((await brain.readSession('agent-write')).files_read['src/a.ts'], undefined)
    const afterWrite = await call(tools, 'read', { file_path: 'src/a.ts' }, writeAgent)
    assert.doesNotMatch(contextText(afterWrite), /already read this session/)

    const state = await brain.readSession('agent-warn')
    assert.equal(state.repeated_reads_warned, 1)
    assert.equal(state.files_read['src/a.ts']?.full, true)
    const rangedState = await brain.readSession('agent-ranged')
    assert.equal(rangedState.files_read['src/a.ts']?.ranged, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deny mode blocks a duplicate full read before execution and still allows ranged reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-deny-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src/a.ts'), 'export const a = 1\n')
    const { tools } = await mount(root, 'deny')
    const agent = agentOf('agent-deny', root)
    const first = await call(tools, 'read', { file_path: 'src/a.ts' }, agent)
    assert.notEqual(first.isError, true)
    const second = await call(tools, 'read', { file_path: 'src/a.ts' }, agent)
    assert.equal(second.isError, true)
    assert.match(JSON.stringify(second), /already read in full this session/)
    const ranged = await call(tools, 'read', { file_path: 'src/a.ts', offset: 1, limit: 1 }, agent)
    assert.notEqual(ranged.isError, true)
    const brain = new WolfBrain(root, '.dshwolf')
    const state = await brain.readSession('agent-deny')
    assert.equal(state.repeated_reads_blocked, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a cold read hydrates the map from the durable index so the anatomy hint still fires', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cold-hint-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src/a.ts'), 'export const a = 1\n'.repeat(80))
    // Build the durable index in one plugin instance, then use a fresh instance
    // whose in-memory map cache is cold (no wolf_map / wolf_refresh call there).
    const warm = await mount(root, 'warn')
    await call(warm.tools, 'wolf_refresh', {}, agentOf('agent-warm', root))
    const cold = await mount(root, 'warn')
    const agent = agentOf('agent-cold', root)
    const first = await call(cold.tools, 'read', { file_path: 'src/a.ts', offset: 1, limit: 2 }, agent)
    assert.match(contextText(first), /anatomy: src\/a\.ts/)
    const brain = new WolfBrain(root, '.dshwolf')
    const state = await brain.readSession('agent-cold')
    assert.equal(state.anatomy_hits, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
