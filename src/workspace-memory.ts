/**
 * Workspace-level total memory: resolution helpers and the DSH-home locations
 * for a multi-folder workspace.
 *
 * A single-folder workspace keeps everything inside its folder `.dshwolf/`;
 * this module only describes the extra workspace-level layer that exists when
 * a DSH workspace environment exposes two or more directories (or when
 * `workspaceMemory: 'always'` is configured).
 *
 * @module dsh-openwolf/workspace-memory
 */

import { dshPath } from './dsh-home.ts'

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
