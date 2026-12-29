import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime, defineTool } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as openwolf from '../src/index.ts'
import { WolfBrain } from '../src/brain.ts'

async function mount(root: string, config: Record<string, unknown>) {
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  app.plugin(openwolf, {
    watch: false,
    skillsEnabled: false,
    ...config,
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
    callId: CallId(`context-quality-${name}-${Math.random().toString(36).slice(2)}`),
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

test('top rules are re-injected after the configured number of tool calls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-reinject-'))
  try {
    await writeFile(join(root, 'note.txt'), 'hello\n')
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await brain.appendCerebrum('Do-Not-Repeat', 'rule alpha')
    await brain.appendCerebrum('Do-Not-Repeat', 'rule beta')
    const { tools } = await mount(root, { digestEnabled: false, reinjectionInterval: 2 })
    tools.register(defineTool({
      name: 'dummy-read',
      description: 'dummy',
      parameters: { file_path: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a: unknown, v: unknown) => [{ type: 'text', text: String(v) }] },
      async execute() { return 'ok' },
    }))
    const agent = agentOf('reinject-agent', root)
    await call(tools, 'dummy-read', { file_path: 'note.txt' }, agent)
    const second = await call(tools, 'dummy-read', { file_path: 'note.txt' }, agent)
    assert.match(contextText(second), /reinforced after 2 tool calls/)
    assert.match(contextText(second), /rule alpha/)
    assert.match(contextText(second), /rule beta/)
    const ledger = await brain.readLedger()
    assert.ok((ledger.lifetime.injected_by_source?.instruction_reinjection ?? 0) > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('state file budget warning fires once per session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-budget-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const cfg = await brain.readConfig()
    cfg.openwolf.context.state_budgets = { 'STATUS.md': 5, 'cerebrum.md': 5 }
    await brain.writeConfig(cfg)
    const { tools } = await mount(root, { digestEnabled: false })
    const agent = agentOf('budget-agent', root)
    const first = await call(tools, 'wolf_status', { body: 'x'.repeat(200) }, agent)
    assert.match(String(first.value?.warning ?? ''), /budget 5/)
    const second = await call(tools, 'wolf_status', { body: 'x'.repeat(200) }, agent)
    assert.equal(second.value?.warning, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('whole-file reads of brain state are redirected once per session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-selfread-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const { tools } = await mount(root, { digestEnabled: false })
    tools.register(defineTool({
      name: 'read',
      description: 'dummy read',
      parameters: { file_path: { type: 'string', required: true }, offset: { type: 'number' }, limit: { type: 'number' } },
      output: { schema: { type: 'string' }, render: (_a: unknown, v: unknown) => [{ type: 'text', text: String(v) }] },
      async execute() { return 'brain file' },
    }))
    const agent = agentOf('selfread-agent', root)
    const first = await call(tools, 'read', { file_path: '.dshwolf/cerebrum.md' }, agent)
    assert.match(contextText(first), /brain's state file/)
    const second = await call(tools, 'read', { file_path: '.dshwolf/cerebrum.md' }, agent)
    assert.doesNotMatch(contextText(second), /brain's state file/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('session digest injection is recorded in the token ledger', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-accounting-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\naccounted work\n')
    await brain.appendCerebrum('Do-Not-Repeat', 'accounted rule')
    const { app } = await mount(root, { digestEnabled: true })
    const injected: unknown[] = []
    const agent = {
      id: 'accounted-agent',
      session: { id: 'accounted-agent', header: { cwd: root, version: 4 } },
      options: { model: 'deepseek-flash' },
      inject(message: unknown) { injected.push(message) },
    }
    await app.serial('agent/created', { agent, source: 'startup' })
    assert.ok(injected.length > 0)
    const ledger = await brain.readLedger()
    assert.ok((ledger.lifetime.injected_by_source?.session_digest ?? 0) > 0)
    assert.ok((ledger.sessions.find((s) => s.session_id === 'accounted-agent')?.injected_tokens ?? 0) > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('resumed blank Session gets the digest; a resumed Session with history does not', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-resume-digest-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    await brain.writeStatus('# STATUS\n\n## 🚀 Next phase\n\nresume work\n')
    const { app } = await mount(root, { digestEnabled: true })

    const blankInjected: unknown[] = []
    const blank = {
      id: 'resumed-blank-agent',
      session: {
        id: 'resumed-blank-agent',
        header: { cwd: root, version: 4 },
        requestHeader: () => undefined,
      },
      options: { model: 'deepseek-flash' },
      inject(message: unknown) { blankInjected.push(message) },
    }
    await app.serial('agent/created', { agent: blank, source: 'resume' })
    assert.ok(blankInjected.length > 0, 'a resumed blank Session receives the digest')
    assert.match(JSON.stringify(blankInjected), /<openwolf-protocol>/)

    const historyInjected: unknown[] = []
    const withHistory = {
      id: 'resumed-history-agent',
      session: {
        id: 'resumed-history-agent',
        header: { cwd: root, version: 4 },
        requestHeader: () => ({ version: 1 }),
      },
      options: { model: 'deepseek-flash' },
      inject(message: unknown) { historyInjected.push(message) },
    }
    await app.serial('agent/created', { agent: withHistory, source: 'resume' })
    assert.equal(historyInjected.length, 0, 'a resumed Session with history skips the digest')

    const legacyInjected: unknown[] = []
    const legacy = {
      id: 'resumed-legacy-agent',
      session: { id: 'resumed-legacy-agent', header: { cwd: root, version: 4 } },
      options: { model: 'deepseek-flash' },
      inject(message: unknown) { legacyInjected.push(message) },
    }
    await app.serial('agent/created', { agent: legacy, source: 'resume' })
    assert.equal(legacyInjected.length, 0, 'a host without requestHeader keeps the resume skip')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('plugin works without an AGENTS.md pointer: digest and brain bootstrap on session start', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-no-pointer-'))
  try {
    const { app, tools } = await mount(root, { digestEnabled: true })
    const injected: unknown[] = []
    const agent = {
      id: 'no-pointer-agent',
      session: { id: 'no-pointer-agent', header: { cwd: root, version: 4 } },
      options: { model: 'deepseek-flash' },
      inject(message: unknown) { injected.push(message) },
    }
    await app.serial('agent/created', { agent, source: 'startup' })
    const text = JSON.stringify(injected)
    assert.match(text, /<openwolf-protocol>/)
    assert.match(text, /dsh-openwolf Operating Protocol/)
    await stat(join(root, '.dshwolf/OPENWOLF.md'))
    await assert.rejects(stat(join(root, 'AGENTS.md')))
    const mapResult = await call(tools, 'wolf_map', {}, agent)
    assert.notEqual(mapResult.isError, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bash output governor rewrites a large bash result and preserves the original cache', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-bash-integration-'))
  try {
    const { tools } = await mount(root, {
      digestEnabled: false,
      reinjectionInterval: 0,
      bashOutputMode: 'on',
      bashOutputThresholdTokens: 100,
      bashOutputMinSavingsRatio: 0.1,
    })
    const big = Array.from({ length: 500 }, (_, i) => `line ${i} ${'x'.repeat(80)}`).join('\n')
    tools.register(defineTool({
      name: 'bash',
      description: 'dummy bash',
      parameters: { command: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a: unknown, v: unknown) => [{ type: 'text', text: String(v) }] },
      async execute() { return big },
    }))
    const result = await call(tools, 'bash', { command: 'cat big.txt' }, agentOf('bash-agent', root))
    const text = (result.content ?? []).map((b: any) => (b.type === 'text' ? b.text : '')).join('')
    assert.ok(text.length < big.length, 'large output was condensed')
    assert.match(text, /\.dshwolf\/cache\/bash\//)
    const { readdir } = await import('node:fs/promises')
    const cacheFiles = await readdir(join(root, '.dshwolf/cache/bash'))
    assert.equal(cacheFiles.length, 1)
    const ledger = await new WolfBrain(root, '.dshwolf').readLedger()
    assert.ok((ledger.lifetime.saved_by_source?.bash_output_governor ?? 0) > 0)
    assert.ok(
      (ledger.sessions.find((s) => s.session_id === 'bash-agent')?.saved_by_source?.bash_output_governor ?? 0) > 0,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('wolf_status archives older Done entries when STATUS exceeds its state budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-status-archive-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const cfg = await brain.readConfig()
    cfg.openwolf.context.state_budgets = { ...(cfg.openwolf.context.state_budgets ?? {}), 'STATUS.md': 20 }
    await brain.writeConfig(cfg)
    const { tools } = await mount(root, { digestEnabled: false, statusArchiveKeep: 2 })
    const body = [
      '# STATUS', '',
      '## 🚀 Next phase', '', 'next phase stays', '',
      '## ✅ Done', '',
      '- newest done', '', '- second done', '', '- older one', '', '- older two', '',
      '## 🧭 Notes', '', '- note stays', '',
    ].join('\n')
    const agent = agentOf('status-archive-agent', root)
    const result = await call(tools, 'wolf_status', { body }, agent)
    assert.notEqual(result.isError, true)
    assert.equal(result.value?.archived, 2)
    assert.match(String(result.value?.archive ?? ''), /^\.dshwolf\/archive\/STATUS-/)

    const live = await readFile(join(root, '.dshwolf/STATUS.md'), 'utf8')
    assert.match(live, /next phase stays/)
    assert.match(live, /note stays/)
    assert.match(live, /- newest done/)
    assert.match(live, /- second done/)
    assert.doesNotMatch(live, /older one/)
    assert.match(live, /archived 2 older Done entries to \.dshwolf\/archive\/STATUS-/)

    const archived = await readFile(join(root, String(result.value.archive)), 'utf8')
    assert.match(archived, /older one/)
    assert.match(archived, /older two/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('wolf_report reports cerebrum size and compression warning', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-report-cerebrum-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const cfg = await brain.readConfig()
    cfg.openwolf.context.state_budgets = { ...(cfg.openwolf.context.state_budgets ?? {}), 'cerebrum.md': 5 }
    await brain.writeConfig(cfg)
    await brain.appendCerebrum('Preferences', 'remember this')
    const { tools } = await mount(root, { digestEnabled: false, cerebrumWarnTokens: 5 })
    const result = await call(tools, 'wolf_report', {}, agentOf('report-agent', root))
    assert.notEqual(result.isError, true)
    assert.equal(result.value?.cerebrumOverBudget, true)
    assert.match(String(result.value?.report ?? ''), /cerebrum: .*over budget; compress/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('wolf_learn uses the plugin cerebrumWarnTokens threshold', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-learn-cerebrum-warn-'))
  try {
    const brain = new WolfBrain(root, '.dshwolf')
    await brain.ensure()
    const { tools } = await mount(root, { digestEnabled: false, cerebrumWarnTokens: 5 })
    const result = await call(tools, 'wolf_learn', { section: 'Preferences', entry: 'remember this' }, agentOf('learn-agent', root))
    assert.notEqual(result.isError, true)
    assert.match(String(result.value?.warning ?? ''), /budget 5/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
