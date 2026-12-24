/**
 * The workspace scanner: walks a directory tree (ignore-aware, budget-capped)
 * and produces a compact {@link CodeMap}. It also exposes per-file digests for
 * the `wolf_file` tool.
 *
 * @module dsh-openwolf/scanner
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { isIgnored, loadRootGitignore, compilePatterns, type IgnoreContext } from './ignore.ts'
import { detectLang, extractSymbolHits, firstMeaningfulLine, isBinary } from './symbols.ts'
import { describeFile } from './description.ts'
import { extractSymbolsLezer, lezerAvailableFor } from './lezer.ts'
import { isSensitiveFile } from './brain.ts'
import { applyImportGraph, extractImportSpecifiers, sha256Hex } from './query.ts'
import type { CodeMap, DirEntry, FileDigest, FileEntry, ScanOptions, SymbolLine } from './types.ts'

/** POSIX-ify a relative path. */
export function toPosix(relPath: string): string {
  return relPath.split(sep).join('/')
}

const MAX_SYMBOLS_PER_FILE = 16
const SUMMARY_MAX_LEN = 140
const PREVIEW_DEFAULT_BYTES = 4096

/** Built-in scan exclusions shared by the plugin, dashboard and CLI. */
export const DEFAULT_IGNORE_PATTERNS = [
  'node_modules', '.git', 'dist', 'build', 'coverage', '.venv', '__pycache__',
  '.next', '.cache', '.turbo', '.idea', '.vscode', 'target', 'out', '*.log',
  '.gradle', 'site-packages', '.DS_Store', '*.lock', 'package-lock.json',
  'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', '*.min.js', '*.min.css', '*.map',
  '*.tsbuildinfo', '.claude', '.codex', '.opencode', '.gemini', '.cursor',
]

/** Python virtualenvs are identifiable by pyvenv.cfg under any directory name. */
async function isVirtualenvDir(dirAbs: string): Promise<boolean> {
  try {
    await stat(`${dirAbs}/pyvenv.cfg`)
    return true
  } catch {
    return false
  }
}

/** Build the ignore context for one scan. */
export async function buildIgnoreContext(root: string, opts: ScanOptions): Promise<IgnoreContext> {
  const gitignore = opts.useGitignore ? await loadRootGitignore(root, async (p) => readFile(p, 'utf8')) : []
  return {
    extraRules: compilePatterns(opts.extraIgnore),
    gitignore,
    hidden: opts.hidden,
  }
}

/** Enrich regex hits with end lines + per-symbol token estimates. */
function enrichHits(text: string, hits: Array<{ name: string; line: number }>, totalLines: number): SymbolLine[] {
  const lines = text.split(/\r?\n/)
  return hits.map((h, i) => {
    const next = hits[i + 1]
    const endLine = Math.min(next?.line ?? totalLines, totalLines)
    const body = lines.slice(Math.max(0, h.line - 1), endLine).join('\n')
    return {
      name: h.name,
      line: h.line,
      endLine,
      tokens: Math.max(1, Math.ceil(Buffer.byteLength(body, 'utf8') / 4)),
      ...(signatureAt(lines, h.line) !== undefined ? { signature: signatureAt(lines, h.line) } : {}),
    }
  })
}

function signatureAt(lines: string[], line: number): string | undefined {
  const raw = lines[line - 1]
  if (raw === undefined) return undefined
  const signature = raw.trim().replace(/\s+/g, ' ')
  if (signature === '') return undefined
  return signature.length > 140 ? `${signature.slice(0, 139)}…` : signature
}

/** Extract symbol hits via the configured backend. */
async function extractHits(filePath: string, text: string, opts: ScanOptions): Promise<SymbolLine[]> {
  if (!opts.symbols) return []
  const lang = detectLang(filePath)
  const backend = opts.symbolBackend ?? 'auto'
  // OpenWolf parity: symbol-index only files above the token threshold — the
  // lezer parse is CPU-bound, so small files use the cheap regex backend.
  const underThreshold = Buffer.byteLength(text, 'utf8') < (opts.symbolThresholdTokens ?? 500) * 4
  if (backend === 'lezer' || (backend === 'auto' && lezerAvailableFor(filePath) && !underThreshold)) {
    const lezerHits = await extractSymbolsLezer(text, filePath, MAX_SYMBOLS_PER_FILE)
    if (lezerHits.length > 0) {
      const lines = text.split(/\r?\n/)
      return lezerHits.map((h) => {
        const signature = signatureAt(lines, h.line)
        return {
          name: h.name, line: h.line, endLine: h.endLine, tokens: h.tokens,
          ...(signature !== undefined ? { signature } : {}),
        }
      })
    }
    // A grammar exists but found nothing (unsupported constructs): fall back.
  }
  const totalLines = text.split(/\r?\n/).length - 1
  return enrichHits(text, extractSymbolHits(text, lang, MAX_SYMBOLS_PER_FILE), totalLines)
}

