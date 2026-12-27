import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  executeWolfCliCommand,
  registerWolfCliCommand,
  type WolfCliCommandsService,
  type WolfCliInvocation,
  type WolfCliWorkspaceTarget,
} from '../src/cli-command.ts'
import { main } from '../bin/wolf.mjs'

const alwaysEnabled = () => true

function workspaceTarget(
  root: string,
  id: string,
  title: string,
  dataDir: string,
  folders: string[],
  totalMemoryActive = true,
): WolfCliWorkspaceTarget {
  return {
    id,
    title,
    root,
    folders,
    dataDir,
    totalMemoryActive,
  }
}

test('/wolf-cli --workspace targets the current workspace total memory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-ws-'))
  try {
    const folder = join(root, 'folder')
    const dataDir = join(root, 'ws-data')
    await mkdir(folder, { recursive: true })
    const target = workspaceTarget(folder, 'ws-1', 'One', dataDir, [folder])
    const result = await executeWolfCliCommand({
      rawInput: 'status --workspace',
      cwd: folder,
      workspaceEnabled: alwaysEnabled,
      sessionId: 'sess-1',
      resolveWorkspaces: async (sessionId, cwd) => {
        assert.equal(sessionId, 'sess-1')
        assert.equal(cwd, folder)
        return { current: target, all: [target] }
      },
    })
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text ?? '', /scope: workspace total memory \(cross-folder facts only\)/)
    assert.ok((result.text ?? '').includes(`brain: ${dataDir}`))
    assert.deepEqual((await readdir(dataDir)).sort(), ['STATUS.md', 'buglog.json', 'cerebrum.md', 'config.json'])
    await assert.rejects(access(join(folder, '.dshwolf')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('--workspace writes cross-folder memory and --workspace=<id> selects a workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-ws-multi-'))
  try {
    const folderA = join(root, 'a')
    const folderB = join(root, 'b')
    const dataA = join(root, 'data-a')
    const dataB = join(root, 'data-b')
    const dataC = join(root, 'data-c')
    await mkdir(folderA, { recursive: true })
    await mkdir(folderB, { recursive: true })
    const a = workspaceTarget(folderA, 'ws-a', 'Alpha', dataA, [folderA])
    const b = workspaceTarget(folderB, 'ws-b', 'Beta', dataB, [folderB])
    const c = workspaceTarget(folderB, 'ws-c', 'Gamma', dataC, [folderB], false)
    const resolveWorkspaces = async () => ({ current: a, all: [a, b, c] })

    const added = await executeWolfCliCommand({
      rawInput: 'memory add Conventions "shared across folders" --workspace',
      cwd: folderA,
      workspaceEnabled: alwaysEnabled,
      resolveWorkspaces,
    })
    assert.equal(added.kind, 'success', added.text)
    assert.match(await readFile(join(dataA, 'cerebrum.md'), 'utf8'), /shared across folders/)
    const flagFirst = await executeWolfCliCommand({
      rawInput: 'memory add --workspace Conventions "flag before positionals"',
      cwd: folderA,
      workspaceEnabled: alwaysEnabled,
      resolveWorkspaces,
    })
    assert.equal(flagFirst.kind, 'success', flagFirst.text)
    assert.match(await readFile(join(dataA, 'cerebrum.md'), 'utf8'), /flag before positionals/)

    const picked = await executeWolfCliCommand({
      rawInput: 'status --workspace=ws-b',
      cwd: folderA,
      workspaceEnabled: alwaysEnabled,
      resolveWorkspaces,
    })
    assert.equal(picked.kind, 'success', picked.text)
    assert.ok((picked.text ?? '').includes(dataB))

    const all = await executeWolfCliCommand({
      rawInput: 'status --all --workspace',
      cwd: folderA,
      workspaceEnabled: alwaysEnabled,
      resolveWorkspaces,
    })
    assert.equal(all.kind, 'success', all.text)
    assert.match(all.text, /## workspace ws-a \(Alpha\)/)
    assert.match(all.text, /## workspace ws-b \(Beta\)/)
    assert.doesNotMatch(all.text, /ws-c/)
    assert.ok((all.text ?? '').includes(dataA))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('--all walks folders by layer and --folder targets one folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-folders-'))
  try {
    const f1 = join(root, 'f1')
    const f2 = join(root, 'f2')
    const f3 = join(root, 'f3')
    await mkdir(f1, { recursive: true })
    await mkdir(f2, { recursive: true })
    await mkdir(f3, { recursive: true })
    const w1 = workspaceTarget(f1, 'ws-1', 'One', join(root, 'data-1'), [f1])
    const w2 = workspaceTarget(f2, 'ws-2', 'Two', join(root, 'data-2'), [f2, f1])
    const resolveWorkspaces = async () => ({ current: w1, all: [w1, w2] })

    const all = await executeWolfCliCommand({
      rawInput: 'status --all',
      cwd: f1,
      workspaceEnabled: alwaysEnabled,
      resolveWorkspaces,
    })
    assert.equal(all.kind, 'success', all.text)
    assert.equal((all.text.match(/## folder/g) ?? []).length, 2)
    assert.match(all.text, new RegExp(`## folder .*${f1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    assert.match(all.text, new RegExp(`## folder .*${f2.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))

    const one = await executeWolfCliCommand({
      rawInput: `status --folder=${f3}`,
      cwd: f1,
      workspaceEnabled: alwaysEnabled,
    })
    assert.equal(one.kind, 'success', one.text)
    assert.match(one.text ?? '', /brain: /)
    await access(join(f3, '.dshwolf', 'STATUS.md'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('target flags validate conflicts and workspace-only commands', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-target-errors-'))
  try {
    const folder = join(root, 'folder')
    await mkdir(folder, { recursive: true })
    const target = workspaceTarget(folder, 'ws-1', 'One', join(root, 'data'), [folder])
    const resolveWorkspaces = async () => ({ current: target, all: [target] })
    const run = (rawInput: string, resolve = resolveWorkspaces) => executeWolfCliCommand({
      rawInput,
      cwd: folder,
      workspaceEnabled: alwaysEnabled,
      ...(resolve !== undefined ? { resolveWorkspaces: resolve } : {}),
    })

    assert.match((await run('status --workspace --folder=x')).text, /cannot be combined/)
    assert.match((await run('status --all --folder=x')).text, /cannot be combined/)
    assert.match((await run('status --all --workspace=ws-1')).text, /cannot be combined/)
    assert.match((await run('scan --workspace')).text, /only supported for status/)
    const noResolver = await executeWolfCliCommand({
      rawInput: 'status --workspace',
      cwd: folder,
      workspaceEnabled: alwaysEnabled,
    })
    assert.match(noResolver.text, /only available inside a DSH session/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dshwolf main uses the workspace brain for governance commands', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-main-ws-'))
  try {
    const folder = join(root, 'folder')
    const dataDir = join(root, 'data')
    await mkdir(folder, { recursive: true })
    const out: string[] = []
    const err: string[] = []
    const io = { out: (s: string) => { out.push(String(s)) }, err: (s: string) => { err.push(String(s)) } }
    const options = { cwd: folder, workspaceRoot: folder, workspaceDataDir: dataDir }
    assert.equal(await main(['status', '--json'], io, options), 0, err.join('\n'))
    assert.match(out.join('\n'), /"scope":"workspace"/)
    assert.equal(await main(['memory', 'add', 'Conventions', 'workspace fact'], io, options), 0)
    assert.match(await readFile(join(dataDir, 'cerebrum.md'), 'utf8'), /workspace fact/)
    assert.equal(await main(['scan'], io, options), 2)
    assert.match(err.join('\n'), /only supported for status/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bug archive works through /wolf-cli --workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-ws-archive-'))
  try {
    const folder = join(root, 'folder')
    const dataDir = join(root, 'data')
    await mkdir(folder, { recursive: true })
    await mkdir(dataDir, { recursive: true })
    await writeFile(
      join(dataDir, 'buglog.json'),
      JSON.stringify({
        version: 1,
        bugs: [
          { id: 'old-1', error_message: 'old one', fix: 'fix', at: '2020-01-01T00:00:00.000Z' },
          { id: 'old-2', error_message: 'old two', fix: 'fix', at: '2020-01-02T00:00:00.000Z' },
          { id: 'new', error_message: 'new one', fix: 'fix', at: '2025-01-01T00:00:00.000Z' },
        ],
      }),
      'utf8',
    )
    const target = workspaceTarget(folder, 'ws-1', 'One', dataDir, [folder])
    const result = await executeWolfCliCommand({
      rawInput: 'bug archive --keep=1 --workspace',
      cwd: folder,
      workspaceEnabled: alwaysEnabled,
      resolveWorkspaces: async () => ({ current: target, all: [target] }),
    })
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text ?? '', /archived 2 bug record\(s\)/)
    const live = JSON.parse(await readFile(join(dataDir, 'buglog.json'), 'utf8'))
    assert.deepEqual(live.bugs.map((record: { id: string }) => record.id), ['new'])
    await access(join(dataDir, 'archive'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('registerWolfCliCommand passes the session id to the workspace resolver', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-cli-register-resolver-'))
  try {
    const folder = join(root, 'folder')
    await mkdir(folder, { recursive: true })
    let definition: Parameters<WolfCliCommandsService['register']>[0] | undefined
    let seenSession = ''
    let seenCwd = ''
    const service: WolfCliCommandsService = {
      register(def) {
        definition = def
        return () => {}
      },
    }
    registerWolfCliCommand(service, alwaysEnabled, undefined, async (sessionId, cwd) => {
      seenSession = sessionId
      seenCwd = cwd
      return { all: [] }
    })
    assert.ok(definition !== undefined)
    const invocation: WolfCliInvocation = {
      rawInput: 'status --all',
      agent: { id: 'agent-9', session: { id: 'sess-9', header: { cwd: folder } } },
    }
    const result = await definition.handler(invocation)
    assert.equal(result.kind, 'error')
    assert.match(result.text ?? '', /no enabled workspaces with folders/)
    assert.equal(seenSession, 'agent-9')
    assert.equal(seenCwd, folder)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
