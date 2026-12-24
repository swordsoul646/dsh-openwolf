/**
 * Bash-channel governance: family-aware output condensation and an
 * originals cache for DSH `tools/post-execute`.
 *
 * The module is pure except for {@link writeBashOutputCache} /
 * {@link governBashOutput}; no plugin hooks are registered here. Wire it in
 * `src/index.ts` from the `tools/post-execute` listener.
 *
 * Safety contract:
 * - `changed === true` means the caller may replace the tool's content with
 *   `text` (only when thresholds are met and the effective action is `on`).
 * - `changed === false` means the caller must keep the original content. If
 *   `text !== output`, the condensed preview is available for advisory use
 *   (`mode: 'suggest'` or a family action of `suggest`).
 * - A full-original pointer is emitted only when the caller passes
 *   `originalPath` after a successful cache write; `governBashOutput` enforces
 *   that ordering and reports `cache.saved === false` when the original was
 *   not persisted.
 *
 * Independent MIT implementation; the AGPL reference is used only as a
 * behavioral spec.
 *
 * @module dsh-openwolf/bash-governor
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  BASH_COMMAND_FAMILIES,
  parseBashCommand,
  type BashCommandFamily,
} from './bash-command.ts'

export {
  BASH_COMMAND_FAMILIES,
  classifyBashCommand,
  parseBashCommand,
  parseSimpleFileRead,
} from './bash-command.ts'
export type {
  BashCommandFamily,
  BashReadInfo,
  BashReadRange,
  ParsedBashCommand,
} from './bash-command.ts'

/** Global governor mode. */
export type BashGovernorMode = 'off' | 'suggest' | 'on'

/** Per-family action. `suggest` provides a preview but never replaces output. */
export type BashFamilyAction = 'off' | 'suggest' | 'on'

/**
 * Governor configuration. The plugin `Config` can mirror these fields
 * directly; {@link DEFAULT_BASH_GOVERNOR_CONFIG} holds the defaults.
 */
export interface BashGovernorConfig {
  /** `off` disables everything; `suggest` never replaces content. */
  mode: BashGovernorMode
  /** Minimum original size (~4 chars/token) before any condensation is considered. */
  thresholdTokens: number
  /** Minimum fraction of tokens that must be saved (default 0.30). */
  minSavingsRatio: number
  /** Per-family action overrides. */
  families: Record<BashCommandFamily, BashFamilyAction>
  /** Matches shown per file for grep-family output. */
  grepMatchesPerFile: number
  /** Files whose first matches are shown; the rest keep counts only. */
  grepMaxFiles: number
  /** Cap on one displayed grep match line. */
  grepMatchMaxChars: number
  /** Head lines kept by the generic/file-read window. */
  headLines: number
  /** Tail lines kept by the generic/file-read window. */
  tailLines: number
  /** Head characters kept when a line window cannot reduce long lines. */
  headChars: number
  /** Tail characters kept when a line window cannot reduce long lines. */
  tailChars: number
}

/**
 * Default per-family actions. Test and build output is advisory only by
 * default; explicitly set the family action to `on` to allow replacement.
 */
export const DEFAULT_BASH_FAMILY_ACTIONS: Readonly<Record<BashCommandFamily, BashFamilyAction>> = {
  'file-read': 'on',
  grep: 'on',
  'git-show': 'on',
  'git-diff': 'on',
  diff: 'on',
  git: 'on',
  test: 'suggest',
  build: 'suggest',
  generic: 'on',
}

/** Default governor configuration. Do not mutate; copy before adapting. */
export const DEFAULT_BASH_GOVERNOR_CONFIG: BashGovernorConfig = {
  mode: 'on',
  thresholdTokens: 2000,
  minSavingsRatio: 0.3,
  families: { ...DEFAULT_BASH_FAMILY_ACTIONS },
  grepMatchesPerFile: 3,
  grepMaxFiles: 50,
  grepMatchMaxChars: 400,
  headLines: 80,
  tailLines: 40,
  headChars: 4000,
  tailChars: 2000,
}