/** Analyze one file's content into a {@link FileEntry}. */
async function analyzeText(filePath: string, text: string, mtimeMs: number, opts: ScanOptions, size: number): Promise<FileEntry> {
  const lang = detectLang(filePath)
  const lines = text.split(/\r?\n/).length - 1
  // Language-aware description (exports/routes/schema/docstring) with a
  // first-meaningful-line fallback — richer map entries and read hints.
  const summary = describeFile(text, filePath, SUMMARY_MAX_LEN)
  const symbolLines = (await extractHits(filePath, text, opts)).sort((a, b) => a.line - b.line)
  const symbols = symbolLines.map((h) => h.name)
  return {
    path: filePath,
    size,
    lines,
    symbols,
    symbolLines,
    summary,
    lang,
    tokens: Math.max(1, Math.ceil(size / 4)),
    // Raw specifiers are resolved against the full scanned set afterwards.
    importSpecifiers: extractImportSpecifiers(text, lang),
    imports: [],
    mtimeMs,
    skipped: false,
  }
}

/** Analyze one file into a {@link FileEntry}, honoring size caps and binaries. */
export async function analyzeFile(filePath: string, size: number, mtimeMs: number, opts: ScanOptions): Promise<FileEntry> {
  const lang = detectLang(filePath)
  const tokens = Math.max(1, Math.ceil(size / 4))
  if (size > opts.maxFileBytes) {
    return { path: filePath, size, lines: 0, symbols: [], summary: '[file too large]', lang, tokens, mtimeMs, skipped: true }
  }
  let buf: Buffer
  try {
    buf = await readFile(filePath)
  } catch {
    return { path: filePath, size, lines: 0, symbols: [], summary: '[unreadable]', lang, tokens, mtimeMs, skipped: true }
  }
  if (isBinary(buf)) {
    return { path: filePath, size: buf.length, lines: 0, symbols: [], summary: '[binary]', lang: 'binary', tokens, hash: sha256Hex(buf), mtimeMs, skipped: true }
  }
  const entry = await analyzeText(filePath, buf.toString('utf8'), mtimeMs, opts, size)
  entry.hash = sha256Hex(buf)
  return entry
}

/** Bounded-concurrency map over an async mapper (worker pool). */
export async function poolMap<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      try {
        out[i] = await fn(items[i]!)
      } catch {
        // per-item failures must not kill the pool; callers handle absent results
      }
    }
  })
  await Promise.all(workers)
  return out
}

