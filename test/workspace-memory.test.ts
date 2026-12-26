import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, stat, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as openwolf from '../src/index.ts'
import { dshPath, resolveDshHome } from '../src/dsh-home.ts'
import {
  recordFolderScopes, readScopesDoc, readWorkspaceDoc, writeWorkspaceDoc,
  workspaceInfoForSession, workspaceInfoMatchingRoot, workspaceMemoryEnabled, workspaceMemoryPaths,
  type WorkspaceRegistryLike,
} from '../src/workspace-memory.ts'
import { legacyRegistryPath, listProjects, registerProject, registryPath } from '../src/registry.ts'

interface TempEnv {
  restore: () => void
}

function setEnv(values: Record<string, string | undefined>): TempEnv {
  const saved: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return {
    restore: () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    },
  }
}

test('resolveDshHome honors DSH_HOME and dshPath uses the category/owner layout', () => {
  const tmp = join(tmpdir(), 'openwolf-dsh-home-unit')
  assert.equal(resolveDshHome(undefined, { DSH_HOME: tmp }), resolve(tmp))
  assert.equal(resolveDshHome(undefined, { DSH_HOME: '   ' }), join(homedir(), '.dsh'))
  const env = setEnv({ DSH_HOME: tmp })
  try {
    assert.equal(dshPath('data', 'dsh-openwolf', 'x'), join(resolve(tmp), 'data', 'dsh-openwolf', 'x'))
    assert.equal(dshPath('state', 'dsh-openwolf'), join(resolve(tmp), 'state', 'dsh-openwolf'))
  } finally {
    env.restore()
  }
})

test('workspace memory resolution, modes, paths and scope records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-ws-memory-'))
  const home = join(root, 'home')
  const a = join(root, 'a')
  const b = join(root, 'b')
  const env = setEnv({ DSH_HOME: home })
  try {
    await mkdir(a, { recursive: true })
    await mkdir(b, { recursive: true })
    const registry: WorkspaceRegistryLike = {
      list: () => [
        { id: 'ws-1', title: 'Multi', defaultEnvironmentId: 'env-1', sessionIds: ['s1'] },
        { id: 'ws-single', title: 'Single', defaultEnvironmentId: 'env-2' },
      ],
      resolveBySession: (sessionId) => sessionId === 's1'
        ? { id: 'ws-1', title: 'Multi', defaultEnvironmentId: 'env-1' }
        : undefined,
      environments: {
        require: (id) => {
          if (id === 'env-1') {
            return { resources: [{ kind: 'dir', path: a }, { kind: 'dir', path: b }] }
          }
          if (id === 'env-2') return { resources: [{ kind: 'dir', path: a }] }
          throw new Error(`unknown env ${id}`)
        },
      },
    }
    const info = workspaceInfoForSession(registry, 's1')
    assert.equal(info?.id, 'ws-1')
    assert.deepEqual(info?.folders, [a, b])
    assert.equal(info?.mainDirectory, a)
    assert.equal(workspaceMemoryEnabled('auto', info), true)
    assert.equal(workspaceMemoryEnabled('never', info), false)
    const single = workspaceInfoForSession(registry, 's2')
    assert.equal(single, undefined)
    const singleInfo = workspaceInfoMatchingRoot(registry, a)
    // Both workspaces list `a`; ws-single has it as main directory and ws-1 also
    // has it as main directory, so the match is ambiguous and returns nothing.
    assert.equal(singleInfo, undefined)
    assert.equal(workspaceMemoryEnabled('auto', { ...info!, folders: [a] }), false)
    assert.equal(workspaceMemoryEnabled('always', { ...info!, folders: [a] }), true)

    const paths = workspaceMemoryPaths('ws-1')
    assert.equal(paths.dataDir, join(resolve(home), 'data', 'dsh-openwolf', 'workspaces', 'ws-1'))
    assert.equal(paths.sessionsDir, join(resolve(home), 'state', 'dsh-openwolf', 'workspaces', 'ws-1', 'sessions'))
    assert.equal(paths.cacheDir, join(resolve(home), 'cache', 'dsh-openwolf', 'workspaces', 'ws-1'))

    await recordFolderScopes(paths.dataDir, a, [{ path: 'sub', marker: '.dshwolf' }], [], '2026-01-01T00:00:00.000Z', 1)
    let doc = await readScopesDoc(paths.dataDir)
    assert.equal(doc.scopes.length, 1)
    assert.equal(doc.scopes[0]?.path, 'sub')
    assert.equal(doc.scopes[0]?.folder, a)
    // Partial scan with an unreadable directory keeps the old record.
    await recordFolderScopes(paths.dataDir, a, [], ['sub'], '2026-01-02T00:00:00.000Z', 2)
    doc = await readScopesDoc(paths.dataDir)
    assert.deepEqual(doc.scopes.map((scope) => [scope.path, scope.scanGeneration]), [['sub', 1]])
    // A full scan confirms the current list and drops the old generation.
    await recordFolderScopes(paths.dataDir, a, [{ path: 'sub', marker: '.dshwolf' }], [], '2026-01-03T00:00:00.000Z', 3)
    doc = await readScopesDoc(paths.dataDir)
    assert.deepEqual(doc.scopes.map((scope) => [scope.path, scope.scanGeneration]), [['sub', 3]])
    // Removing the marker removes the record.
    await recordFolderScopes(paths.dataDir, a, [], [], '2026-01-04T00:00:00.000Z', 4)
    assert.equal((await readScopesDoc(paths.dataDir)).scopes.length, 0)

    await writeWorkspaceDoc(paths.dataDir, info!)
    const workspaceDoc = await readWorkspaceDoc(paths.dataDir)
    assert.equal(workspaceDoc?.title, 'Multi')
    assert.deepEqual(workspaceDoc?.folders, [a, b])
  } finally {
    env.restore()
    await rm(root, { recursive: true, force: true })
  }
})

