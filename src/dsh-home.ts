/**
 * DeepSeek Harness home path helpers.
 *
 * Mirrors the conventions of `@deepseek-ai/dsh-home-paths` without taking a
 * runtime dependency on it: `$DSH_HOME` (or `~/.dsh`) is the single user-data
 * root, and new files live under a category directory (`data`, `state`,
 * `cache`, ...) + owner directory.
 *
 * @module dsh-openwolf/dsh-home
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Default DeepSeek Harness home directory name under the OS home. */
export const DSH_HOME_DIR_NAME = '.dsh'

/** Environment variable that overrides the default DeepSeek Harness home. */
export const DSH_HOME_ENV = 'DSH_HOME'

/** Category directories under the Harness home. */
export type DshHomeCategory = 'config' | 'data' | 'state' | 'cache' | 'backup'

/** Expand a supported `~` prefix against the OS home. */
export function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * Resolve the DeepSeek Harness home: an explicit override wins, then
 * `$DSH_HOME` (when non-blank), then `~/.dsh`.
 */
export function resolveDshHome(
  configured?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const fromEnv = env[DSH_HOME_ENV]
  const selected = configured
    ?? (fromEnv !== undefined && fromEnv.trim().length > 0 ? fromEnv : join(homedir(), DSH_HOME_DIR_NAME))
  return resolve(expandHomePath(selected))
}

/** Join path segments onto one category directory of the Harness home. */
export function dshPath(category: DshHomeCategory, ...segments: string[]): string {
  return join(resolveDshHome(), category, ...segments)
}
