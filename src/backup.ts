/**
 * Timestamped `.dshwolf/` backups for the `dshwolf` CLI: `backupBrain` copies a
 * brain into `<dir>/.dshwolf-backups/<timestamp>/`, `listBackups` lists the
 * available tags, and `restoreBrain` rolls a brain back to one of them.
 *
 * @module dsh-openwolf/backup
 */

import { mkdir, readdir, cp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Copy one brain directory into its timestamped backup root. */
async function backupTo(dir: string, brainDir: string, backupsDir: string): Promise<string> {
  const src = join(dir, brainDir)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(dir, backupsDir, stamp)
  await mkdir(dest, { recursive: true })
  await cp(src, dest, { recursive: true })
  return dest
}

/** Back up a brain to `<dir>/.dshwolf-backups/<timestamp>/`. */
export async function backupBrain(dir: string, brainDir = '.dshwolf'): Promise<string> {
  return backupTo(dir, brainDir, '.dshwolf-backups')
}

/** Back up the OpenWolf brain to `<dir>/.wolf-backups/<timestamp>/`. */
export async function backupWolf(dir: string): Promise<string> {
  return backupTo(dir, '.wolf', '.wolf-backups')
}

/** List timestamped backups (newest first). */
export async function listBackups(dir: string): Promise<string[]> {
  const root = join(dir, '.dshwolf-backups')
  try {
    const entries = await readdir(root)
    const dirs = []
    for (const e of entries) {
      try {
        if ((await stat(join(root, e))).isDirectory()) dirs.push(e)
      } catch {
        // skip
      }
    }
    return dirs.sort().reverse()
  } catch {
    return []
  }
}

/** Restore a brain from a backup tag (or the newest when omitted). */
export async function restoreBrain(dir: string, tag?: string, brainDir = '.dshwolf'): Promise<string> {
  const backups = await listBackups(dir)
  if (backups.length === 0) throw new Error('no backups found')
  const chosen = tag ?? backups[0]!
  if (!backups.includes(chosen)) throw new Error(`backup not found: ${chosen}`)
  const src = join(dir, '.dshwolf-backups', chosen)
  const dest = join(dir, brainDir)
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  await cp(src, dest, { recursive: true })
  return `${dest} (restored from ${chosen})`
}
