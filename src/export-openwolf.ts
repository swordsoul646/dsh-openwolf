/**
 * `dshwolf export-openwolf` — static write-back of settled memory from the
 * dsh-openwolf brain (`.dshwolf/`) into an OpenWolf brain (`.wolf/`).
 *
 * Only three files are written: `cerebrum.md`, `buglog.json`, and `STATUS.md`.
 * The merge is additive and idempotent: existing OpenWolf entries are preserved,
 * only missing entries are appended. When `.wolf/` (or a given file) does not
 * exist it is created, so one command covers both generation and merging. No
 * model is involved.
 *
 * Before the first write to an existing `.wolf/`, the whole brain is copied to
 * `.wolf-backups/<timestamp>/`. When `.wolf/OPENWOLF.md` exists, a marker block
 * pointing at `.dshwolf/` is upserted into it (never created from scratch).
 *
 * @module dsh-openwolf/export-openwolf
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { backupWolf } from './backup.ts'
import { bugKey, normalizeEntry, renderSections, splitSections } from './import-openwolf.ts'

/** STATUS.md write policy. */
export type ExportStatusPolicy = 'auto' | 'keep' | 'overwrite'

export interface ExportOpenWolfOptions {
  /** Preview the merge without writing anything. */
  dryRun?: boolean
  /** Back up `.wolf/` to `.wolf-backups/<timestamp>/` before the first write (default true). */
  backup?: boolean
  /** STATUS.md policy: auto (newer source wins) | keep | overwrite. */
  status?: ExportStatusPolicy
}

export interface ExportReport {
  source: string
  target: string
  /** True when the `.dshwolf/` source brain exists. */
  found: boolean
  dryRun: boolean
  backup: string | null
  cerebrum: { sections: number; entries: number; created: boolean }
  bugs: { added: number; skipped: number; created: boolean }
  status: { action: 'created' | 'overwritten' | 'kept' | 'missing'; note?: string }
  marker: 'added' | 'updated' | 'present' | 'absent'
  /** Workspace-relative files written (or that would change in dry-run). */
  changed: string[]
}

export const MARKER_START = '<!-- dsh-openwolf:start -->'
export const MARKER_END = '<!-- dsh-openwolf:end -->'

const MARKER_BLOCK = [
  MARKER_START,
  '## Shared memory with dsh-openwolf (DeepSeek Harness)',
  '',
  'This workspace also has a `.dshwolf/` brain for DeepSeek Harness sessions.',
  '`cerebrum.md`, `buglog.json`, and `STATUS.md` are written back into `.wolf/` by',
  '`dshwolf export-openwolf`; other `.wolf/` files are not synced. Changes made',
  'here can be pulled into `.dshwolf/` with `dshwolf import-openwolf`.',
  'Do not remove this block.',
  MARKER_END,
].join('\n')

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return ''
  }
}

async function readJSON<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Atomic write (tmp + rename). */
async function atomicWrite(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, path)
}

/** Insert or refresh the managed block in `.wolf/OPENWOLF.md`. */
export function upsertMarker(text: string): { text: string; state: 'added' | 'updated' | 'present' } {
  const start = text.indexOf(MARKER_START)
  const end = text.indexOf(MARKER_END)
  if (start >= 0 && end > start) {
    const existing = text.slice(start, end + MARKER_END.length)
    if (existing === MARKER_BLOCK) return { text, state: 'present' }
    const next = `${text.slice(0, start)}${MARKER_BLOCK}${text.slice(end + MARKER_END.length)}`
    return { text: next.endsWith('\n') ? next : `${next}\n`, state: 'updated' }
  }
  const body = text.replace(/\s+$/, '')
  return { text: `${body}\n\n${MARKER_BLOCK}\n`, state: 'added' }
}