/** Options accepted by {@link condenseOutput}. All fields are optional. */
export interface CondenseOptions {
  mode?: BashGovernorMode
  thresholdTokens?: number
  minSavingsRatio?: number
  families?: Partial<Record<BashCommandFamily, BashFamilyAction>>
  grepMatchesPerFile?: number
  grepMaxFiles?: number
  grepMatchMaxChars?: number
  headLines?: number
  tailLines?: number
  headChars?: number
  tailChars?: number
  /**
   * Workspace-relative path of a saved original. Include it only after the
   * write succeeded; the footer then points the model at it. Omit it to state
   * factually that the original was not saved.
   */
  originalPath?: string
  /**
   * Which stream the output came from. `stderr` is never condensed. DSH's
   * combined tool results can use the default `stdout`; skip error results in
   * the integration instead of guessing.
   */
  stream?: 'stdout' | 'stderr' | 'combined'
}

/** Result of {@link condenseOutput}. */
export interface CondenseResult {
  /**
   * Model-readable text. Equals the original when no replacement is offered;
   * may still be a condensed preview when `changed` is false (suggest mode).
   */
  text: string
  /** Tokens saved by `text` versus the original, clamped at zero. */
  savedTokens: number
  family: BashCommandFamily
  /** True only when the caller may replace the tool content with `text`. */
  changed: boolean
  /** Estimated tokens of the original output (~4 chars/token). */
  originalTokens: number
}

/** Result of writing the full original under `.dshwolf/cache/bash/`. */
export type BashCacheWriteResult =
  | {
      saved: true
      /** Sanitized cache id used in the file name. */
      id: string
      /** Workspace-relative POSIX path, e.g. `.dshwolf/cache/bash/abc.log`. */
      path: string
      /** Native absolute path of the written file. */
      absolutePath: string
      bytes: number
    }
  | {
      saved: false
      id: string
      reason: string
    }

/** Options for {@link writeBashOutputCache}. */
export interface BashCacheWriteOptions {
  /** Brain directory name (default `.dshwolf`). Unsafe values fall back. */
  brainDir?: string
}

/** Options for {@link governBashOutput}. */
export interface GovernBashOptions extends CondenseOptions {
  /** Cache id; generated when omitted or sanitized to empty. */
  id?: string
  /** Brain directory name (default `.dshwolf`). */
  brainDir?: string
  /** Set to false to skip writing the original (default true). */
  saveOriginal?: boolean
}

/** Result of {@link governBashOutput}; `cache` reports what actually happened. */
export interface GovernBashResult extends CondenseResult {
  cache: BashCacheWriteResult
}

// ── option resolution ────────────────────────────────────────────────────

function clampInt(value: unknown, fallback: number, min: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.floor(value))
    : fallback
}

function clampRatio(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

function modeOf(value: unknown): BashGovernorMode | null {
  return value === 'off' || value === 'suggest' || value === 'on' ? value : null
}

function actionOf(value: unknown): BashFamilyAction | null {
  return value === 'off' || value === 'suggest' || value === 'on' ? value : null
}

function resolveConfig(options: CondenseOptions): BashGovernorConfig {
  const defaults = DEFAULT_BASH_GOVERNOR_CONFIG
  const families: Record<BashCommandFamily, BashFamilyAction> = { ...defaults.families }
  if (options.families !== undefined && typeof options.families === 'object' && options.families !== null) {
    for (const family of BASH_COMMAND_FAMILIES) {
      const action = actionOf(options.families[family])
      if (action !== null) families[family] = action
    }
  }
  return {
    mode: modeOf(options.mode) ?? defaults.mode,
    thresholdTokens: clampInt(options.thresholdTokens, defaults.thresholdTokens, 0),
    minSavingsRatio: clampRatio(options.minSavingsRatio, defaults.minSavingsRatio),
    families,
    grepMatchesPerFile: clampInt(options.grepMatchesPerFile, defaults.grepMatchesPerFile, 1),
    grepMaxFiles: clampInt(options.grepMaxFiles, defaults.grepMaxFiles, 1),
    grepMatchMaxChars: clampInt(options.grepMatchMaxChars, defaults.grepMatchMaxChars, 20),
    headLines: clampInt(options.headLines, defaults.headLines, 0),
    tailLines: clampInt(options.tailLines, defaults.tailLines, 0),
    headChars: clampInt(options.headChars, defaults.headChars, 0),
    tailChars: clampInt(options.tailChars, defaults.tailChars, 0),
  }
}

function effectiveAction(family: BashCommandFamily, config: BashGovernorConfig): BashFamilyAction {
  if (config.mode === 'off') return 'off'
  const action = config.families[family]
  if (config.mode === 'suggest' && action === 'on') return 'suggest'
  return action
}

/** Estimate tokens using the brain's mixed 4-chars/token default. */
function estimateTokens(text: string): number {
  if (text.length === 0) return 0
  return Math.max(1, Math.ceil(text.length / 4))
}

// ── text helpers ─────────────────────────────────────────────────────────

/** Truncate without leaving an unpaired UTF-16 surrogate. */
function safeHead(text: string, length: number): string {
  if (length >= text.length) return text
  let end = Math.max(0, length)
  if (end > 0) {
    const code = text.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end--
  }
  return text.slice(0, end)
}

/** Keep a suffix without starting on an unpaired low surrogate. */
function safeTail(text: string, length: number): string {
  if (length >= text.length) return text
  let start = text.length - Math.max(0, length)
  if (start < text.length) {
    const code = text.charCodeAt(start)
    if (code >= 0xdc00 && code <= 0xdfff) start++
  }
  return text.slice(start)
}

function clipText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  const head = safeHead(text, maxLength)
  return `${head}… (+${text.length - head.length} chars)`
}

