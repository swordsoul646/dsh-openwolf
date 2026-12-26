/**
 * Workspace-level total memory: scope discovery results, workspace snapshots,
 * and the DSH-home locations for a multi-folder workspace.
 *
 * A single-folder workspace keeps everything inside its folder `.dshwolf/`;
 * this module only describes the extra workspace-level layer that exists when
 * a DSH workspace environment exposes two or more directories (or when
 * `workspaceMemory: 'always'` is configured).
 *
 * @module dsh-openwolf/workspace-memory
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshPath } from './dsh-home.ts'
import type { ScopeBoundary } from './types.ts'

/** How multi-folder workspace total memory is created. */
export type WorkspaceMemoryMode = 'auto' | 'always' | 'never'

/** Owner directory for dsh-openwolf user data under a DSH home category. */
export const OPENWOLF_OWNER = 'dsh-openwolf'

/** Minimal structural shape of a DSH environment resource. */
export interface WorkspaceResourceLike {
  readonly kind: string
  readonly path: string
}

/** Minimal structural shape of a DSH environment. */
export interface WorkspaceEnvironmentLike {
  readonly resources: readonly WorkspaceResourceLike[]
}

/** Minimal structural shape of a DSH workspace. */
export interface WorkspaceLike {
  readonly id: string
  readonly title?: string
  readonly defaultEnvironmentId: string
  readonly sessionIds?: readonly string[]
}

/** Minimal structural shape of `ctx.workspaceRegistry` (optional service). */
export interface WorkspaceRegistryLike {
  resolveBySession?(sessionId: string): WorkspaceLike | undefined
  resolveByPath?(path: string): Promise<WorkspaceLike | undefined>
  list?(): WorkspaceLike[]
  environments?: {
    require(id: string): WorkspaceEnvironmentLike
    get?(id: string): WorkspaceEnvironmentLike | undefined
  }
}

/** Resolved workspace context used by the plugin. */
export interface WorkspaceMemoryInfo {
  id: string
  title: string
  /** Every directory resource of the workspace environment, main directory first. */
  folders: string[]
  /** The workspace's main directory (the first environment resource). */
  mainDirectory: string
}

/** A scope boundary recorded in the workspace-level `scopes.json`. */
export interface ScopeRecord {
  /** Scope-root path, relative to the owning folder. */
  path: string
  /** Marker directory name that defines the boundary. */
  marker: string
  /** ISO-8601 instant when the scan confirmed it. */
  verifiedAt: string
  /** Scan generation (the map's monotonic version) that confirmed it. */
  scanGeneration: number
  /** Owning workspace folder (absolute path) for this record. */
  folder?: string
  /** Optional role/description supplied by a user or scope index. */
  role?: string
  description?: string
}

/** Workspace-level `scopes.json` document. */
export interface ScopesDoc {
  version: 1
  updatedAt: string
  scopes: ScopeRecord[]
}

/** Workspace-level `workspace.json` snapshot (DSH registry stays authoritative). */
export interface WorkspaceDoc {
  version: 1
  workspaceId: string
  title: string
  mainDirectory: string
  folders: string[]
  updatedAt: string
}

/** DSH-home locations for one workspace's total memory/state/cache. */
export interface WorkspaceMemoryPaths {
  dataDir: string
  stateDir: string
  sessionsDir: string
  cacheDir: string
}

/** Compute the DSH-home paths for one workspace id. */
export function workspaceMemoryPaths(workspaceId: string): WorkspaceMemoryPaths {
  const base = ['workspaces', workspaceId]
  return {
    dataDir: dshPath('data', OPENWOLF_OWNER, ...base),
    stateDir: dshPath('state', OPENWOLF_OWNER, ...base),
    sessionsDir: dshPath('state', OPENWOLF_OWNER, ...base, 'sessions'),
    cacheDir: dshPath('cache', OPENWOLF_OWNER, ...base),
  }
}

/** Normalize a path for workspace-membership comparison (POSIX, lower on win32). */
export function normalizeComparePath(path: string, platform: NodeJS.Platform = process.platform): string {
  let normalized = path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^[A-Za-z]:\//.test(normalized) && platform === 'win32') normalized = normalized.toLowerCase()
  return normalized
}