/** Write settled .dshwolf memory into .wolf/ (generate or merge). */
export async function exportOpenWolf(root: string, options: ExportOpenWolfOptions = {}): Promise<ExportReport> {
  const source = join(root, '.dshwolf')
  const target = join(root, '.wolf')
  const dryRun = options.dryRun === true
  const report: ExportReport = {
    source, target, found: false, dryRun, backup: null,
    cerebrum: { sections: 0, entries: 0, created: false },
    bugs: { added: 0, skipped: 0, created: false },
    status: { action: 'missing' },
    marker: 'absent',
    changed: [],
  }
  let sourceIsDir = false
  try {
    sourceIsDir = (await stat(source)).isDirectory()
  } catch {
    sourceIsDir = false
  }
  if (!sourceIsDir) return report
  report.found = true
  let targetIsDir = false
  try {
    targetIsDir = (await stat(target)).isDirectory()
  } catch {
    targetIsDir = false
  }
  const statusPolicy = options.status ?? 'auto'

  // ── cerebrum.md: section-aware, entry-level append ────────────────────
  let cerebrumText: string | null = null
  const srcCerebrum = await readText(join(source, 'cerebrum.md'))
  if (srcCerebrum.trim() !== '') {
    const targetCerebrum = await readText(join(target, 'cerebrum.md'))
    const srcDoc = splitSections(srcCerebrum)
    if (targetCerebrum.trim() === '') {
      cerebrumText = srcCerebrum.endsWith('\n') ? srcCerebrum : `${srcCerebrum}\n`
      report.cerebrum.created = true
      report.cerebrum.sections = srcDoc.sections.filter((s) => s.lines.some((l) => l.trim() !== '')).length
      report.cerebrum.entries = srcDoc.sections.reduce((n, s) => n + s.lines.filter((l) => l.trim() !== '').length, 0)
      report.changed.push('cerebrum.md')
    } else {
      const tgtDoc = splitSections(targetCerebrum)
      let entries = 0
      for (const section of srcDoc.sections) {
        const srcLines = section.lines.filter((l) => l.trim() !== '')
        if (srcLines.length === 0) continue
        const existing = tgtDoc.sections.find((s) => s.heading === section.heading)
        if (existing === undefined) {
          tgtDoc.sections.push({ heading: section.heading, lines: srcLines })
          entries += srcLines.length
          continue
        }
        const known = new Set(existing.lines.map((l) => normalizeEntry(l)))
        const fresh = srcLines.filter((l) => !known.has(normalizeEntry(l)))
        if (fresh.length > 0) {
          const idx = tgtDoc.sections.indexOf(existing)
          const block = tgtDoc.sections[idx]
          if (block !== undefined) {
            const blank = block.lines.findIndex((l) => l.trim() === '')
            const at = blank === -1 ? block.lines.length : blank + 1
            block.lines.splice(at, 0, ...fresh)
            entries += fresh.length
          }
        }
      }
      if (entries > 0) {
        cerebrumText = renderSections(tgtDoc.preamble, tgtDoc.sections)
        report.cerebrum.entries = entries
        report.cerebrum.sections = srcDoc.sections.filter((s) => s.lines.some((l) => l.trim() !== '')).length
        report.changed.push('cerebrum.md')
      }
    }
  }

  // ── buglog.json: record-level append by error_message + file ──────────
  let buglogText: string | null = null
  const srcLog = await readJSON<{ version?: number; bugs?: unknown[] }>(join(source, 'buglog.json'), {})
  const srcBugs = Array.isArray(srcLog.bugs)
    ? srcLog.bugs.filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
    : []
  if (srcBugs.length > 0) {
    const hadTarget = (await readText(join(target, 'buglog.json'))).trim() !== ''
    const tgtLog = await readJSON<{ version?: number; bugs?: unknown[] }>(join(target, 'buglog.json'), { version: 1, bugs: [] })
    const tgtBugs = Array.isArray(tgtLog.bugs)
      ? tgtLog.bugs.filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
      : []
    const known = new Set(tgtBugs.map((b) => bugKey(
      String(b.error_message ?? b.summary ?? '').trim(),
      typeof b.file === 'string' ? b.file : undefined,
    )))
    const fresh: Record<string, unknown>[] = []
    for (const raw of srcBugs) {
      const errorMessage = String(raw.error_message ?? raw.summary ?? '').trim()
      const fix = String(raw.fix ?? '').trim()
      const file = typeof raw.file === 'string' ? raw.file : undefined
      if (errorMessage === '' && fix === '') {
        report.bugs.skipped++
        continue
      }
      const key = bugKey(errorMessage, file)
      if (known.has(key)) {
        report.bugs.skipped++
        continue
      }
      known.add(key)
      fresh.push({ ...raw })
    }
    if (fresh.length > 0) {
      buglogText = `${JSON.stringify({ ...tgtLog, version: tgtLog.version ?? srcLog.version ?? 1, bugs: [...tgtBugs, ...fresh] }, null, 2)}\n`
      report.bugs.added = fresh.length
      report.bugs.created = !hadTarget
      report.changed.push('buglog.json')
    }
  }

  // ── STATUS.md: create, overwrite, or keep by policy / mtime ───────────
  let statusText: string | null = null
  const srcStatus = await readText(join(source, 'STATUS.md'))
  if (srcStatus.trim() === '') {
    report.status = { action: 'missing' }
  } else if (statusPolicy === 'keep') {
    report.status = { action: 'kept', note: '--status=keep' }
  } else {
    const targetStatus = await readText(join(target, 'STATUS.md'))
    const normalized = srcStatus.endsWith('\n') ? srcStatus : `${srcStatus}\n`
    if (targetStatus.trim() === '') {
      statusText = normalized
      report.status = { action: 'created' }
    } else if (statusPolicy === 'overwrite') {
      statusText = normalized
      report.status = { action: 'overwritten', note: '--status=overwrite' }
    } else {
      let srcMtime = 0
      let tgtMtime = 0
      try { srcMtime = (await stat(join(source, 'STATUS.md'))).mtimeMs } catch { srcMtime = 0 }
      try { tgtMtime = (await stat(join(target, 'STATUS.md'))).mtimeMs } catch { tgtMtime = 0 }
      if (srcMtime > tgtMtime) {
        statusText = normalized
        report.status = { action: 'overwritten', note: 'source STATUS.md is newer' }
      } else {
        report.status = { action: 'kept', note: 'target STATUS.md is newer or equal (use --status=overwrite)' }
      }
    }
    if (statusText !== null) report.changed.push('STATUS.md')
  }

  // ── marker in an existing .wolf/OPENWOLF.md ───────────────────────────
  let openwolfText: string | null = null
  const openwolfPath = join(target, 'OPENWOLF.md')
  const currentOpenwolf = await readText(openwolfPath)
  if (currentOpenwolf.trim() !== '') {
    const updated = upsertMarker(currentOpenwolf)
    report.marker = updated.state
    if (updated.state !== 'present') {
      openwolfText = updated.text
      report.changed.push('OPENWOLF.md')
    }
  }

  // ── apply ─────────────────────────────────────────────────────────────
  const willChange = cerebrumText !== null || buglogText !== null || statusText !== null || openwolfText !== null
  if (!dryRun && willChange) {
    if (targetIsDir && options.backup !== false) {
      try {
        report.backup = await backupWolf(root)
      } catch {
        report.backup = null
      }
    }
    await mkdir(target, { recursive: true })
    if (cerebrumText !== null) await atomicWrite(join(target, 'cerebrum.md'), cerebrumText)
    if (buglogText !== null) await atomicWrite(join(target, 'buglog.json'), buglogText)
    if (statusText !== null) await atomicWrite(join(target, 'STATUS.md'), statusText)
    if (openwolfText !== null) await atomicWrite(openwolfPath, openwolfText)
  }
  return report
}
