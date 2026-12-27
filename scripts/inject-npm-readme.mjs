#!/usr/bin/env node
/**
 * Publish helper for the npm README split:
 *   - GitHub default  : README.md      (Chinese)
 *   - npm page README : README-en.md   (English)
 *
 * npm renders the README file at the package root, so the package.json
 * gets no non-standard `readme` field. Instead this script swaps the files
 * around the publish:
 *   inject  : stash the Chinese README.md and README-en.md under .tmp/, then
 *             put the English README in place as README.md
 *   restore : put both original files back
 *
 * Wired as `prepublishOnly` (inject) and `postpublish` (restore), so the
 * published tarball carries a standard English README.md and the working
 * tree stays clean afterwards. Injection is idempotent.
 */
import { existsSync, mkdirSync, copyFileSync, renameSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const readmePath = join(root, 'README.md')
const englishPath = join(root, 'README-en.md')
const backupDir = join(root, '.tmp', 'npm-readme-backup')
const zhBackup = join(backupDir, 'README.md')
const enBackup = join(backupDir, 'README-en.md')

const mode = process.argv[2] ?? 'inject'

function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

if (mode === 'inject') {
  if (!existsSync(englishPath) && !existsSync(enBackup)) {
    fail('README-en.md is missing — cannot build the npm README')
  }
  if (!existsSync(backupDir) && !existsSync(readmePath)) {
    fail('README.md is missing — run inject from a clean tree')
  }
  mkdirSync(backupDir, { recursive: true })
  // First run only: stash the originals. A later run (e.g. the CI sanity
  // step followed by npm publish) finds them in .tmp/ and just re-copies.
  if (!existsSync(zhBackup)) {
    if (!existsSync(readmePath)) {
      fail('README.md is missing — cannot stash it')
    }
    renameSync(readmePath, zhBackup)
  }
  if (!existsSync(enBackup)) {
    renameSync(englishPath, enBackup)
  }
  copyFileSync(enBackup, readmePath)
  console.log('✓ README.md is now the English README (README-en.md) for publish')
} else if (mode === 'restore') {
  if (existsSync(zhBackup)) {
    copyFileSync(zhBackup, readmePath)
  }
  if (existsSync(enBackup)) {
    copyFileSync(enBackup, englishPath)
  }
  if (existsSync(backupDir)) {
    rmSync(backupDir, { recursive: true, force: true })
    console.log('✓ README.md / README-en.md restored')
  } else {
    console.log('no publish backup found — nothing to restore')
  }
} else {
  fail(`unknown mode: ${mode}`)
}