/** Directory paths an environment exposes (kind `dir`, deduplicated, order kept). */
export function environmentFolders(environment: WorkspaceEnvironmentLike | undefined): string[] {
  if (environment === undefined) return []
  const seen = new Set<string>()
  const folders: string[] = []
  for (const resource of environment.resources ?? []) {
    if (resource.kind !== 'dir' || typeof resource.path !== 'string' || resource.path === '') continue
    const key = normalizeComparePath(resource.path)
    if (seen.has(key)) continue
    seen.add(key)
    folders.push(resource.path)
  }
  return folders
}

/** Build the resolved workspace memory info from one registry workspace. */
export function workspaceInfoFrom(
  registry: WorkspaceRegistryLike | undefined,
  workspace: WorkspaceLike | undefined,
): WorkspaceMemoryInfo | undefined {
  if (registry?.environments === undefined || workspace === undefined) return undefined
  let environment: WorkspaceEnvironmentLike | undefined
  try {
    environment = registry.environments.require(workspace.defaultEnvironmentId)
  } catch {
    return undefined
  }
  const folders = environmentFolders(environment)
  const mainDirectory = folders[0] ?? ''
  return {
    id: workspace.id,
    title: workspace.title ?? workspace.id,
    folders,
    mainDirectory,
  }
}

/** Resolve the workspace that accounts a session id, without persistence reads. */
export function workspaceInfoForSession(
  registry: WorkspaceRegistryLike | undefined,
  sessionId: string,
): WorkspaceMemoryInfo | undefined {
  if (registry === undefined || sessionId === '') return undefined
  try {
    return workspaceInfoFrom(registry, registry.resolveBySession?.(sessionId))
  } catch {
    return undefined
  }
}

/**
 * Find the workspace whose environment contains `root`. Multiple workspaces can
 * share a directory, so this only returns a match when exactly one workspace
 * lists the directory, or one of the matches has it as its main directory.
 */
export function workspaceInfoMatchingRoot(
  registry: WorkspaceRegistryLike | undefined,
  root: string,
  platform: NodeJS.Platform = process.platform,
): WorkspaceMemoryInfo | undefined {
  if (registry?.list === undefined) return undefined
  const target = normalizeComparePath(root, platform)
  const matches: WorkspaceMemoryInfo[] = []
  let workspaces: WorkspaceLike[]
  try {
    workspaces = registry.list()
  } catch {
    return undefined
  }
  for (const workspace of workspaces) {
    const info = workspaceInfoFrom(registry, workspace)
    if (info === undefined) continue
    if (info.folders.some((folder) => normalizeComparePath(folder, platform) === target)) matches.push(info)
  }
  if (matches.length === 1) return matches[0]
  const mainMatches = matches.filter((info) => normalizeComparePath(info.mainDirectory, platform) === target)
  return mainMatches.length === 1 ? mainMatches[0] : undefined
}

/**
 * Resolve workspace context for a call: the session's workspace first, then a
 * unique path match in the registry (cwd fallback for headless/unknown hosts).
 */
