import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import { isWorkspaceEnabled, normalizeWorkspacePath } from '../src/workspace-scope.ts'
import * as openwolf from '../src/index.ts'

test('normalizeWorkspacePath accepts pasted paths, ~ and separators', () => {
  const win = process.platform === 'win32'
  const home = win ? 'C:\\Users\\demo' : '/home/demo'
  const expected = win ? 'c:/work/repo' : '/work/repo'
  const quoted = win ? '  "C:/Work/Repo/"  ' : '  "/work/repo/"  '
  assert.equal(normalizeWorkspacePath(quoted, process.platform, home), expected)
  assert.equal(normalizeWorkspacePath(win ? 'C:\\Work\\Repo' : '/work/repo', process.platform, home), expected)
  assert.equal(normalizeWorkspacePath('~/repo/', process.platform, home), win ? 'c:/users/demo/repo' : '/home/demo/repo')
  assert.equal(normalizeWorkspacePath('   ', process.platform, home), '')
})

test('isWorkspaceEnabled honors the master switch and all/only/except modes', () => {
  const win = process.platform
  const root = win === 'win32' ? 'C:\\Work\\Demo' : '/work/demo'
  const other = win === 'win32' ? 'D:\\Other' : '/other'
  const scope = (mode: 'all' | 'only' | 'except', list: string[], enabled = true) => ({ enabled, mode, workspaces: list })

  assert.equal(isWorkspaceEnabled(root, scope('all', [])), true)
  assert.equal(isWorkspaceEnabled(root, scope('all', [], false)), false)
  assert.equal(isWorkspaceEnabled(root, scope('only', [root])), true)
  assert.equal(isWorkspaceEnabled(root, scope('only', [other])), false)
  assert.equal(isWorkspaceEnabled(root, scope('only', [])), false)
  assert.equal(isWorkspaceEnabled(root, scope('except', [other])), true)
  assert.equal(isWorkspaceEnabled(root, scope('except', [root])), false)
})

test('workspaceIds take precedence when the session resolves to a workspace id', () => {
  const root = '/work/demo'
  const other = '/other'
  const scope = {
    enabled: true,
    mode: 'only' as const,
    workspaces: [other],
    workspaceIds: ['ws-a'],
  }
  assert.equal(isWorkspaceEnabled(root, scope, process.platform, '/home/demo', 'ws-a'), true)
  assert.equal(isWorkspaceEnabled(root, scope, process.platform, '/home/demo', 'ws-b'), false)
  // No resolved id: fall back to the legacy path list.
  assert.equal(isWorkspaceEnabled(other, scope), true)
  assert.equal(isWorkspaceEnabled(root, scope), false)
  // An empty id list falls back to paths even when the resolve worked.
  const pathOnly = { enabled: true, mode: 'only' as const, workspaces: [root], workspaceIds: [] }
  assert.equal(isWorkspaceEnabled(root, pathOnly, process.platform, '/home/demo', 'ws-a'), true)
})

test('workspace scope config is served through volatile fields', async () => {
  // Verify the .volatile() schema parses overrides into references and the
  // plugin still reads them (harness executes a tool against a scoped workspace).
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  app.plugin(openwolf, { watch: false, skillsEnabled: false, digestEnabled: false, workspaceMode: 'only', workspaces: ['/not/this/workspace'] })
  let tools: any
  for (let i = 0; i < 200; i++) {
    tools = app.get('tools')
    if (tools !== undefined) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(tools, 'tools service mounted')
  await new Promise((resolve) => setTimeout(resolve, 50))
  const root = await mkdtemp(join(tmpdir(), 'openwolf-scope-'))
  try {
    const result = await tools.execute({
      callId: CallId('scope-disabled'),
      name: 'wolf_map',
      arguments: {},
      signal: new AbortController().signal,
      agent: { session: { header: { cwd: root } } },
    })
    const text = (result.content ?? []).map((b: any) => (b.type === 'text' ? b.text : '')).join('')
    const failed = result.isError === true || /disabled for workspace/i.test(text)
    assert.equal(failed, true, 'wolf_map is refused outside the listed workspaces')
    assert.equal((await readdir(root)).includes('.dshwolf'), false, 'disabled workspace gets no brain directory')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
