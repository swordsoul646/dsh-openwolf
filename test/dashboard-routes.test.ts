import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerDashboardRoutes, type DashboardRouteHost, type DashboardWorkspace } from '../src/dashboard-routes.ts'
import { WolfBrain } from '../src/brain.ts'

interface RegisteredRoute {
  kind: string
  path: string
  auth: string
  handler: (req: { method: string; url: string }, res: FakeResponse) => void | Promise<void>
}

interface FakeResponse {
  statusCode: number
  headers: Record<string, string>
  body: string
  setHeader(name: string, value: string): void
  end(chunk?: string): void
}

function makeResponse(): FakeResponse {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    end(chunk) { this.body = chunk ?? '' },
  }
}

function harness(host: DashboardRouteHost) {
  const routes = new Map<string, RegisteredRoute>()
  const disposers: (() => void)[] = []
  const ctx = {
    effect(callback: () => (() => void) | void) {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
    webServer: {
      register(route: RegisteredRoute) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
  }
  registerDashboardRoutes(ctx as never, host)
  return {
    routes,
    dispose() { for (const disposer of disposers) disposer() },
    async call(method: string, url: string) {
      const pathname = new URL(url, 'http://localhost').pathname
      const route = routes.get(pathname)
      assert.ok(route, `route ${pathname} is registered`)
      const response = makeResponse()
      await route.handler({ method, url }, response)
      return {
        status: response.statusCode,
        headers: response.headers,
        body: response.body === '' ? null : JSON.parse(response.body),
      }
    },
  }
}

test('dashboard routes serve the workspace list and report data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openwolf-dash-routes-'))
  try {
    const brain = new WolfBrain(dir, '.dshwolf')
    await brain.ensure()
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src/app.ts'), 'export function app() { return 1 }\n')
    await brain.recordSessionUsage('sess-1', 'deepseek-v4-flash', 12345)
    await brain.recordSaving('sess-1', 'duplicate_read_denied', 400)
    await brain.appendMemory('edit', ['src/app.ts'], 'ok', 12)
    await brain.logBug('fixture error', 'fixture fix', 'src/app.ts')
    const workspaces: DashboardWorkspace[] = [
      { id: 'ws-enabled', title: 'Enabled', root: dir, folders: [dir], enabled: true },
      { id: 'ws-disabled', title: 'Disabled', root: dir, folders: [dir], enabled: false },
    ]
    const host: DashboardRouteHost = {
      workspaces: async () => workspaces,
      brainFor: async (id) => (id === 'ws-enabled' ? brain : null),
      sessionWorkspace: async (sessionId) => (sessionId === 'sess-1' ? workspaces[0] : null),
      refreshWorkspace: async () => ({ totalFiles: 1, totalLines: 1, truncated: false }),
    }
    const app = harness(host)
    try {
      assert.equal(app.routes.size, 7)
      for (const route of app.routes.values()) {
        assert.equal(route.kind, 'exact')
        assert.equal(route.auth, 'required')
      }

      const list = await app.call('GET', '/openwolf/api/workspaces')
      assert.equal(list.status, 200)
      assert.equal(list.body.workspaces.length, 2)
      assert.equal(list.body.workspaces[0].id, 'ws-enabled')
      assert.equal(list.body.currentId, null)
      assert.equal(list.headers['content-type'], 'application/json; charset=utf-8')

      const sessionList = await app.call('GET', '/openwolf/api/workspaces?sessionId=sess-1')
      assert.equal(sessionList.status, 200)
      assert.equal(sessionList.body.currentId, 'ws-enabled', 'session workspace is reported for the side panel')

      const report = await app.call('GET', '/openwolf/api/report?workspaceId=ws-enabled')
      assert.equal(report.status, 200)
      assert.equal(report.body.totalSessions, 1)
      assert.equal(report.body.measuredTokens, 12345)
      assert.equal(report.body.savedTokens, 400)
      assert.equal(report.body.savedBySource.duplicate_read_denied, 400)

      const fallback = await app.call('GET', '/openwolf/api/report')
      assert.equal(fallback.status, 200, 'omitted workspaceId uses the first enabled workspace')
      assert.equal(fallback.body.measuredTokens, 12345)

      const sessionReport = await app.call('GET', '/openwolf/api/report?sessionId=sess-1')
      assert.equal(sessionReport.status, 200, 'a session resolves its own workspace')
      assert.equal(sessionReport.body.measuredTokens, 12345)

      const unknownSession = await app.call('GET', '/openwolf/api/report?sessionId=missing')
      assert.equal(unknownSession.status, 404)
      assert.match(unknownSession.body.error, /no workspace for session/)

      const health = await app.call('GET', '/openwolf/api/context-health?workspaceId=ws-enabled')
      assert.equal(health.status, 200)
      assert.equal(health.body.budgets.digestTokens, 1500)
      assert.equal(health.body.injection.measuredTokens, 12345)
      assert.equal(health.body.sessions.total, 1)

      const anatomy = await app.call('GET', '/openwolf/api/anatomy?workspaceId=ws-enabled')
      assert.equal(anatomy.status, 200)
      assert.match(anatomy.body.markdown, /src\/app\.ts/)

      const activity = await app.call('GET', '/openwolf/api/activity?workspaceId=ws-enabled')
      assert.equal(activity.status, 200)
      assert.ok(activity.body.rows.length >= 1)
      assert.equal(activity.body.rows.at(-1).action, 'edit')
      assert.match(activity.body.rows.at(-1).files, /src\/app\.ts/)

      const bugs = await app.call('GET', '/openwolf/api/bugs?workspaceId=ws-enabled')
      assert.equal(bugs.status, 200)
      assert.equal(bugs.body.bugs.length, 1)
      assert.equal(bugs.body.bugs[0].error_message, 'fixture error')

      const disabled = await app.call('GET', '/openwolf/api/report?workspaceId=ws-disabled')
      assert.equal(disabled.status, 403)
      assert.match(disabled.body.error, /disabled/)

      const missing = await app.call('GET', '/openwolf/api/report?workspaceId=ws-missing')
      assert.equal(missing.status, 404)

      const noBrain = await app.call('GET', '/openwolf/api/context-health?workspaceId=ws-enabled')
      assert.equal(noBrain.status, 200)

      const wrongMethod = await app.call('POST', '/openwolf/api/report?workspaceId=ws-enabled')
      assert.equal(wrongMethod.status, 405)
      assert.equal(wrongMethod.headers.allow, 'GET')

      const refresh = await app.call('POST', '/openwolf/api/refresh?workspaceId=ws-enabled')
      assert.equal(refresh.status, 200)
      assert.equal(refresh.body.ok, true)
      assert.equal(refresh.body.workspaceId, 'ws-enabled')
      assert.equal(refresh.body.totalFiles, 1)
      assert.equal(refresh.body.totalLines, 1)

      const refreshWrongMethod = await app.call('GET', '/openwolf/api/refresh?workspaceId=ws-enabled')
      assert.equal(refreshWrongMethod.status, 405)
      assert.equal(refreshWrongMethod.headers.allow, 'POST')

      const refreshDisabled = await app.call('POST', '/openwolf/api/refresh?workspaceId=ws-disabled')
      assert.equal(refreshDisabled.status, 403)
    } finally {
      app.dispose()
      assert.equal(app.routes.size, 0, 'route disposers unregister every route')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dashboard routes report a missing brain and host failures as JSON errors', async () => {
  const workspaces: DashboardWorkspace[] = [
    { id: 'ws-1', title: 'Workspace', root: '/tmp/ws-1', folders: ['/tmp/ws-1'], enabled: true },
  ]
  const app = harness({
    workspaces: async () => workspaces,
    brainFor: async () => null,
    sessionWorkspace: async () => null,
    refreshWorkspace: async () => ({ totalFiles: 0, totalLines: 0, truncated: false }),
  })
  try {
    const noBrain = await app.call('GET', '/openwolf/api/report?workspaceId=ws-1')
    assert.equal(noBrain.status, 404)
    assert.match(noBrain.body.error, /no brain/)

    const failing = harness({
      workspaces: async () => { throw new Error('registry exploded') },
      brainFor: async () => null,
      sessionWorkspace: async () => null,
      refreshWorkspace: async () => ({ totalFiles: 0, totalLines: 0, truncated: false }),
    })
    try {
      const failed = await failing.call('GET', '/openwolf/api/workspaces')
      assert.equal(failed.status, 500)
      assert.equal(failed.body.error, 'registry exploded')
    } finally {
      failing.dispose()
    }
  } finally {
    app.dispose()
  }
})

test('repair-settings route is registered only when the host can repair the profile', async () => {
  let calls = 0
  const host: DashboardRouteHost = {
    workspaces: async () => [],
    brainFor: async () => null,
    sessionWorkspace: async () => null,
    refreshWorkspace: async () => ({ totalFiles: 0, totalLines: 0, truncated: false }),
    repairSettingsProfile: async () => {
      calls += 1
      return { repaired: true, removed: 1, backupPath: '/tmp/cordis.patch.yml.bak-x' }
    },
  }
  const app = harness(host)
  try {
    assert.equal(app.routes.size, 8)
    const route = app.routes.get('/openwolf/api/repair-settings')
    assert.ok(route)
    assert.equal(route.auth, 'required')
    const repaired = await app.call('POST', '/openwolf/api/repair-settings')
    assert.equal(repaired.status, 200)
    assert.deepEqual(repaired.body, { repaired: true, removed: 1, backupPath: '/tmp/cordis.patch.yml.bak-x' })
    assert.equal(calls, 1)
    const wrongMethod = await app.call('GET', '/openwolf/api/repair-settings')
    assert.equal(wrongMethod.status, 405)
  } finally {
    app.dispose()
  }

  const plain = harness({
    workspaces: async () => [],
    brainFor: async () => null,
    sessionWorkspace: async () => null,
    refreshWorkspace: async () => ({ totalFiles: 0, totalLines: 0, truncated: false }),
  })
  try {
    assert.equal(plain.routes.has('/openwolf/api/repair-settings'), false)
  } finally {
    plain.dispose()
  }
})