// ── generic / file-read window ───────────────────────────────────────────

function lineWindow(output: string, headLines: number, tailLines: number): string | null {
  if (headLines + tailLines <= 0) return null
  const normalized = output.replace(/\r\n?/g, '\n')
  const endsWithNewline = normalized.endsWith('\n')
  const lines = normalized.split('\n')
  if (endsWithNewline) lines.pop()
  const total = lines.length
  if (total === 0) return null
  const head = Math.max(0, Math.min(headLines, total))
  const tail = Math.max(0, Math.min(tailLines, total - head))
  const omitted = total - head - tail
  if (omitted <= 0) return null
  const parts: string[] = []
  if (head > 0) parts.push(...lines.slice(0, head))
  parts.push(`… (${omitted} line${omitted === 1 ? '' : 's'} omitted: lines ${head + 1}-${total - tail} of ${total}) …`)
  if (tail > 0) parts.push(...lines.slice(total - tail))
  return parts.join('\n')
}

function charWindow(output: string, headChars: number, tailChars: number): string | null {
  if (headChars + tailChars <= 0) return null
  if (output.length <= headChars + tailChars) return null
  const head = safeHead(output, Math.min(headChars, output.length))
  const tail = safeTail(output, Math.min(tailChars, output.length))
  if (head.length + tail.length >= output.length) return null
  const omitted = output.length - head.length - tail.length
  const parts: string[] = []
  if (head !== '') parts.push(head)
  parts.push(`… (${omitted} character${omitted === 1 ? '' : 's'} omitted) …`)
  if (tail !== '') parts.push(tail)
  return parts.join('\n')
}

function condenseWindow(output: string, config: BashGovernorConfig): string | null {
  const candidates: string[] = []
  const lineBody = lineWindow(output, config.headLines, config.tailLines)
  if (lineBody !== null) candidates.push(lineBody)
  const charBody = charWindow(output, config.headChars, config.tailChars)
  if (charBody !== null) candidates.push(charBody)
  if (candidates.length === 0) return null
  candidates.sort((a, b) => estimateTokens(a) - estimateTokens(b))
  return candidates[0]!
}

// ── grep family ──────────────────────────────────────────────────────────

interface GrepEntry {
  line: number
  text: string
}

interface GrepGroup {
  file: string
  matches: GrepEntry[]
  order: number
}

function displayGrepFile(file: string): string {
  return file === '' ? '(single file)' : file
}

function parseGrepGroups(output: string): GrepGroup[] | null {
  const lines = output.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()

  const groups: GrepGroup[] = []
  const index = new Map<string, GrepGroup>()
  let matched = 0
  const add = (file: string, line: number, text: string): void => {
    let group = index.get(file)
    if (group === undefined) {
      group = { file, matches: [], order: groups.length }
      index.set(file, group)
      groups.push(group)
    }
    group.matches.push({ line, text })
  }

  // `path:line[:column]:text` (grep -n with several files, rg's default).
  for (const line of lines) {
    if (line === '') continue
    const match = /^(.+?):(\d+):(.*)$/.exec(line)
    if (match === null) continue
    add(match[1]!, Number(match[2]), match[3] ?? '')
    matched++
  }
  if (matched > 0) return groups

  // `--heading` form: a file name line, then `line:match` lines.
  let currentFile: string | null = null
  for (const line of lines) {
    if (line === '') continue
    const match = /^(\d+)[:\-](.*)$/.exec(line)
    if (match !== null) {
      if (currentFile !== null) {
        add(currentFile, Number(match[1]), match[2] ?? '')
        matched++
      }
      continue
    }
    currentFile = line.trim()
  }
  if (matched > 0) return groups

  // Single-file grep -n output: `line:match` (no path).
  for (const line of lines) {
    if (line === '') continue
    const match = /^(\d+)[:\-](.*)$/.exec(line)
    if (match === null) continue
    add('', Number(match[1]), match[2] ?? '')
    matched++
  }
  return matched > 0 ? groups : null
}

