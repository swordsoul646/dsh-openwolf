/**
 * Per-workspace activation for dsh-openwolf.
 *
 * The plugin is installed once per profile, but every user message and every
 * tool call names its own workspace root (the agent session's `cwd`). These
 * helpers decide whether the plugin operates in that workspace: a global
 * master switch plus an `all` / `only` / `except` scope over a path list.
 */

import { homedir } from 'node:os'
import { resolve } from 'node:path'

/** How the `workspaces` list is interpreted. */
export type WorkspaceMode = 'all' | 'only' | 'except'

/** The plugin-side inputs that decide whether a workspace is in scope. */
export interface WorkspaceScope {
  /** Global master switch; false disables every workspace. */
  enabled: boolean
  /** `all` enables every workspace; `only` enables listed ones; `except` disables listed ones. */
  mode: WorkspaceMode
  /** Workspace root paths, one per entry (`~` and surrounding quotes are accepted). */
  workspaces: readonly string[]
  /**
   * DSH workspace ids selected for `only`/`except`. When non-empty and the
   * current session resolves to a workspace id, the id list wins; otherwise
   * matching falls back to the legacy path list.
   */
  workspaceIds?: readonly string[]
}

/**
 * Normalize a workspace path for comparison: expand `~`, resolve relative
 * segments against the process cwd, unify separators, and strip trailing
 * slashes. Windows paths compare case-insensitively.
 *
 * @param input - a path typed in the settings panel or taken from a session.
 * @param platform - platform the paths are compared on (defaults to the host).
 * @param home - home directory used for `~` expansion.
 * @returns the normalized path, or an empty string for a blank entry.
 */
export function normalizeWorkspacePath(
  input: string,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  let p = input.trim()
  // Pasting a path from Explorer or a shell often brings the quotes along.
  if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
    p = p.slice(1, -1).trim()
  }
  if (p === '') return ''
  if (p === '~') p = home
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = `${home}/${p.slice(2)}`
  p = resolve(p).replace(/\\/g, '/')
  if (p.length > 1) p = p.replace(/\/+$/, '')
  if (p === '') p = '/'
  return platform === 'win32' ? p.toLowerCase() : p
}

/**
 * Whether dsh-openwolf should operate in the given workspace root.
 *
 * @param root - the workspace root (the agent session's cwd).
 * @param scope - the current global switch and workspace list mode.
 * @param platform - platform the paths are compared on.
 * @param home - home directory used for `~` expansion.
 * @param workspaceId - DSH workspace id for the current session, when known.
 * @returns true when the workspace is in scope.
 */
export function isWorkspaceEnabled(
  root: string,
  scope: WorkspaceScope,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  workspaceId?: string,
): boolean {
  if (!scope.enabled) return false
  if (scope.mode === 'all') return true
  const ids = (scope.workspaceIds ?? []).map((entry) => entry.trim()).filter((entry) => entry !== '')
  let hit: boolean
  if (ids.length > 0 && workspaceId !== undefined && workspaceId !== '') {
    hit = ids.includes(workspaceId)
  } else {
    const target = normalizeWorkspacePath(root, platform, home)
    const listed = scope.workspaces
      .map((entry) => normalizeWorkspacePath(entry, platform, home))
      .filter((entry) => entry !== '')
    hit = target !== '' && listed.includes(target)
  }
  return scope.mode === 'only' ? hit : !hit
}