async function mountWithRegistry(
  registry: WorkspaceRegistryLike,
  config: Record<string, unknown> = {},
): Promise<{ app: any; tools: any; dispose: () => Promise<void> }> {
  const app = new Context()
  app.provide('workspaceRegistry', registry)
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  const wolfFiber = app.plugin(openwolf, {
    watch: false,
    skillsEnabled: false,
    digestEnabled: true,
    ...config,
  }) as unknown as { dispose?: () => Promise<void> }
  let tools: any
  for (let i = 0; i < 200; i++) {
    tools = app.get('tools')
    if (tools !== undefined) break
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.ok(tools, 'tools service mounted')
  await new Promise((r) => setTimeout(r, 50))
  return { app, tools, dispose: async () => { await wolfFiber.dispose?.().catch(() => {}) } }
}

function agentOf(id: string, root: string, injected?: unknown[]) {
  return {
    id,
    session: { id, header: { cwd: root, version: 4 }, requestHeader: () => undefined },
    options: { model: 'deepseek-flash' },
    inject(message: unknown) { injected?.push(message) },
  }
}

function call(tools: any, name: string, args: Record<string, unknown>, agent: unknown) {
  return tools.execute({
    callId: CallId(`ws-memory-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}

test('multi-folder workspace gets DSH-home total memory, digest and state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-ws-plugin-'))
  const home = join(root, 'home')
  const a = join(root, 'a')
  const b = join(root, 'b')
  const env = setEnv({ DSH_HOME: home })
  try {
    await mkdir(join(a, 'src'), { recursive: true })
    await mkdir(join(a, 'sub', '.dshwolf'), { recursive: true })
    await mkdir(b, { recursive: true })
    await writeFile(join(a, 'src', 'app.ts'), 'export const app = 1\n')
    await writeFile(join(a, 'sub', 'x.ts'), 'export const x = 1\n')
    await writeFile(join(b, 'b.ts'), 'export const b = 1\n')
    const workspace = { id: 'ws-1', title: 'Multi', defaultEnvironmentId: 'env-1', sessionIds: ['sess-1'] }
    const registry: WorkspaceRegistryLike = {
      list: () => [workspace],
      resolveBySession: (id) => id === 'sess-1' ? workspace : undefined,
      environments: {
        require: () => ({ resources: [{ kind: 'dir', path: a }, { kind: 'dir', path: b }] }),
      },
    }
    const { app, tools, dispose } = await mountWithRegistry(registry)
    try {
      const injected: unknown[] = []
      const agent = agentOf('sess-1', a, injected)
      await app.serial('agent/created', { agent, source: 'startup' })
      assert.match(JSON.stringify(injected), /Workspace memory \(multi-folder\)/)
      const paths = workspaceMemoryPaths('ws-1')
      const totalStatus = await readFile(join(paths.dataDir, 'STATUS.md'), 'utf8')
      assert.match(totalStatus, /# STATUS/)
      assert.equal((await readWorkspaceDoc(paths.dataDir))?.title, 'Multi')
      await stat(join(paths.dataDir, 'scopes.json'))
      // Session runtime state moved out of the folder brain.
      const sessionFiles = await readdir(paths.sessionsDir)
      assert.ok(sessionFiles.some((name) => name.endsWith('.json')))

      const map = await call(tools, 'wolf_map', { refresh: true }, agent)
      assert.notEqual(map.isError, true)
      assert.equal(map.value?.totalFiles, 1)
      assert.match(String(map.value?.map ?? ''), /Nested scopes excluded: sub \(\.dshwolf\)/)
      const scopesDoc = await readScopesDoc(paths.dataDir)
      assert.deepEqual(
        scopesDoc.scopes.map((scope) => [scope.path, scope.marker, scope.folder]),
        [['sub', '.dshwolf', a]],
      )

      const written = await call(tools, 'wolf_status', {
        body: '# STATUS\n\n## 🚀 Next phase\nworkspace-level fact\n',
        target: 'workspace',
      }, agent)
      assert.notEqual(written.isError, true)
      assert.match(await readFile(join(paths.dataDir, 'STATUS.md'), 'utf8'), /workspace-level fact/)
      assert.doesNotMatch(await readFile(join(a, '.dshwolf', 'STATUS.md'), 'utf8'), /workspace-level fact/)
    } finally {
      await dispose()
    }
  } finally {
    env.restore()
    await rm(root, { recursive: true, force: true })
  }
})

test('single-folder workspace keeps its folder brain and hooks state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-ws-single-'))
  const home = join(root, 'home')
  const a = join(root, 'a')
  const env = setEnv({ DSH_HOME: home })
  try {
    await mkdir(a, { recursive: true })
    await writeFile(join(a, 'a.ts'), 'export const a = 1\n')
    const workspace = { id: 'ws-single', title: 'Single', defaultEnvironmentId: 'env-1' }
    const registry: WorkspaceRegistryLike = {
      list: () => [workspace],
      resolveBySession: (id) => id === 'sess-single' ? workspace : undefined,
      environments: {
        require: () => ({ resources: [{ kind: 'dir', path: a }] }),
      },
    }
    const { app, dispose } = await mountWithRegistry(registry)
    try {
      const injected: unknown[] = []
      await app.serial('agent/created', { agent: agentOf('sess-single', a, injected), source: 'startup' })
      assert.doesNotMatch(JSON.stringify(injected), /Workspace memory \(multi-folder\)/)
      await assert.rejects(stat(join(resolve(home), 'data', 'dsh-openwolf', 'workspaces', 'ws-single')))
      const sessionFiles = await readdir(join(a, '.dshwolf', 'hooks', 'sessions'))
      assert.ok(sessionFiles.some((name) => name.endsWith('.json')))
    } finally {
      await dispose()
    }
  } finally {
    env.restore()
    await rm(root, { recursive: true, force: true })
  }
})

test('registry migrates the legacy ~/.dsh-wolf-registry.json into the DSH home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwolf-registry-'))
  const home = join(root, 'home')
  const legacy = join(root, 'legacy-registry.json')
  const a = join(root, 'a')
  const b = join(root, 'b')
  await mkdir(a, { recursive: true })
  await mkdir(b, { recursive: true })
  const env = setEnv({
    DSH_HOME: home,
    DSH_WOLF_LEGACY_REGISTRY: legacy,
    DSH_WOLF_REGISTRY: undefined,
  })
  try {
    await writeFile(legacy, JSON.stringify({
      version: 1,
      projects: [{ dir: a, name: 'a', registered_at: '2026-01-01T00:00:00.000Z' }],
    }))
    const projects = await listProjects()
    assert.deepEqual(projects.map((project) => project.dir), [a])
    assert.equal(legacyRegistryPath(), legacy)
    const migratedPath = registryPath()
    assert.equal(migratedPath, join(resolve(home), 'data', 'dsh-openwolf', 'registry.json'))
    await stat(migratedPath)
    await registerProject(b)
    const after = await listProjects()
    assert.deepEqual(after.map((project) => project.dir).sort(), [a, b].sort())
  } finally {
    env.restore()
    await rm(root, { recursive: true, force: true })
  }
})