function condenseGrepOutput(output: string, config: BashGovernorConfig): string | null {
  const groups = parseGrepGroups(output)
  if (groups === null || groups.length === 0) return null
  const totalMatches = groups.reduce((sum, group) => sum + group.matches.length, 0)
  if (totalMatches === 0) return null
  const sorted = [...groups].sort(
    (a, b) => b.matches.length - a.matches.length || a.order - b.order,
  )
  const shown = sorted.slice(0, config.grepMaxFiles)
  const hidden = sorted.slice(config.grepMaxFiles)
  const fileWord = (count: number): string => `file${count === 1 ? '' : 's'}`
  const matchWord = (count: number): string => `match${count === 1 ? '' : 'es'}`

  const lines: string[] = []
  lines.push(
    `grep: ${totalMatches} ${matchWord(totalMatches)} in ${groups.length} ${fileWord(groups.length)}; ` +
    `showing up to ${config.grepMatchesPerFile} ${matchWord(config.grepMatchesPerFile)} for ${shown.length} ${fileWord(shown.length)}.`,
  )
  for (const group of shown) {
    lines.push(`${displayGrepFile(group.file)} (${group.matches.length} ${matchWord(group.matches.length)})`)
    const taken = group.matches.slice(0, config.grepMatchesPerFile)
    for (const match of taken) {
      lines.push(`  ${match.line}:${clipText(match.text, config.grepMatchMaxChars)}`)
    }
    const rest = group.matches.length - taken.length
    if (rest > 0) {
      lines.push(`  … ${rest} more ${matchWord(rest)} in this file`)
    }
  }
  if (hidden.length > 0) {
    const hiddenMatches = hidden.reduce((sum, group) => sum + group.matches.length, 0)
    lines.push(
      `… ${hidden.length} more ${fileWord(hidden.length)}, ${hiddenMatches} ${matchWord(hiddenMatches)}; counts only:`,
    )
    // Preserve every remaining file's count. Dropping file names here would
    // make the model blind to where the rest of the flood came from.
    for (const group of hidden) {
      lines.push(`  ${displayGrepFile(group.file)} (${group.matches.length} ${matchWord(group.matches.length)})`)
    }
  }
  return lines.join('\n')
}

// ── git show / git diff family ───────────────────────────────────────────

interface DiffStats {
  file: string
  added: number
  removed: number
  binary: boolean
}

function parseDiffPath(raw: string): string | null {
  let value = raw
  const tab = value.indexOf('\t')
  if (tab !== -1) value = value.slice(0, tab)
  value = value.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      value = JSON.parse(value) as string
    } catch {
      value = value.slice(1, -1)
    }
  }
  if (value === '' || value === '/dev/null') return null
  if (value.startsWith('a/') || value.startsWith('b/')) value = value.slice(2)
  return value
}

function parseDiffHeaderPath(header: string): string | null {
  const match = /^diff --(git|cc|combined)\s+(.+)$/.exec(header)
  if (match === null) return null
  const kind = match[1]
  const rest = match[2]!
  if (kind !== 'git') return parseDiffPath(rest)
  const headerMatch = /^"?a\/(.+?)"? "?b\/(.+?)"?$/.exec(rest)
  if (headerMatch !== null) return parseDiffPath(headerMatch[2]!)
  return parseDiffPath(rest)
}

