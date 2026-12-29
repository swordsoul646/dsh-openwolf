import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime, defineTool } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as openwolf from '../src/index.ts'
import { WolfBrain, estimateTokens, type TurnLedgerEntry } from '../src/brain.ts'

async function waitFor(check: () => Promise<boolean>, message: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(message)
}

async function ledgerRows(root: string): Promise<TurnLedgerEntry[]> {
  const dir = join(root, '.dshwolf', 'ledger')
  let files: string[]
  try {
    files = (await readdir(dir)).filter((name) => name.endsWith('.jsonl'))
  } catch {
    return []
  }
  const rows: TurnLedgerEntry[] = []
  for (const file of files) {
    const text = await readFile(join(dir, file), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue
      rows.push(JSON.parse(line) as TurnLedgerEntry)
    }
  }
  return rows
}

async function mount(root: string) {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  app.plugin(openwolf, {
    watch: false,
    skillsEnabled: false,
    digestEnabled: false,
    reinjectionInterval: 0,
    interceptReads: true,
    interceptWrites: true,
    duplicateReadMode: 'deny',
  })
  app.plugin({
    name: 'dummy-ledger-read-tool',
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
            return content.slice(start, start + (args.limit ?? content.length))
          }
          return content
        },
      }))
    },
  })
  let tools: any
  for (let i = 0; i < 200; i += 1) {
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
    callId: CallId(`turn-ledger-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}

test('recordSaving accounts avoided tokens per session and source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-saving-'))
  try {
    const b = new WolfBrain(root, '.dshwolf')
    await b.ensure()
    await b.recordSaving('save-session', 'duplicate_read_denied', 800)
    await b.recordSaving('save-session', 'bash_output_governor', 200)
    await b.recordSaving('save-session', 'duplicate_read_denied', 100)
    const ledger = await b.readLedger()
    const session = ledger.sessions.find((s) => s.session_id === 'save-session')!
    assert.equal(session.saved_tokens, 1100)
    assert.equal(session.saved_by_source?.duplicate_read_denied, 900)
    assert.equal(session.saved_by_source?.bash_output_governor, 200)
    assert.equal(ledger.lifetime.saved_tokens, 1100)
    assert.equal(ledger.lifetime.saved_by_source?.duplicate_read_denied, 900)
    assert.equal(ledger.lifetime.total_sessions, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('flushTurnLedger writes only incremental rows per turn boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-turn-ledger-'))
  try {
    const b = new WolfBrain(root, '.dshwolf')
    await b.ensure()
    await b.recordSessionUsage('turn-session', 'model', 5000)
    await b.recordInjection('turn-session', 'session_digest', 100)
    await b.recordSaving('turn-session', 'duplicate_read_denied', 700)
    await b.updateSession('turn-session', (state) => { state.repeated_reads_blocked += 1 })

    const first = await b.flushTurnLedger('turn-session', 5000)
    assert.ok(first)
    assert.equal(first.sequence, 1)
    assert.equal(first.injected.tokens, 100)
    assert.equal(first.injected.by_source.session_digest, 100)
    assert.equal(first.saved.tokens, 700)
    assert.equal(first.saved.by_source.duplicate_read_denied, 700)
    assert.equal(first.counts.repeated_reads_blocked, 1)
    assert.equal(first.measured_tokens, 5000)

    assert.equal(await b.flushTurnLedger('turn-session', 5000), undefined, 'no new activity writes no row')

    await b.recordInjection('turn-session', 'anatomy_hint', 30)
    await b.updateSession('turn-session', (state) => { state.repeated_reads_warned += 2 })
    const second = await b.flushTurnLedger('turn-session', 6000)
    assert.ok(second)
    assert.equal(second.sequence, 2)
    assert.equal(second.injected.tokens, 30)
    assert.equal(second.injected.by_source.session_digest, undefined)
    assert.equal(second.injected.by_source.anatomy_hint, 30)
    assert.equal(second.saved.tokens, 0)
    assert.equal(second.counts.repeated_reads_warned, 2)
    assert.equal(second.cumulative.injected_tokens, 130)
    assert.equal(second.cumulative.saved_tokens, 700)
    assert.equal(second.cumulative.repeated_reads_blocked, 1)
    assert.equal(second.cumulative.repeated_reads_warned, 2)

    const rows = await ledgerRows(root)
    assert.equal(rows.length, 2)
    assert.equal(rows[0]!.saved.tokens, 700)
    assert.equal(rows[1]!.injected.tokens, 30)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a denied duplicate read is saved in the ledger and flushed at turn boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-denied-saving-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    const body = Array.from({ length: 300 }, (_, i) => `export const v${i} = '${'x'.repeat(20)}'`).join('\n')
    await writeFile(join(root, 'src/big.ts'), body)
    const { app, tools } = await mount(root)
    const agent = agentOf('ledger-deny-agent', root)
    const brain = new WolfBrain(root, '.dshwolf')

    const first = await call(tools, 'read', { file_path: 'src/big.ts' }, agent)
    assert.notEqual(first.isError, true)
    await waitFor(async () => {
      const state = await brain.readSession('ledger-deny-agent')
      return state.files_read['src/big.ts']?.full === true
    }, 'first read tracked')
    const state = await brain.readSession('ledger-deny-agent')
    const fileTokens = state.files_read['src/big.ts']?.tokens ?? 0
    assert.ok(fileTokens > 0)

    const second = await call(tools, 'read', { file_path: 'src/big.ts' }, agent)
    assert.equal(second.isError, true)
    const reason = `⚡ src/big.ts was already read in full this session and is unchanged (~${Math.max(1, fileTokens)} tokens). Use the content you already have, or read a specific line range with offset/limit.`
    const expectedSaving = Math.max(0, fileTokens - estimateTokens(reason, 'prose'))
    const afterDeny = await brain.readLedger()
    assert.equal(
      afterDeny.sessions.find((s) => s.session_id === 'ledger-deny-agent')?.saved_by_source?.duplicate_read_denied,
      expectedSaving,
    )

    app.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await waitFor(async () => (await ledgerRows(root)).length >= 1, 'turn/end flushed a ledger row')
    const firstRow = (await ledgerRows(root))[0]!
    assert.equal(firstRow.injected.tokens > 0, true)
    assert.equal(firstRow.saved.tokens, expectedSaving)
    assert.equal(firstRow.counts.repeated_reads_blocked, 1)

    const third = await call(tools, 'read', { file_path: 'src/big.ts' }, agent)
    assert.equal(third.isError, true)
    app.emit('session/event', agent.session, {
      type: 'assistant/message',
      data: { usage: { inputTokens: 100, outputTokens: 20 } },
    })
    await waitFor(async () => (await ledgerRows(root)).length >= 2, 'assistant/message flushed a ledger row')
    const secondRow = (await ledgerRows(root))[1]!
    assert.equal(secondRow.saved.tokens, expectedSaving, 'second deny is a new saving')
    assert.equal(secondRow.counts.repeated_reads_blocked, 1)
    assert.equal(secondRow.measured_tokens, 120)
    assert.equal(secondRow.cumulative.saved_tokens, expectedSaving * 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('wolf_report surfaces saved tokens and their sources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-report-saving-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await brain.recordInjection('report-session', 'session_digest', 120)
    await brain.recordSaving('report-session', 'duplicate_read_denied', 800)
    await brain.recordSaving('report-session', 'bash_output_governor', 50)
    const { tools } = await mount(root)
    const result = await call(tools, 'wolf_report', {}, agentOf('report-session', root))
    assert.notEqual(result.isError, true)
    assert.equal(result.value?.totalSavedTokens, 850)
    assert.equal(result.value?.totalInjectedTokens, 120)
    assert.match(String(result.value?.report ?? ''), /saved by openwolf \(estimated\): ~850 tokens net/)
    assert.match(String(result.value?.report ?? ''), /duplicate_read_denied ~800/)
    assert.match(String(result.value?.report ?? ''), /bash_output_governor ~50/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
