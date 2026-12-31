/**
 * Same-origin JSON routes for the DSH sidebar dashboard panel.
 *
 * The DSH side panel is the only dashboard front end; this module mounts the
 * data on DSH's own web listener so the in-app panel needs no extra port or
 * token.
 *
 * @module dsh-openwolf/dashboard-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WolfBrain } from './brain.ts'
import type { RepairResult } from './harness-profile.ts'
import {
  dashboardActivityData,
  dashboardAnatomyData,
  dashboardBugsData,
  dashboardContextHealthData,
  dashboardReportData,
} from './dashboard-data.ts'

/** One workspace visible to the sidebar dashboard. */
export interface DashboardWorkspace {
  id: string
  title: string
  root: string
  folders: string[]
  enabled: boolean
}

/** Host capabilities the routes read. */
export interface DashboardRouteHost {
  /** Every registered workspace, with its plugin-enabled flag. */
  workspaces(): Promise<DashboardWorkspace[]>
  /** The brain for one workspace id, or null when it cannot be opened. */
  brainFor(workspaceId: string): Promise<WolfBrain | null>
  /** The workspace that owns one session, or null when it has none. */
  sessionWorkspace(sessionId: string): Promise<DashboardWorkspace | null>
  /** Rescan one workspace's code map and persist the new scan state. */
  refreshWorkspace(workspace: DashboardWorkspace): Promise<DashboardScanResult>
  /**
   * Remove stale duplicate profile inserts after the settings page reports a
   * rejected save. Absent when the host cannot locate its own profile patch.
   */
  repairSettingsProfile?(): Promise<RepairResult>
}

/** Result of a dashboard-triggered rescan. */
export interface DashboardScanResult {
  totalFiles: number
  totalLines: number
  truncated: boolean
}

/** Minimal Host webServer/effect surface used by the route registration. */
export interface DashboardRouteContext {
  effect(callback: () => (() => void) | void, label?: string): void
  webServer: {
    register(route: {
      kind: 'exact'
      path: string
      auth: 'required'
      handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
    }): () => void
  }
}

interface RouteResult {
  status: number
  body: unknown
}

const API_BASE = '/openwolf/api'

function json(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function resolveWorkspace(
  host: DashboardRouteHost,
  url: URL,
): Promise<{ workspace: DashboardWorkspace; brain: WolfBrain } | RouteResult> {
  const sessionId = url.searchParams.get('sessionId') ?? ''
  if (sessionId !== '') {
    const workspace = await host.sessionWorkspace(sessionId)
    if (workspace === null) {
      return { status: 404, body: { error: `no workspace for session: ${sessionId}` } }
    }
    if (!workspace.enabled) {
      return { status: 403, body: { error: `dsh-openwolf is disabled for workspace "${workspace.title}"` } }
    }
    const brain = await host.brainFor(workspace.id)
    if (brain === null) {
      return { status: 404, body: { error: `dsh-openwolf has no brain for workspace "${workspace.title}"` } }
    }
    return { workspace, brain }
  }
  const requested = url.searchParams.get('workspaceId') ?? ''
  const workspaces = await host.workspaces()
  const workspace = requested === ''
    ? workspaces.find((item) => item.enabled)
    : workspaces.find((item) => item.id === requested)
  if (workspace === undefined) {
    return {
      status: 404,
      body: { error: requested === '' ? 'no workspace is available' : `unknown workspace: ${requested}` },
    }
  }
  if (!workspace.enabled) {
    return { status: 403, body: { error: `dsh-openwolf is disabled for workspace "${workspace.title}"` } }
  }
  const brain = await host.brainFor(workspace.id)
  if (brain === null) {
    return { status: 404, body: { error: `dsh-openwolf has no brain for workspace "${workspace.title}"` } }
  }
  return { workspace, brain }
}

function isRouteResult(value: unknown): value is RouteResult {
  return typeof value === 'object' && value !== null && 'status' in value && 'body' in value
}

/** Register the dashboard JSON routes on the Host web server. */
export function registerDashboardRoutes(ctx: DashboardRouteContext, host: DashboardRouteHost): void {
  const route = (
    path: string,
    handler: (url: URL) => Promise<RouteResult>,
    method: 'GET' | 'POST' = 'GET',
  ): void => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      auth: 'required',
      handler: async (req, res) => {
        if (req.method !== method) {
          res.setHeader('allow', method)
          json(res, 405, { error: 'method not allowed' })
          return
        }
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const result = await handler(url)
          json(res, result.status, result.body)
        } catch (err) {
          json(res, 500, { error: errorText(err) })
        }
      },
    }), `openwolf: ${method} ${path}`)
  }

  route(`${API_BASE}/workspaces`, async (url) => {
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const current = sessionId === '' ? null : await host.sessionWorkspace(sessionId)
    return {
      status: 200,
      body: { workspaces: await host.workspaces(), currentId: current?.id ?? null },
    }
  })

  /** One workspace-scoped data route; the target resolves by sessionId or workspaceId. */
  const dataRoute = (name: string, load: (brain: WolfBrain) => Promise<unknown>): void => {
    route(`${API_BASE}/${name}`, async (url) => {
      const target = await resolveWorkspace(host, url)
      if (isRouteResult(target)) return target
      return { status: 200, body: await load(target.brain) }
    })
  }

  dataRoute('report', dashboardReportData)
  dataRoute('context-health', dashboardContextHealthData)
  dataRoute('anatomy', dashboardAnatomyData)
  dataRoute('activity', dashboardActivityData)
  dataRoute('bugs', dashboardBugsData)

  // Manual rescan: the same full scan wolf_refresh runs, persisted to the brain.
  route(`${API_BASE}/refresh`, async (url) => {
    const target = await resolveWorkspace(host, url)
    if (isRouteResult(target)) return target
    const result = await host.refreshWorkspace(target.workspace)
    return { status: 200, body: { ok: true, workspaceId: target.workspace.id, ...result } }
  }, 'POST')

  // Automatic recovery for the settings page: a rejected save asks the Host
  // whether the running profile's patch still duplicates this package's row.
  // A no-op unless the patch provably carries a stale own insert (backup first).
  if (host.repairSettingsProfile !== undefined) {
    route(`${API_BASE}/repair-settings`, async () => {
      const result = await host.repairSettingsProfile!()
      return { status: 200, body: result }
    }, 'POST')
  }
}