export async function resolveWorkspaceInfo(
  registry: WorkspaceRegistryLike | undefined,
  sessionId: string,
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<WorkspaceMemoryInfo | undefined> {
  const bySession = workspaceInfoForSession(registry, sessionId)
  if (bySession !== undefined) return bySession
  const byPath = workspaceInfoMatchingRoot(registry, root, platform)
  if (byPath !== undefined) return byPath
  if (registry?.resolveByPath !== undefined && root !== '') {
    try {
      return workspaceInfoFrom(registry, await registry.resolveByPath(root))
    } catch {
      // path does not resolve to a workspace; fall back to folder brain
    }
  }
  return undefined
}

/** Whether workspace total memory should exist for this mode/workspace. */
export function workspaceMemoryEnabled(
  mode: WorkspaceMemoryMode,
  info: WorkspaceMemoryInfo | undefined,
): boolean {
  if (mode === 'never' || info === undefined || info.id === '') return false
  if (mode === 'always') return true
  return info.folders.length >= 2
}

async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Read the workspace-level `scopes.json` (empty document when missing/invalid). */
export async function readScopesDoc(dataDir: string): Promise<ScopesDoc> {
  const raw = await readJson<{ version?: unknown; updatedAt?: unknown; scopes?: unknown }>(join(dataDir, 'scopes.json'), {})
  const scopes: ScopeRecord[] = []
  if (Array.isArray(raw.scopes)) {
    for (const item of raw.scopes) {
      if (item === null || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (typeof rec.path !== 'string' || rec.path === '') continue
      scopes.push({
        path: rec.path,
        marker: typeof rec.marker === 'string' ? rec.marker : '.dshwolf',
        verifiedAt: typeof rec.verifiedAt === 'string' ? rec.verifiedAt : new Date(0).toISOString(),
        scanGeneration: typeof rec.scanGeneration === 'number' ? rec.scanGeneration : 0,
        ...(typeof rec.folder === 'string' && rec.folder !== '' ? { folder: rec.folder } : {}),
        ...(typeof rec.role === 'string' && rec.role !== '' ? { role: rec.role } : {}),
        ...(typeof rec.description === 'string' && rec.description !== '' ? { description: rec.description } : {}),
      })
    }
  }
  return { version: 1, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(), scopes }
}

/** Write the workspace-level `scopes.json`. */
export async function writeScopesDoc(dataDir: string, scopes: ScopeRecord[]): Promise<void> {
  const doc: ScopesDoc = {
    version: 1,
    updatedAt: new Date().toISOString(),
    scopes: [...scopes].sort((a, b) => (a.folder ?? '').localeCompare(b.folder ?? '') || a.path.localeCompare(b.path)),
  }
  await writeJsonAtomic(join(dataDir, 'scopes.json'), doc)
}

/** Create an empty `scopes.json` only when no index exists yet. */
export async function ensureScopesDoc(dataDir: string): Promise<void> {
  try {
    await stat(join(dataDir, 'scopes.json'))
  } catch {
    await writeScopesDoc(dataDir, [])
  }
}

/**
 * Update one folder's scope entries after a scan. Confirmed boundaries replace
 * that folder's old entries; old entries under unreadable directories survive
 * with their original generation/verifiedAt.
 */
export async function recordFolderScopes(
  dataDir: string,
  folder: string,
  scopes: readonly ScopeBoundary[],
  unreadableDirs: readonly string[],
  verifiedAt: string,
  scanGeneration: number,
): Promise<ScopesDoc> {
  const doc = await readScopesDoc(dataDir)
  const folderKey = normalizeComparePath(folder)
  const sameFolder = (rec: ScopeRecord): boolean => normalizeComparePath(rec.folder ?? '') === folderKey
  const confirmed = new Set(scopes.map((scope) => scope.path))
  const retained = doc.scopes.filter((rec) =>
    sameFolder(rec) &&
    !confirmed.has(rec.path) &&
    unreadableDirs.some((dir) => rec.path === dir || rec.path.startsWith(`${dir}/`)))
  const next: ScopeRecord[] = [
    ...doc.scopes.filter((rec) => !sameFolder(rec)),
    ...retained,
    ...scopes.map((scope) => ({
      path: scope.path,
      marker: scope.marker,
      verifiedAt,
      scanGeneration,
      folder,
    })),
  ]
  await writeScopesDoc(dataDir, next)
  return { version: 1, updatedAt: new Date().toISOString(), scopes: next }
}

/** Write the workspace-level `workspace.json` snapshot. */
export async function writeWorkspaceDoc(dataDir: string, info: WorkspaceMemoryInfo): Promise<void> {
  const doc: WorkspaceDoc = {
    version: 1,
    workspaceId: info.id,
    title: info.title,
    mainDirectory: info.mainDirectory,
    folders: info.folders,
    updatedAt: new Date().toISOString(),
  }
  await writeJsonAtomic(join(dataDir, 'workspace.json'), doc)
}

/** Read the workspace-level `workspace.json` snapshot. */
export async function readWorkspaceDoc(dataDir: string): Promise<WorkspaceDoc | null> {
  const raw = await readJson<Record<string, unknown> | null>(join(dataDir, 'workspace.json'), null)
  if (raw === null || typeof raw !== 'object') return null
  if (typeof raw.workspaceId !== 'string' || raw.workspaceId === '') return null
  return {
    version: 1,
    workspaceId: raw.workspaceId,
    title: typeof raw.title === 'string' ? raw.title : raw.workspaceId,
    mainDirectory: typeof raw.mainDirectory === 'string' ? raw.mainDirectory : '',
    folders: Array.isArray(raw.folders) ? raw.folders.filter((f): f is string => typeof f === 'string') : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
  }
}
