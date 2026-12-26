/**
 * Session digest construction: the budget-capped, priority-ordered context
 * injected when a session starts (and re-injected after compaction). This is
 * the DSH-native equivalent of the reference implementation's SessionStart
 * digest — same behavior contract, independent implementation.
 *
 * OpenWolf 2.4 progressive disclosure: the digest is a compact index of live
 * state files (one line each), the top 3 Do-Not-Repeat rules verbatim, and the
 * STATUS next-phase when genuinely filled in. Files whose frontmatter says
 * `always: true` still contribute content, budget-capped.
 *
 * @module dsh-openwolf/digest
 */

import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { estimateTokens, cerebrumSizeStatus, type WolfBrain } from './brain.ts'
import type { MemoryWriteMode } from './memory-policy.ts'

const execFileAsync = promisify(execFile)

/**
 * Return the block that begins at the first row matching the heading pattern.
 * The block stops before the next level-two heading or horizontal rule.
 */
export function extractSection(markdown: string, headingPattern: RegExp): string {
  const rows = markdown.split(/\r?\n/)
  const index = rows.findIndex((row) => headingPattern.test(row))
  if (index < 0) return ''
  const heading = rows[index] ?? ''
  const tail = rows.slice(index + 1)
  const boundary = tail.findIndex((row) => row.startsWith('## ') || /^---\s*$/.test(row))
  const body = boundary < 0 ? tail : tail.slice(0, boundary)
  return [heading, ...body].join('\n').trim()
}

/** Parsed frontmatter: simple `key: value` scalars followed by the body. */
export interface Frontmatter {
  meta: Record<string, string | boolean | number>
  body: string
}

/** Parse an optional YAML-like frontmatter block from a markdown state file. */
export function parseFrontmatter(markdown: string): Frontmatter {
  const lines = markdown.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return { meta: {}, body: markdown }
  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      end = i
      break
    }
  }
  if (end === -1) return { meta: {}, body: markdown }
  const meta: Record<string, string | boolean | number> = {}
  for (const line of lines.slice(1, end)) {
    const match = line.trim().match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (match === null) continue
    const key = match[1] ?? ''
    const raw = (match[2] ?? '').trim().replace(/^['"]|['"]$/g, '')
    meta[key] = raw === 'true' ? true : raw === 'false' ? false : /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : raw
  }
  return { meta, body: lines.slice(end + 1).join('\n').replace(/^\r?\n/, '') }
}

/**
 * Top Do-Not-Repeat bullets (most recent first), after stripping frontmatter.
 * `WolfBrain.appendCerebrum` prepends new entries to the section, so the
 * newest rules are the first bullets, not the last.
 */
export function extractTopRules(markdown: string, max = 3): string[] {
  const dnr = extractSection(parseFrontmatter(markdown).body, /^## Do-Not-Repeat/)
  if (dnr === '') return []
  return dnr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- ') || line.startsWith('* '))
    .slice(0, max)
}

const STATE_FILE_DESCRIPTIONS: Record<string, string> = {
  'STATUS.md': 'current status and next phase',
  'cerebrum.md': 'learned preferences and Do-Not-Repeat rules',
  'memory.md': 'chronological action log',
  'buglog.json': 'known bugs and fixes',
  'anatomy.md': 'project code index',
  'OPENWOLF.md': 'operating protocol',
}

function formatStateSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
}

function formatStateAge(mtimeMs: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - mtimeMs) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

function isFilledStatus(section: string): boolean {
  const body = section.split(/\r?\n/).slice(1).join('\n').trim()
  if (body === '') return false
  if (/^_.*_$/s.test(body)) return false
  if (/Describe the next phase here/i.test(body)) return false
  return !/^(todo|tbd|placeholder)$/i.test(body)
}

/** TTL cache for git HEAD lookups (each spawn costs ~50-100ms; keep them rare). */
const HEAD_TTL_MS = 30_000
const headCache = new Map<string, { head: string | null; at: number }>()

/** Latest git HEAD for a workspace (cached 30s), or null when not a git repo. */
export async function currentGitHead(root: string): Promise<string | null> {
  const cached = headCache.get(root)
  if (cached !== undefined && Date.now() - cached.at < HEAD_TTL_MS) {
    return cached.head
  }
  let head: string | null = null
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      timeout: 2000,
      windowsHide: true,
    })
    head = stdout.trim()
  } catch {
    head = null
  }
  headCache.set(root, { head, at: Date.now() })
  return head
}