function diffStatsOf(section: string[]): DiffStats {
  let plusPath: string | null = null
  let minusPath: string | null = null
  let added = 0
  let removed = 0
  let binary = false
  let inHunk = false
  for (const line of section) {
    if (!inHunk) {
      if (line.startsWith('@@')) {
        inHunk = true
        continue
      }
      if (line.startsWith('+++ ')) {
        plusPath = parseDiffPath(line.slice(4))
        continue
      }
      if (line.startsWith('--- ')) {
        minusPath = parseDiffPath(line.slice(4))
        continue
      }
      if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
        binary = true
      }
      continue
    }
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
  }
  const file = plusPath ?? minusPath ?? parseDiffHeaderPath(section[0] ?? '') ?? '(unknown file)'
  return { file, added, removed, binary }
}

function condenseDiffOutput(output: string): string | null {
  const lines = output.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const preamble: string[] = []
  const sections: string[][] = []
  let current: string[] | null = null
  for (const line of lines) {
    if (/^diff --(?:git|cc|combined) /.test(line)) {
      if (current !== null) sections.push(current)
      current = [line]
    } else if (current === null) {
      preamble.push(line)
    } else {
      current.push(line)
    }
  }
  if (current !== null) sections.push(current)
  if (sections.length === 0) return null

  const stats = sections.map(diffStatsOf)
  const totalAdded = stats.reduce((sum, stat) => sum + stat.added, 0)
  const totalRemoved = stats.reduce((sum, stat) => sum + stat.removed, 0)
  while (preamble.length > 0 && preamble[preamble.length - 1] === '') preamble.pop()
  const out: string[] = []
  if (preamble.length > 0) {
    out.push(...preamble)
    out.push('')
  }
  out.push(
    `Files changed (${sections.length} file${sections.length === 1 ? '' : 's'}, +${totalAdded} -${totalRemoved}):`,
  )
  for (const stat of stats) {
    out.push(`  ${stat.file}: +${stat.added} -${stat.removed}${stat.binary ? ' (binary)' : ''}`)
  }
  return out.join('\n')
}

/**
 * `git show --stat` / `git diff --stat` already consist of per-file stats.
 * Window-trimming them would drop stat lines, so leave such output alone
 * rather than claiming a condensation that lost per-file information.
 */
function isDiffStatOutput(output: string): boolean {
  const lines = output.replace(/\r\n?/g, '\n').split('\n')
  const hasStatLine = lines.some((line) => /^\s*.+\s\|\s+(?:\d+|Bin)\b/.test(line))
  const hasSummary = lines.some((line) => /\d+ files? changed/.test(line))
  return hasStatLine && hasSummary
}

// ── orchestration ────────────────────────────────────────────────────────

function condenseBody(family: BashCommandFamily, output: string, config: BashGovernorConfig): string | null {
  switch (family) {
    case 'grep':
      return condenseGrepOutput(output, config) ?? condenseWindow(output, config)
    case 'git-show':
    case 'git-diff':
    case 'diff': {
      const body = condenseDiffOutput(output)
      if (body !== null) return body
      if (isDiffStatOutput(output)) return output
      return condenseWindow(output, config)
    }
    default:
      return condenseWindow(output, config)
  }
}

function buildCondensedText(
  body: string,
  family: BashCommandFamily,
  originalTokens: number,
  originalPath: string | undefined,
): string {
  const pointer = typeof originalPath === 'string' ? originalPath.trim() : ''
  const footer = pointer !== ''
    ? `Full original (~${originalTokens} tokens): ${pointer}`
    : `Full original (~${originalTokens} tokens) not saved (no cache entry).`
  return `[dsh-openwolf] ${family} output condensed (original ~${originalTokens} tokens).\n${body}\n${footer}`
}

/**
 * Condense one Bash command's output.
 *
 * Pure and synchronous. `stream: 'stderr'` returns the original unchanged.
 * `changed` is true only when the effective action is `on`, the original is
 * at least `thresholdTokens`, and the result saves at least `minSavingsRatio`
 * of the original tokens.
 */
export function condenseOutput(
  command: string,
  output: string,
  options: CondenseOptions = {},
): CondenseResult {
  const parsed = parseBashCommand(command)
  const family = parsed.family
  const originalTokens = estimateTokens(output)
  const unchanged = (): CondenseResult => ({
    text: output,
    savedTokens: 0,
    family,
    changed: false,
    originalTokens,
  })

  if (options.stream === 'stderr') return unchanged()
  const config = resolveConfig(options)
  const action = effectiveAction(family, config)
  if (action === 'off') return unchanged()
  if (originalTokens < config.thresholdTokens) return unchanged()
  const body = condenseBody(family, output, config)
  if (body === null) return unchanged()
  const text = buildCondensedText(body, family, originalTokens, options.originalPath)
  const savedTokens = Math.max(0, originalTokens - estimateTokens(text))
  if (savedTokens === 0) return unchanged()
  const requiredSavings = Math.ceil(originalTokens * config.minSavingsRatio)
  if (savedTokens < requiredSavings) return unchanged()
  return {
    text,
    savedTokens,
    family,
    changed: action === 'on',
    originalTokens,
  }
}

