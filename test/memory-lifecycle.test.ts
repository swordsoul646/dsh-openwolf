import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as openwolf from '../src/index.ts'
import { WolfBrain } from '../src/brain.ts'

async function mount(root: string, config: Record<string, unknown>) {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  app.plugin(openwolf, { watch: false, skillsEnabled: false, ...config })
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

function agentOf(id: string, root: string, injected?: unknown[]) {
  return {
    id,
    session: { id, header: { cwd: root, version: 4 } },
    options: {},
    inject(message: unknown) { injected?.push(message) },
  }
}

function call(tools: any, name: string, args: Record<string, unknown>, agent: unknown) {
  return tools.execute({
    callId: CallId(`memory-lifecycle-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}

function messageText(message: any): string {
  return (message?.content ?? []).map((block: any) => (block.type === 'text' ? block.text : '')).join('')
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for condition')
}

/** turn/end handlers are async; retry ENOTEMPTY while the ledger flush and lock release finish. */
async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}

const OLD_ROWS = Array.from({ length: 6 }, (_, i) => `| 2020-01-01 00:${String(i).padStart(2, '0')} | edit | \`f${i}.ts\` | ok | 1 |`)

async function seedOldMemory(root: string): Promise<WolfBrain> {
  const brain = new WolfBrain(root, '.dshwolf')
  await brain.ensure()
  await writeFile(
    join(root, '.dshwolf/memory.md'),
    `# Memory\n\n| Time | Action | File(s) | Outcome | ~Tokens |\n|------|--------|---------|---------|--------|\n${OLD_ROWS.join('\n')}\n`,
    'utf8',
  )
  return brain
}

async function seedOldBugs(root: string): Promise<void> {
  const brain = new WolfBrain(root, '.dshwolf')
  await brain.ensure()
  const bugs = Array.from({ length: 5 }, (_, i) => ({
    id: `old-${i}`,
    error_message: `old error ${i}`,
    fix: 'fix',
    at: '2020-01-01T00:00:00.000Z',
  }))
  await writeFile(join(root, '.dshwolf/buglog.json'), JSON.stringify({ version: 1, bugs }), 'utf8')
}

test('buglog auto-archive detects at session start and archives at the first turn end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-buglog-lifecycle-'))
  try {
    await seedOldBugs(root)
    const { app } = await mount(root, {
      digestEnabled: false,
      buglogAutoArchive: true,
      buglogArchiveDays: 1,
      buglogArchiveKeep: 2,
    })
    const agent = agentOf('bug-archive-agent', root)
    await app.serial('agent/created', { agent, source: 'startup' })

    const before = JSON.parse(await readFile(join(root, '.dshwolf/buglog.json'), 'utf8'))
    assert.equal(before.bugs.length, 5)

    app.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await waitFor(async () => {
      const live = JSON.parse(await readFile(join(root, '.dshwolf/buglog.json'), 'utf8'))
      return live.archives !== undefined && live.archives.length === 1
    })
    const live = JSON.parse(await readFile(join(root, '.dshwolf/buglog.json'), 'utf8'))
    assert.equal(live.bugs.length, 2)
    assert.equal(live.archives[0].count, 3)
    assert.equal((await readdir(join(root, '.dshwolf/archive'))).length, 1)
  } finally {
    await cleanup(root)
  }
})

test('memory auto-archive detects at session start and archives at the first turn end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-lifecycle-'))
  try {
    await seedOldMemory(root)
    const { app } = await mount(root, {
      digestEnabled: false,
      memoryAutoArchive: true,
      memoryArchiveDays: 1,
      memoryArchiveKeep: 2,
    })
    const agent = agentOf('archive-agent', root)
    await app.serial('agent/created', { agent, source: 'startup' })

    // Detection at session start must not archive (or produce output) yet.
    const before = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
    assert.equal(before.split('\n').filter((line) => line.startsWith('| 2020-01-01')).length, 6)

    app.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await waitFor(async () => {
      const live = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
      return /archived 4 older memory row/.test(live)
    })
    const live = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
    assert.equal(live.split('\n').filter((line) => line.startsWith('| 2020-01-01')).length, 2)
    assert.equal((await readdir(join(root, '.dshwolf/archive'))).length, 1)
  } finally {
    await cleanup(root)
  }
})

test('agent disposal before a turn end does not archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-noturn-'))
  try {
    await seedOldMemory(root)
    const { app } = await mount(root, {
      digestEnabled: false,
      memoryAutoArchive: true,
      memoryArchiveDays: 1,
      memoryArchiveKeep: 2,
    })
    const agent = agentOf('noturn-agent', root)
    await app.serial('agent/created', { agent, source: 'startup' })
    app.emit('agent/disposed', { agent })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const live = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
    assert.equal(live.split('\n').filter((line) => line.startsWith('| 2020-01-01')).length, 6)
    await assert.rejects(readdir(join(root, '.dshwolf/archive')))
  } finally {
    await cleanup(root)
  }
})

test('memoryAutoArchive=false leaves memory untouched at the first turn end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-noarchive-'))
  try {
    await seedOldMemory(root)
    const { app } = await mount(root, {
      digestEnabled: false,
      memoryAutoArchive: false,
      memoryArchiveDays: 1,
      memoryArchiveKeep: 2,
    })
    const agent = agentOf('noarchive-agent', root)
    await app.serial('agent/created', { agent, source: 'startup' })
    app.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const live = await readFile(join(root, '.dshwolf/memory.md'), 'utf8')
    assert.equal(live.split('\n').filter((line) => line.startsWith('| 2020-01-01')).length, 6)
    await assert.rejects(readdir(join(root, '.dshwolf/archive')))
  } finally {
    await cleanup(root)
  }
})

test('manual memoryWriteMode blocks wolf_learn through tools/pre-execute', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-manual-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const { tools } = await mount(root, { digestEnabled: false, memoryWriteMode: 'manual' })
    const agent = agentOf('manual-agent', root)
    const result = await call(tools, 'wolf_learn', { section: 'Preferences', entry: 'use tabs' }, agent)
    assert.equal(result.isError, true)
    const cerebrum = await readFile(join(root, '.dshwolf/cerebrum.md'), 'utf8')
    assert.doesNotMatch(cerebrum, /use tabs/)

    // Searching the buglog is a read and stays allowed in manual mode.
    const search = await call(tools, 'wolf_bug', { search: 'boom' }, agent)
    assert.notEqual(search.isError, true)
  } finally {
    await cleanup(root)
  }
})

test('approve memoryWriteMode fails closed when no approval answerer exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-approve-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const { tools } = await mount(root, { digestEnabled: false, memoryWriteMode: 'approve' })
    const agent = agentOf('approve-agent', root)
    const result = await call(tools, 'wolf_learn', { section: 'Preferences', entry: 'use tabs' }, agent)
    assert.equal(result.isError, true)
    const cerebrum = await readFile(join(root, '.dshwolf/cerebrum.md'), 'utf8')
    assert.doesNotMatch(cerebrum, /use tabs/)
  } finally {
    await cleanup(root)
  }
})

test('manual mode tells the model that memory writes are manual in the digest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-memory-manual-digest-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const { app } = await mount(root, { digestEnabled: true, memoryWriteMode: 'manual' })
    const injected: unknown[] = []
    const agent = agentOf('manual-digest-agent', root, injected)
    await app.serial('agent/created', { agent, source: 'startup' })
    const text = injected.map(messageText).join('\n')
    assert.match(text, /Memory writes are manual/)
    assert.match(text, /wolf-cli memory add/)
  } finally {
    await cleanup(root)
  }
})