/** Why the anatomy scan state is stale, or null when fresh. */
export async function anatomyStaleReason(brain: WolfBrain, rescanIntervalHours: number): Promise<string | null> {
  const state = await brain.readScanState()
  if (state.last_scanned === undefined) return null
  const head = await currentGitHead(brain.root)
  if (state.git_head !== undefined && head !== null && state.git_head !== head) {
    return 'git HEAD moved since last scan'
  }
  const ageHours = (Date.now() - new Date(state.last_scanned).getTime()) / 3_600_000
  if (ageHours > rescanIntervalHours) {
    return `last scanned ${Math.floor(ageHours)}h ago`
  }
  return null
}

/** A text→tokens estimator (char-ratio default; tokenMeter for better accuracy). */
export type TokenEstimator = (text: string) => number

const charRatioEstimator: TokenEstimator = (text) => estimateTokens(text, 'prose')

/** Default extra cap for the STATUS next-phase section inside the digest (tokens). */
export const DEFAULT_STATUS_DIGEST_BUDGET_TOKENS = 600

/** Build the budget-capped progressive-disclosure session digest. */
export async function buildSessionDigest(
  brain: WolfBrain,
  budget: number,
  estimate: TokenEstimator = charRatioEstimator,
  memoryWriteMode: MemoryWriteMode = 'auto',
  statusBudget: number = DEFAULT_STATUS_DIGEST_BUDGET_TOKENS,
  cerebrumBudget?: number,
): Promise<string> {
  const parts: string[] = []
  let used = 0
  const tryAdd = (text: string): void => {
    if (text === '') return
    const cost = estimate(text)
    if (used + cost > budget) return
    parts.push(text)
    used += cost
  }
  const addTruncated = (text: string): void => {
    if (text === '') return
    const remaining = budget - used
    if (remaining <= 0) return
    if (estimate(text) <= remaining) {
      parts.push(text)
      used += estimate(text)
      return
    }
    let lo = 0
    let hi = text.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (estimate(text.slice(0, mid)) <= remaining) lo = mid
      else hi = mid - 1
    }
    if (lo > 0) {
      const slice = `${text.slice(0, lo).trimEnd()}\n…`
      if (estimate(slice) <= remaining) {
        parts.push(slice)
        used += estimate(slice)
      }
    }
  }
  /** Add text, truncating it (with an ellipsis) to at most `limit` tokens. */
  const addTruncatedTo = (text: string, limit: number): void => {
    if (text === '' || limit <= 0) return
    const cost = estimate(text)
    if (cost <= limit) {
      parts.push(text)
      used += cost
      return
    }
    let lo = 0
    let hi = text.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = `${text.slice(0, mid).trimEnd()}\n…`
      if (estimate(candidate) <= limit) lo = mid
      else hi = mid - 1
    }
    if (lo > 0) {
      const slice = `${text.slice(0, lo).trimEnd()}\n…`
      if (estimate(slice) <= limit) {
        parts.push(slice)
        used += estimate(slice)
      }
    }
  }

  const now = Date.now()
  const scanState = await brain.readScanState()
  const buglog = await brain.readBuglog()
  const stateFiles = await Promise.all(['STATUS.md', 'cerebrum.md', 'memory.md', 'buglog.json', 'anatomy.md', 'OPENWOLF.md'].map(async (file) => {
    try {
      const [text, st] = await Promise.all([readFile(join(brain.dir, file), 'utf8'), stat(join(brain.dir, file))])
      return { file, text, size: st.size, mtimeMs: st.mtimeMs }
    } catch {
      return null
    }
  }))

  const indexLines: string[] = []
  const alwaysFiles: Array<{ file: string; body: string }> = []
  for (const state of stateFiles) {
    if (state === null) continue
    const fm = state.file.endsWith('.md') ? parseFrontmatter(state.text) : { meta: {}, body: state.text }
    const description = typeof fm.meta.description === 'string' && fm.meta.description !== ''
      ? fm.meta.description
      : STATE_FILE_DESCRIPTIONS[state.file] ?? ''
    const extra = state.file === 'buglog.json' && buglog.bugs.length > 0 ? ` · ${buglog.bugs.length} records` : ''
    indexLines.push(`- \`.dshwolf/${state.file}\` — ${description}${extra} (${formatStateSize(state.size)}, updated ${formatStateAge(state.mtimeMs, now)})`)
    if (fm.meta.always === true && fm.body.trim() !== '' && state.file !== 'OPENWOLF.md') {
      alwaysFiles.push({ file: state.file, body: fm.body.trim() })
    }
  }
  if ((scanState.total_files ?? 0) > 0 && !stateFiles.some((s) => s?.file === 'anatomy.md')) {
    indexLines.push(`- \`.dshwolf/anatomy.md\` — project code index · ${scanState.total_files} files (not rendered yet)`)
  }
  if (indexLines.length > 0) {
    tryAdd(`## Project memory (read on demand)\n${indexLines.join('\n')}`)
  }

  // Non-LLM memory-pressure check: when cerebrum.md exceeds its configured
  // state budget, remind the model to tell the user to compress it. Nothing is
  // trimmed or rewritten here; this is only a local size check.
  const cerebrumState = stateFiles.find((s) => s?.file === 'cerebrum.md')
  if (cerebrumState !== undefined && cerebrumState !== null) {
    const budget = cerebrumBudget !== undefined && cerebrumBudget > 0
      ? cerebrumBudget
      : await brain.stateBudgetTokens('cerebrum.md')
    const size = cerebrumSizeStatus(cerebrumState.text, budget)
    if (size.overBudget) {
      tryAdd(`## Memory pressure\n⚠ .dshwolf/cerebrum.md is ~${size.tokens} tokens (budget ${size.budget}); tell the user to compress it (merge duplicate/outdated entries).`)
    }
  }

  // The operating protocol is injected directly from the workspace file. The
  // trust boundary is the user's per-workspace enablement in the plugin
  // settings (workspace-scope.ts): an enabled workspace runs the full plugin,
  // an out-of-scope workspace runs nothing. No OS-level protected-store/ACL
  // gate is used — those are unavailable on Windows and would silently disable
  // injection.
  const protocolState = stateFiles.find((s) => s?.file === 'OPENWOLF.md')
  if (protocolState !== undefined && protocolState !== null) {
    const protocol = parseFrontmatter(protocolState.text).body.trim()
    if (protocol !== '') addTruncated(`<openwolf-protocol>\n${protocol}\n</openwolf-protocol>`)
  }

  // In manual mode the operating protocol still mentions the write tools;
  // tell the model not to call them so it does not burn turns on refusals.
  if (memoryWriteMode === 'manual') {
    addTruncated(
      '## Memory writes are manual\n'
      + 'Do not call wolf_learn or wolf_bug to write memory; the user records memory explicitly '
      + 'with `/wolf-cli memory add ...` / `/wolf-cli memory bug ...` or by editing `.dshwolf/`. '
      + 'Searching existing bugs with wolf_bug (no `error`) still works.',
    )
  }

  // STATUS next-phase only when someone actually filled it in.
  const statusState = stateFiles.find((s) => s?.file === 'STATUS.md')
  if (statusState !== undefined && statusState !== null) {
    const statusSection = extractSection(parseFrontmatter(statusState.text).body, /^## 🚀/)
    if (isFilledStatus(statusSection)) {
      // Give STATUS its own cap so it cannot crowd out the protocol or the
      // Do-Not-Repeat rules, and truncate instead of dropping the whole
      // section when it exceeds the remaining total budget.
      const statusLimit = statusBudget > 0 ? Math.min(statusBudget, budget - used) : budget - used
      addTruncatedTo(statusSection, statusLimit)
    }
  }

  // Top 3 Do-Not-Repeat rules, verbatim.
  if (cerebrumState !== undefined && cerebrumState !== null) {
    const rules = extractTopRules(cerebrumState.text, 3)
    if (rules.length > 0) {
      tryAdd(`## Do-Not-Repeat (top ${rules.length}, from .dshwolf/cerebrum.md)\n${rules.join('\n')}`)
    }
  }

  // Frontmatter `always: true` content is injected, budget-capped.
  for (const item of alwaysFiles) {
    addTruncated(`## ${item.file} (always: true)\n${item.body}`)
  }

  return parts.join('\n\n')
}

/** The session-start digest. Staleness is handled by wolf_scan; no banner is injected. */
export async function buildSessionDigestWithWarning(
  brain: WolfBrain,
  budget: number,
  rescanIntervalHours: number,
  estimate: TokenEstimator = charRatioEstimator,
  memoryWriteMode: MemoryWriteMode = 'auto',
  statusBudget: number = DEFAULT_STATUS_DIGEST_BUDGET_TOKENS,
  cerebrumBudget?: number,
): Promise<string> {
  void rescanIntervalHours
  return buildSessionDigest(brain, budget, estimate, memoryWriteMode, statusBudget, cerebrumBudget)
}