// ── originals cache ──────────────────────────────────────────────────────

function generateCacheId(): string {
  return `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
}

/** Keep cache ids to one safe filename segment (no traversal, no separators). */
function sanitizeCacheId(id: string): string {
  const withoutExtension = id.trim().replace(/\.log$/i, '')
  let safe = withoutExtension
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+/, '')
    .slice(0, 80)
  if (safe === '') safe = generateCacheId()
  return safe
}

/** Accept only a safe, relative brain directory name. */
function normalizeBrainDir(brainDir: string | undefined): string {
  const fallback = '.dshwolf'
  if (typeof brainDir !== 'string') return fallback
  const normalized = brainDir.trim().replace(/\\/g, '/').replace(/^\.\/+/, '')
  if (normalized === '' || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return fallback
  const parts = normalized.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return fallback
  return parts.join('/')
}

function cacheRelativePath(brainDir: string, safeId: string): string {
  return `${brainDir}/cache/bash/${safeId}.log`
}

/**
 * Write the full Bash output to `<brainDir>/cache/bash/<id>.log`.
 *
 * The returned `saved: true` is produced only after `writeFile` resolves, so
 * callers can safely hand `result.path` to the model only in that branch.
 * Failures return `saved: false` with a reason instead of throwing.
 */
export async function writeBashOutputCache(
  root: string,
  id: string,
  output: string,
  options: BashCacheWriteOptions = {},
): Promise<BashCacheWriteResult> {
  const safeId = sanitizeCacheId(id)
  const brainDir = normalizeBrainDir(options.brainDir)
  const relativePath = cacheRelativePath(brainDir, safeId)
  const absoluteRoot = resolve(root)
  const cacheDir = join(absoluteRoot, brainDir, 'cache', 'bash')
  const absolutePath = join(cacheDir, `${safeId}.log`)
  try {
    await mkdir(cacheDir, { recursive: true })
    await writeFile(absolutePath, output, 'utf8')
    return {
      saved: true,
      id: safeId,
      path: relativePath,
      absolutePath,
      bytes: Buffer.byteLength(output, 'utf8'),
    }
  } catch (error) {
    return {
      saved: false,
      id: safeId,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Condense and persist the original in one step.
 *
 * The cache is written only when condensation would actually change the text
 * (including a suggest preview), judged with the pointer footer already in
 * place. This function never returns a pointer to a cache entry that was not
 * written: `cache.saved === false` whenever the file is absent, and the
 * condensed text then says the original was not saved. A caller-supplied
 * `originalPath` is ignored here; this function owns the pointer.
 */
export async function governBashOutput(
  root: string,
  command: string,
  output: string,
  options: GovernBashOptions = {},
): Promise<GovernBashResult> {
  const {
    id: requestedId,
    brainDir,
    saveOriginal,
    originalPath: _callerOriginalPath,
    ...condenseOptions
  } = options
  const id = requestedId === undefined ? generateCacheId() : sanitizeCacheId(requestedId)
  const normalizedBrainDir = normalizeBrainDir(brainDir)
  const previewWithPointer = condenseOutput(command, output, {
    ...condenseOptions,
    originalPath: cacheRelativePath(normalizedBrainDir, id),
  })
  if (previewWithPointer.text === output) {
    return { ...previewWithPointer, cache: { saved: false, id, reason: 'output was not condensed' } }
  }
  if (saveOriginal === false) {
    return {
      ...condenseOutput(command, output, condenseOptions),
      cache: { saved: false, id, reason: 'cache disabled' },
    }
  }
  const cache = await writeBashOutputCache(root, id, output, { brainDir: normalizedBrainDir })
  if (!cache.saved) {
    return { ...condenseOutput(command, output, condenseOptions), cache }
  }
  return { ...previewWithPointer, cache }
}
