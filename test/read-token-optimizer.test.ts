import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime, defineTool } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as openwolf from '../src/index.ts'
import { WolfBrain } from '../src/brain.ts'

function hashOf(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

/** Stand-in for dsh-token-optimizer: compress large read results and mark them. */
function fakeTokenOptimizer(provideService: boolean) {
  return {
    name: provideService ? 'dummy-read-token-optimizer' : 'dummy-read-compressor',
    inject: ['tools'],
    apply(ctx: any) {
      if (provideService) {
        ctx.provide('tokenOptimizerArchive', {
          spillIdFor: (content: string) => hashOf(content),
          has: async () => false,
          retrieve: async () => undefined,
        })
      }
      ctx.on('tools/post-execute', async (exec: any, result: any, next: any) => {
        const decision = await next()
        if (exec.name !== 'read' || result.isError === true || decision.kind !== 'accept') return decision
        if (Object.hasOwn(decision, 'value') || Object.hasOwn(decision, 'content')) return decision
        if (exec.parent !== undefined) return decision
        const text = (result.content ?? [])
          .map((block: any) => (block.type === 'text' ? block.text : ''))
          .join('')
        if (text.length < 1200) return decision
        const spillId = hashOf(text)
        const total = Array.from(text).length
        const notice = `[SPILL_ID: ${spillId}; mode=large; original=${total}; saved=${total - 1000}] Content was trimmed, not lost. Retrieve the complete original with retrieve_spill(spillId="${spillId}").`
        const preview = `${text.slice(0, 500)}\n\n[... ${Math.max(0, total - 1000)} chars omitted ...]\n\n${text.slice(-500)}\n\n${notice}`
        return {
          kind: 'accept',
          content: [{ type: 'text', text: preview }],
          ...(decision.additionalContexts !== undefined
            ? { additionalContexts: decision.additionalContexts }
            : {}),
        }
      })
    },
  }
}

async function mount(
  root: string,
  order: 'openwolf-first' | 'optimizer-first',
  config: Record<string, unknown>,
  provideService: boolean,
) {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  const optimizer = fakeTokenOptimizer(provideService)
  const wolfConfig = {
    watch: false,
    skillsEnabled: false,
    digestEnabled: false,
    reinjectionInterval: 0,
    interceptReads: true,
    interceptWrites: true,
    ...config,
  }
  if (order === 'openwolf-first') {
    app.plugin(openwolf, wolfConfig)
    app.plugin(optimizer)
  } else {
    app.plugin(optimizer)
    app.plugin(openwolf, wolfConfig)
  }
  app.plugin({
    name: 'dummy-read-tool',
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
        async execute(args: { file_path: string; offset?: number; limit?: number }) {
          const content = await readFile(join(root, args.file_path), 'utf8')
          if (args.offset !== undefined || args.limit !== undefined) {
            const start = Math.max(0, args.offset ?? 0)
            const limit = args.limit ?? content.length
            return content.slice(start, start + limit)
          }
          return content
        },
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
    callId: CallId(`read-token-optimizer-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}

async function waitForState(
  root: string,
  sessionId: string,
  predicate: (state: any) => boolean,
): Promise<any> {
  const brain = new WolfBrain(root, '.dshwolf')
  const deadline = Date.now() + 3000
  let state: any
  while (Date.now() < deadline) {
    state = await brain.readSession(sessionId)
    if (predicate(state)) return state
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`state condition not met: ${JSON.stringify(state)}`)
}

async function makeLargeFile(): Promise<{ root: string; content: string; filePath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-read-to-'))
  await mkdir(join(root, 'src'), { recursive: true })
  const content = Array.from({ length: 240 }, (_, i) =>
    `export const line${i} = "${'x'.repeat(40)}"`).join('\n')
  const filePath = 'src/big.ts'
  await writeFile(join(root, filePath), content)
  return { root, content, filePath }
}

test('deny mode redirects a duplicate full read to retrieve_spill when TO compressed the first read', async () => {
  const { root, content, filePath } = await makeLargeFile()
  try {
    const { tools } = await mount(root, 'openwolf-first', { duplicateReadMode: 'deny' }, true)
    const agent = agentOf('read-to-deny', root)
    const expectedSpillId = hashOf(content)

    const first = await call(tools, 'read', { file_path: filePath }, agent)
    assert.notEqual(first.isError, true)
    assert.match(JSON.stringify(first), /\[SPILL_ID: sha256:/)

    await waitForState(root, 'read-to-deny', (state) =>
      state.files_read[filePath]?.full === false
      && state.files_read[filePath]?.spillId === expectedSpillId)

    const second = await call(tools, 'read', { file_path: filePath }, agent)
    assert.equal(second.isError, true)
    const text = JSON.stringify(second)
    assert.match(text, /retrieve_spill/)
    assert.match(text, new RegExp(expectedSpillId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.doesNotMatch(text, /already read in full this session/)

    const ranged = await call(tools, 'read', { file_path: filePath, offset: 1, limit: 10 }, agent)
    assert.notEqual(ranged.isError, true)

    const state = await new WolfBrain(root, '.dshwolf').readSession('read-to-deny')
    assert.equal(state.files_read[filePath]?.spillId, expectedSpillId)
    assert.equal(state.repeated_reads_blocked, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the redirect works when the optimizer registered before openwolf', async () => {
  const { root, content, filePath } = await makeLargeFile()
  try {
    const { tools } = await mount(root, 'optimizer-first', { duplicateReadMode: 'deny' }, true)
    const agent = agentOf('read-to-deny-rev', root)
    const expectedSpillId = hashOf(content)

    await call(tools, 'read', { file_path: filePath }, agent)
    await waitForState(root, 'read-to-deny-rev', (state) =>
      state.files_read[filePath]?.full === false
      && state.files_read[filePath]?.spillId === expectedSpillId)

    const second = await call(tools, 'read', { file_path: filePath }, agent)
    assert.equal(second.isError, true)
    assert.match(JSON.stringify(second), /retrieve_spill/)
    assert.match(JSON.stringify(second), new RegExp(expectedSpillId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('warn mode points a duplicate full read at retrieve_spill instead of claiming full knowledge', async () => {
  const { root, content, filePath } = await makeLargeFile()
  try {
    const { tools } = await mount(root, 'openwolf-first', { duplicateReadMode: 'warn' }, true)
    const agent = agentOf('read-to-warn', root)
    const expectedSpillId = hashOf(content)

    await call(tools, 'read', { file_path: filePath }, agent)
    await waitForState(root, 'read-to-warn', (state) =>
      state.files_read[filePath]?.full === false
      && state.files_read[filePath]?.spillId === expectedSpillId)

    const second = await call(tools, 'read', { file_path: filePath }, agent)
    assert.notEqual(second.isError, true)
    const text = JSON.stringify(second)
    assert.match(text, /retrieve_spill/)
    assert.match(text, new RegExp(expectedSpillId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.doesNotMatch(text, /Consider using your existing knowledge/)

    const state = await waitForState(root, 'read-to-warn', (s) =>
      s.files_read[filePath]?.spillId === expectedSpillId
      && s.repeated_reads_warned === 1)
    assert.equal(state.files_read[filePath]?.spillId, expectedSpillId)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('without tokenOptimizerArchive the old duplicate-read behavior remains', async () => {
  const { root, filePath } = await makeLargeFile()
  try {
    const { tools } = await mount(root, 'openwolf-first', { duplicateReadMode: 'deny' }, false)
    const agent = agentOf('read-no-to-deny', root)
    await call(tools, 'read', { file_path: filePath }, agent)
    const second = await call(tools, 'read', { file_path: filePath }, agent)
    assert.equal(second.isError, true)
    assert.match(JSON.stringify(second), /already read in full this session/)
    assert.doesNotMatch(JSON.stringify(second), /retrieve_spill/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a changed file is allowed through even after a TO-compressed read', async () => {
  const { root, filePath } = await makeLargeFile()
  try {
    const { tools } = await mount(root, 'openwolf-first', { duplicateReadMode: 'deny' }, true)
    const agent = agentOf('read-to-changed', root)
    await call(tools, 'read', { file_path: filePath }, agent)
    await waitForState(root, 'read-to-changed', (state) =>
      state.files_read[filePath]?.full === false && typeof state.files_read[filePath]?.spillId === 'string')

    const nextContent = `${Array.from({ length: 240 }, (_, i) => `export const changed${i} = "${'y'.repeat(40)}"`).join('\n')}`
    await writeFile(join(root, filePath), nextContent)
    const future = new Date(Date.now() + 5000)
    await utimes(join(root, filePath), future, future)

    const second = await call(tools, 'read', { file_path: filePath }, agent)
    assert.notEqual(second.isError, true)
    await waitForState(root, 'read-to-changed', (state) =>
      state.files_read[filePath]?.spillId === hashOf(nextContent))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a compressed ranged read does not record a whole-file spillId', async () => {
  const { root, filePath } = await makeLargeFile()
  try {
    const { tools } = await mount(root, 'openwolf-first', { duplicateReadMode: 'deny' }, true)
    const agent = agentOf('read-to-ranged', root)
    const ranged = await call(tools, 'read', { file_path: filePath, offset: 0, limit: 2000 }, agent)
    assert.notEqual(ranged.isError, true)
    assert.match(JSON.stringify(ranged), /\[SPILL_ID: sha256:/)
    await waitForState(root, 'read-to-ranged', (state) =>
      state.files_read[filePath]?.full === false && state.files_read[filePath]?.ranged === 1)
    const state = await new WolfBrain(root, '.dshwolf').readSession('read-to-ranged')
    assert.equal(state.files_read[filePath]?.spillId, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