/** List workspace-relative file paths honoring ignore rules (no analysis). */
export async function walkFiles(root: string, opts: ScanOptions): Promise<string[]> {
  const ignore = await buildIgnoreContext(root, opts)
  const out: string[] = []
  const stack: Array<{ dirAbs: string; dirRel: string }> = [{ dirAbs: root, dirRel: '' }]
  while (stack.length > 0) {
    const { dirAbs, dirRel } = stack.pop()!
    let entries
    try {
      entries = await readdir(dirAbs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const rel = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`
      if (isIgnored(rel, entry.isDirectory(), ignore)) continue
      if (entry.isDirectory()) {
        const childAbs = `${dirAbs}/${entry.name}`
        if (await isVirtualenvDir(childAbs)) continue
        stack.push({ dirAbs: childAbs, dirRel: rel })
      }
      else if (entry.isFile()) {
        if (isSensitiveFile(rel)) continue // secrets never enter the index
        out.push(toPosix(rel))
      }
    }
  }
  return out.sort()
}

/** A map shape usable as a durable-index baseline (see WolfBrain.readAnatomyIndex). */
export interface IndexBaseline {
  files: FileEntry[]
  dirs: DirEntry[]
  totalFiles: number
  totalLines: number
}

/** Analysis worker count for the bounded-concurrency pool. */
const SCAN_CONCURRENCY = 8

/**
 * Refresh a workspace map from a durable index: reuse entries whose
 * size+mtime still match, re-analyze only drifted files, add new files,
 * drop deleted ones. Falls back to a full scan when the index is empty.
 */
export async function refreshMapFromIndex(
  root: string,
  index: IndexBaseline | null,
  opts: ScanOptions,
): Promise<{ map: CodeMap; reused: number; analyzed: number }> {
  const started = Date.now()
  const paths = await walkFiles(root, opts)
  const base = root.replace(/[\\/]+$/, '')
  const indexed = new Map((index?.files ?? []).map((f) => [f.path, f]))
  const work: Array<{ rel: string; entry: FileEntry | null }> = []
  let reused = 0
  for (const rel of paths) {
    let st
    try {
      st = await stat(`${base}/${rel}`)
    } catch {
      continue // vanished mid-walk
    }
    const prev = indexed.get(rel)
    if (prev !== undefined && prev.size === st.size && prev.mtimeMs !== undefined && Math.abs(st.mtimeMs - prev.mtimeMs) < 1) {
      work.push({ rel, entry: prev }) // unchanged: reuse without re-reading
      reused++
    } else {
      work.push({ rel, entry: null })
    }
  }
  const analyzedEntries = await poolMap(work.filter((w) => w.entry === null), SCAN_CONCURRENCY, async (w) => {
    const st = await stat(`${base}/${w.rel}`)
    const entry = await analyzeFile(`${base}/${w.rel}`, st.size, st.mtimeMs, opts)
    entry.path = w.rel
    return entry
  })
  const analyzedByPath = new Map(analyzedEntries.map((e) => [e.path, e]))
  const files: FileEntry[] = applyImportGraph(
    work.map((w) => w.entry ?? analyzedByPath.get(w.rel)!).filter((e) => e !== undefined),
  )
  const analyzed = analyzedEntries.length
  const totalLines = files.reduce((s, f) => s + f.lines, 0)
  const totalBytes = files.reduce((s, f) => s + f.size, 0)
  const map: CodeMap = {
    root,
    version: started,
    scannedAt: started,
    files,
    dirs: dirsFromFiles(files),
    totalFiles: files.length,
    totalLines,
    totalBytes,
    skippedFiles: 0,
    truncated: false,
    elapsedMs: Date.now() - started,
  }
  return { map, reused, analyzed }
}

/**
 * Scan a workspace root into a compact {@link CodeMap}. Ignores `.git` and
 * any path matched by the configured rules; stops early at `maxFiles`.
 * File analysis runs in a bounded-concurrency pool.
 */
export async function scanCodebase(root: string, opts: ScanOptions): Promise<CodeMap> {
  const started = Date.now()
  const ignore = await buildIgnoreContext(root, opts)
  const candidates: Array<{ abs: string; rel: string; size: number; mtimeMs: number }> = []
  let skippedFiles = 0
  let truncated = false
  let scanned = 0

  const stack: Array<{ dirAbs: string; dirRel: string }> = [{ dirAbs: root, dirRel: '' }]
  while (stack.length > 0) {
    const { dirAbs, dirRel } = stack.pop()!
    let entries
    try {
      entries = await readdir(dirAbs, { withFileTypes: true })
    } catch {
      continue
    }
    // Deterministic order: directories first, then files, both by name.
    entries.sort((a, b) => {
      const aIsDir = a.isDirectory() ? 0 : 1
      const bIsDir = b.isDirectory() ? 0 : 1
      if (aIsDir !== bIsDir) return aIsDir - bIsDir
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    })
    for (const entry of entries) {
      const rel = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`
      if (isIgnored(rel, entry.isDirectory(), ignore)) continue
      if (entry.isDirectory()) {
        const childAbs = `${dirAbs}/${entry.name}`
        if (await isVirtualenvDir(childAbs)) continue
        stack.push({ dirAbs: childAbs, dirRel: rel })
      } else if (entry.isFile()) {
        if (isSensitiveFile(rel)) continue // secrets never enter the index
        if (scanned >= opts.maxFiles) {
          truncated = true
          skippedFiles++
          continue
        }
        scanned++
        try {
          const st = await stat(`${dirAbs}/${entry.name}`)
          candidates.push({ abs: `${dirAbs}/${entry.name}`, rel: toPosix(rel), size: st.size, mtimeMs: st.mtimeMs })
        } catch {
          skippedFiles++
        }
      }
    }
  }

  const analyzed = await poolMap(candidates, SCAN_CONCURRENCY, (c) =>
    analyzeFile(c.abs, c.size, c.mtimeMs, opts).then((entry) => {
      entry.path = c.rel
      return entry
    }),
  )
  const files = applyImportGraph(analyzed.filter((e): e is FileEntry => e !== undefined))
  let totalLines = 0
  let totalBytes = 0
  for (const f of files) {
    totalLines += f.lines
    totalBytes += f.size
  }

  if (opts.sortBy === 'size') {
    files.sort((a, b) => b.size - a.size)
  } else {
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  const dirs = dirsFromFiles(files)

  return {
    root,
    version: started,
    scannedAt: started,
    files,
    dirs,
    totalFiles: files.length,
    totalLines,
    totalBytes,
    skippedFiles,
    truncated,
    elapsedMs: Date.now() - started,
  }
}

/** Compute per-directory aggregates from a file list (post-write sync). */
export function dirsFromFiles(files: FileEntry[]): DirEntry[] {
  const dirAgg = new Map<string, { files: number; lines: number; bytes: number }>()
  const touchDir = (dirPath: string, entry: { lines: number; bytes: number }) => {
    const agg = dirAgg.get(dirPath) ?? { files: 0, lines: 0, bytes: 0 }
    agg.files += 1
    agg.lines += entry.lines
    agg.bytes += entry.bytes
    dirAgg.set(dirPath, agg)
    const parent = dirPath.includes('/') ? dirPath.slice(0, dirPath.lastIndexOf('/')) : ''
    if (parent !== dirPath) touchDir(parent, entry)
  }
  for (const f of files) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''
    touchDir(dir, { lines: f.lines, bytes: f.size })
  }
  return [...dirAgg.entries()]
    .map(([path, agg]) => ({ path, files: agg.files, lines: agg.lines, bytes: agg.bytes }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * Merge a partial scan (file cap reached or files skipped) with the previous
 * durable index so unscanned entries survive; totals and directory aggregates
 * are recomputed from the merged file list.
 */
export function mergePartialMap(map: CodeMap, previous: Pick<CodeMap, 'files'>): CodeMap {
  const seen = new Set(map.files.map((f) => f.path))
  // Re-resolve imports against the merged set (a capped scan may not have seen
  // every target) without mutating the caller's entries.
  const files = applyImportGraph(
    [...map.files, ...previous.files.filter((f) => !seen.has(f.path))].map((f) => ({ ...f })),
  )
  return {
    ...map,
    files,
    dirs: dirsFromFiles(files),
    totalFiles: files.length,
    totalLines: files.reduce((sum, f) => sum + f.lines, 0),
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
  }
}

/**
 * Produce a {@link FileDigest} for one workspace-relative path. Returns
 * `{ path, exists: false }` when the path is missing or escapes the root.
 */
export async function summarizeFile(root: string, relPath: string, opts: ScanOptions, previewBytes = PREVIEW_DEFAULT_BYTES): Promise<FileDigest> {
  const rel = toPosix(relPath)
  const abs = resolveInside(root, rel)
  if (abs === null) return { path: rel, exists: false }
  let st
  try {
    st = await stat(abs)
  } catch {
    return { path: rel, exists: false }
  }
  if (!st.isFile()) return { path: rel, exists: false }
  const lang = detectLang(rel)
  const digest: FileDigest = { path: rel, exists: true, size: st.size, lines: 0, lang }
  if (st.size > opts.maxFileBytes) {
    digest.preview = '[file too large]'
    digest.previewTruncated = true
    return digest
  }
  let buf: Buffer
  try {
    buf = await readFile(abs)
  } catch {
    digest.preview = '[unreadable]'
    digest.previewTruncated = true
    return digest
  }
  if (isBinary(buf)) {
    digest.lang = 'binary'
    digest.preview = '[binary]'
    digest.previewTruncated = true
    return digest
  }
  const text = buf.toString('utf8')
  digest.lines = text.split(/\r?\n/).length - 1
  if (opts.symbols) digest.symbols = extractSymbolHits(text, lang, MAX_SYMBOLS_PER_FILE).map((h) => h.name)
  const previewLen = Math.max(256, Math.min(previewBytes, opts.maxFileBytes))
  digest.preview = text.slice(0, previewLen)
  digest.previewTruncated = text.length > previewLen
  return digest
}

/**
 * Resolve a workspace-relative path and ensure the result stays inside the
 * root. Returns null for absolute paths, `..` escapes, or symlink-free
 * containment violations (best effort).
 */
export function resolveInside(root: string, relPath: string): string | null {
  if (relPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(relPath)) return null
  // Reject parent segments before normalization: a path that "resolves back
  // inside" is still a traversal attempt and must not be treated as safe.
  if (relPath.split(/[\\/]+/).some((part) => part === '..')) return null
  const base = resolve(root)
  const abs = resolve(base, relPath)
  const rel = relative(base, abs)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return `${root.replace(/[\\/]+$/, '')}/${rel.split(/[\\/]+/).join('/')}`
}
