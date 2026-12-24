/**
 * Index query engine for the dsh-openwolf code map:
 *
 * - import-specifier extraction (TS/JS, Python, Go, Rust, Java/Kotlin, C/C++)
 * - workspace-relative import resolution
 * - import-graph PageRank importance
 * - `find` / `find --file` matching
 * - `map --focus --budget` focused map rendering
 * - content Merkle root plus stat/index freshness helpers
 *
 * This is an independent MIT implementation written against the observed
 * behaviour of OpenWolf 2.5.3 (import-graph PageRank, `find`, `map --focus
 * --budget`, Merkle freshness); no code is copied from the AGPL reference.
 *
 * @module dsh-openwolf/query
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { posix } from 'node:path'
import { detectLang } from './symbols.ts'
import type { FileEntry, SymbolLine } from './types.ts'

/** SHA-256 hex digest of a string or byte buffer. */
export function sha256Hex(data: string | Uint8Array): string {
  const hash = createHash('sha256')
  hash.update(data)
  return hash.digest('hex')
}

// ── import extraction ────────────────────────────────────────────────────

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const
const TS_EXTENSION_SWAPS = ['.js', '.jsx', '.mjs', '.cjs'] as const
const TS_INDEX_EXTENSIONS = [...TS_EXTENSIONS, '.json'] as const

/** Split a Rust use-tree body on top-level commas (nested `{...}` allowed). */
function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (ch === ',' && depth === 0) {
      parts.push(value.slice(start, i))
      start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

/** Expand `use crate::a::{b, c::d};` into full paths. */
function expandRustUse(spec: string): string[] {
  const trimmed = spec.trim().replace(/\s+as\s+[A-Za-z_]\w*$/, '')
  const open = trimmed.indexOf('{')
  if (open !== -1 && trimmed.endsWith('}')) {
    const prefix = trimmed.slice(0, open).replace(/::$/, '')
    const inner = trimmed.slice(open + 1, -1)
    const out: string[] = []
    for (const part of splitTopLevel(inner)) {
      const piece = part.trim()
      if (piece === '') continue
      const nested = prefix === '' ? piece : `${prefix}::${piece}`
      out.push(...expandRustUse(nested))
    }
    return out
  }
  return [trimmed.replace(/::\*$/, '').replace(/^::/, '')]
}

function extractTsSpecifiers(text: string, add: (specifier: string) => void): void {
  const fromRe = /\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g
  const requireRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  const found: Array<{ index: number; specifier: string }> = []
  for (const re of [fromRe, requireRe, dynamicRe]) {
    for (const match of text.matchAll(re)) {
      found.push({ index: match.index ?? 0, specifier: match[1] ?? '' })
    }
  }
  found.sort((a, b) => a.index - b.index)
  for (const item of found) add(item.specifier)
}

function extractPythonSpecifiers(text: string, add: (specifier: string) => void): void {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').trim()
    if (line === '') continue
    const from = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(line)
    if (from !== null) {
      const base = from[1] ?? ''
      add(base)
      const names = (from[2] ?? '').replace(/[()]/g, '').split(',')
      for (const rawName of names) {
        const name = rawName.trim().split(/\s+as\s+/)[0]?.trim() ?? ''
        if (name === '' || name === '*') continue
        add(base.endsWith('.') ? `${base}${name}` : `${base}.${name}`)
      }
    }
    const plain = /^import\s+(.+)$/.exec(line)
    if (plain !== null) {
      for (const rawName of (plain[1] ?? '').split(',')) {
        const name = rawName.trim().split(/\s+as\s+/)[0]?.trim() ?? ''
        if (name !== '') add(name)
      }
    }
  }
}

function extractGoSpecifiers(text: string, add: (specifier: string) => void): void {
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  const blockRe = /^[ \t]*import\s*\(([\s\S]*?)\)/gm
  for (const block of stripped.matchAll(blockRe)) {
    for (const quoted of (block[1] ?? '').matchAll(/"([^"]+)"|`([^`]+)`/g)) {
      add(quoted[1] ?? quoted[2] ?? '')
    }
  }
  const singleRe = /^[ \t]*import\s+(?:(?:[A-Za-z_][\w.]*|\.|_)[ \t]+)?["`]([^"`]+)["`]/gm
  for (const match of stripped.matchAll(singleRe)) add(match[1] ?? '')
}

function extractRustSpecifiers(text: string, add: (specifier: string) => void): void {
  const useRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?use\s+([^;]+);/gm
  for (const match of text.matchAll(useRe)) {
    for (const specifier of expandRustUse(match[1] ?? '')) add(specifier)
  }
  const modRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod\s+([A-Za-z_]\w*)\s*;/gm
  for (const match of text.matchAll(modRe)) add(`self::${match[1] ?? ''}`)
}

function extractJavaSpecifiers(text: string, add: (specifier: string) => void): void {
  const importRe = /^[ \t]*import\s+(?:static\s+)?([A-Za-z_][\w.]*?)(\.\*)?\s*;?[ \t]*(?:\/\/.*)?$/gm
  for (const match of text.matchAll(importRe)) {
    const base = match[1] ?? ''
    if (base === '') continue
    add(match[2] !== undefined ? `${base}.*` : base)
  }
}

function extractCSpecifiers(text: string, add: (specifier: string) => void): void {
  const includeRe = /^[ \t]*#[ \t]*include[ \t]*[<"]([^>"]+)[>"]/gm
  for (const match of text.matchAll(includeRe)) add(match[1] ?? '')
}

/**
 * Extract raw import specifiers from a file's text for its detected language.
 * The list is deduplicated and preserves source order. Specifiers are not
 * resolved here; {@link resolveImportGraph} does that against workspace files.
 */
export function extractImportSpecifiers(text: string, lang: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (specifier: string): void => {
    const trimmed = specifier.trim()
    if (trimmed === '' || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push(trimmed)
  }
  switch (lang) {
    case 'ts': case 'tsx': case 'js': case 'jsx': case 'mts': case 'cts': case 'mjs': case 'cjs':
      extractTsSpecifiers(text, add)
      break
    case 'py':
      extractPythonSpecifiers(text, add)
      break
    case 'go':
      extractGoSpecifiers(text, add)
      break
    case 'rs':
      extractRustSpecifiers(text, add)
      break
    case 'java': case 'kt':
      extractJavaSpecifiers(text, add)
      break
    case 'c': case 'cpp':
      extractCSpecifiers(text, add)
      break
    default:
      break
  }
  return out
}

// ── import resolution ─────────────────────────────────────────────────────

function dirOf(filePath: string): string {
  const dir = posix.dirname(filePath)
  return dir === '.' ? '' : dir
}

function joinRel(base: string, rel: string): string {
  const joined = base === '' ? rel : posix.join(base, rel)
  const normalized = posix.normalize(joined)
  return normalized === '.' ? '' : normalized.replace(/^\.\//, '')
}

function pushToMap<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [value])
  else list.push(value)
}

/** Resolver over the scanned file set: suffix/dir lookups are pre-indexed. */
class ImportResolver {
  private readonly pathSet: Set<string>
  private readonly sortedPaths: string[]
  private readonly suffixIndex = new Map<string, string[]>()
  private readonly dirSuffixIndex = new Map<string, string[]>()
  private readonly filesByDir = new Map<string, string[]>()

  constructor(files: readonly FileEntry[]) {
    this.pathSet = new Set(files.map((f) => f.path))
    this.sortedPaths = [...this.pathSet].sort()
    for (const path of this.sortedPaths) {
      const segments = path.split('/')
      for (let i = 0; i < segments.length; i++) {
        pushToMap(this.suffixIndex, segments.slice(i).join('/'), path)
      }
      const dir = dirOf(path)
      pushToMap(this.filesByDir, dir, path)
      if (dir !== '') {
        const dirSegments = dir.split('/')
        for (let i = 0; i < dirSegments.length; i++) {
          const suffix = dirSegments.slice(i).join('/')
          const list = this.dirSuffixIndex.get(suffix)
          if (list === undefined) this.dirSuffixIndex.set(suffix, [dir])
          else if (!list.includes(dir)) list.push(dir)
        }
      }
    }
  }

  has(path: string): boolean {
    return this.pathSet.has(path)
  }

  allPaths(): readonly string[] {
    return this.sortedPaths
  }

  filesWithSuffix(suffix: string): string[] {
    return this.suffixIndex.get(suffix) ?? []
  }

  dirsWithSuffix(suffix: string): string[] {
    return this.dirSuffixIndex.get(suffix) ?? []
  }

  filesInDir(dir: string): string[] {
    return this.filesByDir.get(dir) ?? []
  }
}

function resolveTsSpecifier(specifier: string, fromPath: string, resolver: ImportResolver): string[] {
  if (!specifier.startsWith('.')) return []
  const base = joinRel(dirOf(fromPath), specifier)
  const out: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string): void => {
    if (candidate === '' || seen.has(candidate)) return
    seen.add(candidate)
    if (resolver.has(candidate)) out.push(candidate)
  }
  add(base)
  for (const swap of TS_EXTENSION_SWAPS) {
    if (base.endsWith(swap)) {
      const stem = base.slice(0, -swap.length)
      for (const extension of TS_EXTENSIONS) add(`${stem}${extension}`)
    }
  }
  for (const extension of TS_INDEX_EXTENSIONS) add(`${base}${extension}`)
  for (const extension of TS_INDEX_EXTENSIONS) add(`${base}/index${extension}`)
  return out
}

function pythonModuleCandidates(parts: readonly string[], resolver: ImportResolver): string[] {
  if (parts.length === 0) return []
  const stem = parts.join('/')
  const out: string[] = []
  for (const candidate of [`${stem}.py`, `${stem}/__init__.py`]) {
    if (resolver.has(candidate)) out.push(candidate)
  }
  return out
}

function resolvePythonSpecifier(specifier: string, fromPath: string, resolver: ImportResolver): string[] {
  const dots = /^\.+/.exec(specifier)?.[0].length ?? 0
  const rest = specifier.slice(dots).split('.').filter((part) => part !== '')
  const out: string[] = []
  if (dots > 0) {
    const dirParts = dirOf(fromPath).split('/').filter((part) => part !== '')
    const up = dots - 1
    if (up > dirParts.length) return []
    const baseParts = dirParts.slice(0, dirParts.length - up)
    if (rest.length === 0) {
      // `from . import x` — the package itself is the current `__init__.py`.
      const init = baseParts.length === 0 ? '__init__.py' : `${baseParts.join('/')}/__init__.py`
      if (resolver.has(init)) out.push(init)
    } else {
      out.push(...pythonModuleCandidates([...baseParts, ...rest], resolver))
    }
    return out
  }
  for (const parts of [rest, ['src', ...rest]]) {
    out.push(...pythonModuleCandidates(parts, resolver))
  }
  return out
}

function resolveGoSpecifier(specifier: string, resolver: ImportResolver): string[] {
  const segments = specifier.split('/').filter((part) => part !== '')
  for (let i = 0; i < segments.length; i++) {
    const dirs = resolver.dirsWithSuffix(segments.slice(i).join('/'))
    if (dirs.length === 0) continue
    const targets: string[] = []
    for (const dir of dirs) {
      for (const path of resolver.filesInDir(dir)) {
        if (path.endsWith('.go') && !path.endsWith('_test.go')) targets.push(path)
      }
    }
    if (targets.length > 0) return targets
  }
  return []
}

function rustCrateRoot(fromPath: string, resolver: ImportResolver): string {
  const roots = new Set<string>()
  for (const path of resolver.allPaths()) {
    for (const marker of ['lib.rs', 'main.rs']) {
      if (path === `src/${marker}` || path.endsWith(`/src/${marker}`)) {
        roots.add(path.slice(0, -(marker.length + 1)))
      }
    }
  }
  const candidates = [...roots].sort((a, b) => b.length - a.length)
  for (const root of candidates) {
    if (fromPath === root || fromPath.startsWith(`${root}/`)) return root
  }
  if (candidates.length === 1) return candidates[0]!
  // No lib.rs/main.rs: fall back to the nearest `src` directory above the file.
  const marker = '/src/'
  const at = fromPath.lastIndexOf(marker)
  if (at !== -1) return fromPath.slice(0, at + marker.length - 1)
  if (fromPath.startsWith('src/')) return 'src'
  return ''
}

function rustModuleParts(fromPath: string, root: string): string[] {
  let rel = fromPath
  if (root !== '' && fromPath.startsWith(`${root}/`)) rel = fromPath.slice(root.length + 1)
  if (!rel.endsWith('.rs')) return []
  let base = rel.slice(0, -3)
  if (base === 'lib' || base === 'main') return []
  if (base.endsWith('/mod')) base = base.slice(0, -4)
  return base.split('/').filter((part) => part !== '')
}

function resolveRustSpecifier(specifier: string, fromPath: string, resolver: ImportResolver): string[] {
  const root = rustCrateRoot(fromPath, resolver)
  const moduleParts = rustModuleParts(fromPath, root)
  let segments = specifier.replace(/^::/, '').split('::').filter((part) => part !== '')
  let baseParts: string[]
  let minParts: number
  if (segments[0] === 'crate') {
    segments = segments.slice(1)
    baseParts = []
    minParts = 0
  } else if (segments[0] === 'self') {
    segments = segments.slice(1)
    baseParts = [...moduleParts]
    minParts = baseParts.length
  } else if (segments[0] === 'super') {
    let ups = 0
    while (segments[0] === 'super') {
      segments.shift()
      ups++
    }
    baseParts = moduleParts.slice(0, Math.max(0, moduleParts.length - ups))
    minParts = baseParts.length
  } else {
    baseParts = []
    minParts = 0
  }
  for (const segment of segments) {
    if (segment === 'self') continue
    if (segment === 'super') {
      if (baseParts.length > 0) baseParts.pop()
      continue
    }
    baseParts.push(segment)
  }
  for (let k = baseParts.length; k >= minParts; k--) {
    const stemParts = baseParts.slice(0, k)
    const stem = stemParts.length === 0 ? root : `${root === '' ? '' : `${root}/`}${stemParts.join('/')}`
    if (stem === '') continue
    const found: string[] = []
    for (const candidate of [`${stem}.rs`, `${stem}/mod.rs`]) {
      if (resolver.has(candidate)) found.push(candidate)
    }
    if (found.length > 0) return found
  }
  return []
}

function resolveJavaSpecifier(specifier: string, resolver: ImportResolver): string[] {
  const wildcard = specifier.endsWith('.*')
  const clean = wildcard ? specifier.slice(0, -2) : specifier
  const segments = clean.split('.').filter((part) => part !== '')
  if (segments.length === 0) return []
  if (wildcard) {
    for (let i = 0; i < segments.length; i++) {
      const dirs = resolver.dirsWithSuffix(segments.slice(i).join('/'))
      if (dirs.length === 0) continue
      const targets: string[] = []
      for (const dir of dirs) {
        for (const path of resolver.filesInDir(dir)) {
          if (path.endsWith('.java') || path.endsWith('.kt')) targets.push(path)
        }
      }
      if (targets.length > 0) return targets
    }
    return []
  }
  for (let k = segments.length; k >= 1; k--) {
    const stem = segments.slice(0, k).join('/')
    for (const extension of ['.java', '.kt']) {
      const matches = resolver.filesWithSuffix(`${stem}${extension}`)
      if (matches.length > 0) return [...matches]
    }
  }
  return []
}

function resolveCSpecifier(specifier: string, fromPath: string, resolver: ImportResolver): string[] {
  const candidates = [
    joinRel(dirOf(fromPath), specifier),
    joinRel('', specifier),
    joinRel('src', specifier),
    joinRel('include', specifier),
  ]
  const out: string[] = []
  for (const candidate of candidates) {
    if (candidate !== '' && resolver.has(candidate) && !out.includes(candidate)) out.push(candidate)
  }
  return out
}

function resolveSpecifier(
  specifier: string,
  fromPath: string,
  lang: string,
  resolver: ImportResolver,
): string[] {
  switch (lang) {
    case 'ts': case 'tsx': case 'js': case 'jsx': case 'mts': case 'cts': case 'mjs': case 'cjs':
      return resolveTsSpecifier(specifier, fromPath, resolver)
    case 'py':
      return resolvePythonSpecifier(specifier, fromPath, resolver)
    case 'go':
      return resolveGoSpecifier(specifier, resolver)
    case 'rs':
      return resolveRustSpecifier(specifier, fromPath, resolver)
    case 'java': case 'kt':
      return resolveJavaSpecifier(specifier, resolver)
    case 'c': case 'cpp':
      return resolveCSpecifier(specifier, fromPath, resolver)
    default:
      return []
  }
}

/**
 * Resolve every file's `importSpecifiers` against the scanned file set.
 * Returns a map from importer path to sorted, deduplicated workspace-relative
 * target paths. Self edges and unresolved specifiers are dropped; no edges are
 * invented for packages, stdlib, or missing files.
 */
export function resolveImportGraph(files: readonly FileEntry[]): Record<string, string[]> {
  const resolver = new ImportResolver(files)
  const result: Record<string, string[]> = {}
  for (const file of files) {
    const lang = file.lang === '' ? detectLang(file.path) : file.lang
    const targets = new Set<string>()
    for (const specifier of file.importSpecifiers ?? []) {
      for (const target of resolveSpecifier(specifier, file.path, lang, resolver)) {
        if (target !== file.path && resolver.has(target)) targets.add(target)
      }
    }
    result[file.path] = [...targets].sort()
  }
  return result
}

/**
 * Return copies of the given entries with each entry's resolved `imports`
 * recomputed from its raw `importSpecifiers` against the full set. Entries
 * without raw specifiers (for example records from an older durable index)
 * are returned unchanged. Useful after a single-file reanalysis or a partial
 * scan merge, where the full file set is known.
 */
export function applyImportGraph(files: FileEntry[]): FileEntry[] {
  const graph = resolveImportGraph(files)
  return files.map((file) => {
    if (file.importSpecifiers === undefined) return file
    return { ...file, imports: graph[file.path] ?? [] }
  })
}

// ── import-graph PageRank ────────────────────────────────────────────────

const PAGERANK_DAMPING = 0.85
const PAGERANK_MAX_ITERATIONS = 100
const PAGERANK_EPSILON = 1e-10

/**
 * PageRank over the import graph. Edges point from an importer to the files it
 * imports, so widely imported files score highest. Files with no resolved
 * imports get a uniform rank; the result sums to 1 (or `{}` for no files).
 * Edges to paths absent from `files` are ignored rather than invented.
 */
export function computeImportance(files: FileEntry[]): Record<string, number> {
  const paths: string[] = []
  const indexOf = new Map<string, number>()
  for (const file of files) {
    if (indexOf.has(file.path)) continue
    indexOf.set(file.path, paths.length)
    paths.push(file.path)
  }
  const count = paths.length
  if (count === 0) return {}

  const edges: number[][] = Array.from({ length: count }, () => [])
  for (const file of files) {
    const from = indexOf.get(file.path)
    if (from === undefined) continue
    const seen = new Set<number>()
    for (const target of file.imports ?? []) {
      const to = indexOf.get(target)
      if (to === undefined || to === from || seen.has(to)) continue
      seen.add(to)
      edges[from]!.push(to)
    }
  }

  let ranks = new Array<number>(count).fill(1 / count)
  for (let iteration = 0; iteration < PAGERANK_MAX_ITERATIONS; iteration++) {
    const next = new Array<number>(count).fill((1 - PAGERANK_DAMPING) / count)
    let dangling = 0
    for (let from = 0; from < count; from++) {
      const targets = edges[from]!
      const rank = ranks[from]!
      if (targets.length === 0) {
        dangling += rank
        continue
      }
      const share = (PAGERANK_DAMPING * rank) / targets.length
      for (const to of targets) next[to]! += share
    }
    // Sink mass is spread uniformly (not invented edges) to keep the sum at 1.
    const danglingShare = count === 0 ? 0 : (PAGERANK_DAMPING * dangling) / count
    for (let i = 0; i < count; i++) next[i]! += danglingShare
    let delta = 0
    for (let i = 0; i < count; i++) delta += Math.abs(next[i]! - ranks[i]!)
    ranks = next
    if (delta < PAGERANK_EPSILON) break
  }

  const result: Record<string, number> = {}
  for (let i = 0; i < count; i++) result[paths[i]!] = ranks[i]!
  return result
}

// ── find / find --file ───────────────────────────────────────────────────

/** Default maximum hits returned by {@link findEntries}. */
export const DEFAULT_FIND_LIMIT = 20

/** Which fields matched a query term. */
export type FindMatchField = 'path' | 'symbol' | 'summary'

/** One ranked search hit. */
export interface FindHit {
  path: string
  /** Match score after the importance boost (higher is better). */
  score: number
  /** Raw PageRank value of the file (sums to 1 across the index). */
  importance: number
  summary: string
  symbols: string[]
  symbolLines?: SymbolLine[]
  lang: string
  lines: number
  tokens: number
  imports?: string[]
  matched: FindMatchField[]
}

function baseName(path: string): string {
  const at = path.lastIndexOf('/')
  return at === -1 ? path : path.slice(at + 1)
}

function stripExtension(name: string): string {
  const at = name.lastIndexOf('.')
  return at <= 0 ? name : name.slice(0, at)
}

function normalizeFilePath(value: string): string {
  let path = value.trim().replace(/\\/g, '/')
  if (path.startsWith('./')) path = path.slice(2)
  const normalized = posix.normalize(path)
  return normalized === '.' ? '' : normalized.replace(/^\.\//, '')
}

interface TermScore {
  score: number
  fields: FindMatchField[]
}

function scoreTerm(file: FileEntry, term: string): TermScore {
  const path = file.path.toLowerCase()
  const base = baseName(path)
  const baseNoExt = stripExtension(base)
  const fields = new Set<FindMatchField>()
  let score = 0
  const consider = (value: number, field: FindMatchField): void => {
    if (value <= 0) return
    fields.add(field)
    if (value > score) score = value
  }
  if (path === term) consider(120, 'path')
  else if (baseNoExt === term) consider(100, 'path')
  else if (base === term) consider(90, 'path')
  else if (baseNoExt.startsWith(term)) consider(70, 'path')
  else if (base.startsWith(term)) consider(65, 'path')
  else if (path.startsWith(term)) consider(60, 'path')
  else if (path.includes(term)) consider(35, 'path')
  for (const symbol of file.symbols) {
    const lower = symbol.toLowerCase()
    if (lower === term) consider(85, 'symbol')
    else if (lower.startsWith(term)) consider(55, 'symbol')
    else if (lower.includes(term)) consider(30, 'symbol')
  }
  if (file.summary.toLowerCase().includes(term)) consider(15, 'summary')
  return { score, fields: [...fields] }
}

function findFileEntry(files: FileEntry[], wanted: string): FileEntry | undefined {
  const exact = files.find((file) => file.path === wanted)
  if (exact !== undefined) return exact
  const lower = wanted.toLowerCase()
  const insensitive = files.filter((file) => file.path.toLowerCase() === lower)
  if (insensitive.length === 1) return insensitive[0]
  if (insensitive.length > 1) return undefined
  const suffix = files.filter((file) => file.path.toLowerCase().endsWith(`/${lower}`))
  return suffix.length === 1 ? suffix[0] : undefined
}

function toFindHit(
  file: FileEntry,
  score: number,
  importance: number,
  matched: FindMatchField[],
): FindHit {
  return {
    path: file.path,
    score,
    importance,
    summary: file.summary,
    symbols: file.symbols,
    ...(file.symbolLines !== undefined ? { symbolLines: file.symbolLines } : {}),
    lang: file.lang,
    lines: file.lines,
    tokens: file.tokens,
    ...(file.imports !== undefined ? { imports: file.imports } : {}),
    matched,
  }
}

/**
 * Search the index by path, symbol, and summary (case-insensitive). All
 * whitespace-separated query terms must match at least one field. Results are
 * ordered by match score combined with import-graph importance.
 *
 * With `opts.file`, the query is ignored and the single matching file entry
 * (description + symbol list) is returned, or `[]` when it is absent or
 * ambiguous. `opts.file` accepts a workspace-relative path, and falls back to
 * a unique case-insensitive or suffix match.
 */
export function findEntries(
  files: FileEntry[],
  query: string,
  opts: { file?: string; limit?: number } = {},
): FindHit[] {
  const importance = computeImportance(files)
  let maxImportance = 0
  for (const value of Object.values(importance)) {
    if (value > maxImportance) maxImportance = value
  }
  const importanceOf = (path: string): number => importance[path] ?? 0
  const normalizedImportance = (path: string): number =>
    maxImportance > 0 ? importanceOf(path) / maxImportance : 0

  if (opts.file !== undefined) {
    const wanted = normalizeFilePath(opts.file)
    if (wanted === '') return []
    const file = findFileEntry(files, wanted)
    if (file === undefined) return []
    return [toFindHit(file, 1, importanceOf(file.path), ['path'])]
  }

  const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== '')
  if (terms.length === 0) return []
  const scored: Array<{ file: FileEntry; score: number; matched: FindMatchField[] }> = []
  for (const file of files) {
    let total = 0
    const matched = new Set<FindMatchField>()
    let allTerms = true
    for (const term of terms) {
      const result = scoreTerm(file, term)
      if (result.score === 0) {
        allTerms = false
        break
      }
      total += result.score
      for (const field of result.fields) matched.add(field)
    }
    if (!allTerms) continue
    const score = total * (1 + 0.25 * normalizedImportance(file.path))
    scored.push({ file, score, matched: [...matched] })
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const byImportance = importanceOf(b.file.path) - importanceOf(a.file.path)
    if (byImportance !== 0) return byImportance
    return a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0
  })
  const limit = opts.limit !== undefined && opts.limit > 0 ? Math.floor(opts.limit) : DEFAULT_FIND_LIMIT
  return scored
    .slice(0, limit)
    .map((item) => toFindHit(item.file, item.score, importanceOf(item.file.path), item.matched))
}

// ── focused map ───────────────────────────────────────────────────────────

/** Default token budget for {@link buildFocusedMap}. */
export const DEFAULT_FOCUS_BUDGET_TOKENS = 800

/** Options for {@link buildFocusedMap}. */
export interface FocusMapOptions {
  /** Path, directory prefix, symbol, or text to focus on. */
  focus?: string
  /** Token budget for the whole rendered map (default 800). */
  budgetTokens?: number
  /** Paths touched recently; ranked first when no focus is given. */
  recentPaths?: string[]
}

/** Token estimate used by the scanner and focused map (UTF-8 bytes / 4). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 4))
}

function normalizeFocus(value: string | undefined): string | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === './' || trimmed === '*') return null
  let path = trimmed.replace(/\\/g, '/')
  if (path.startsWith('./')) path = path.slice(2)
  return path === '' || path === '.' ? null : path
}

function shorten(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
}

function focusLine(file: FileEntry): string {
  const parts = [`${file.lines} lines`]
  const symbols = file.symbols.slice(0, 6).join(', ')
  if (symbols !== '') parts.push(symbols)
  if (file.summary !== '') parts.push(file.summary)
  return `- \`${file.path}\` — ${parts.join(' · ')}`
}

function omissionLine(count: number, budget: number): string {
  return `… ${count} more file(s) omitted (budget ${budget} tokens)`
}

/** Trim text to a UTF-8 byte ceiling without splitting a code point. */
function fitToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  if (maxBytes <= 0) return ''
  let used = 0
  let out = ''
  for (const char of text) {
    const bytes = Buffer.byteLength(char, 'utf8')
    if (used + bytes > maxBytes) break
    out += char
    used += bytes
  }
  return out
}

/**
 * Render a budgeted, focused map. Focus picks files by path/symbol/summary
 * (and path prefix), adds one-hop import neighbours, and ranks recently
 * touched paths highly. Without a focus, every file is ranked by freshness
 * and importance. Output is plain Markdown lines similar to the full map and
 * is guaranteed to stay within `budgetTokens` per {@link estimateTokens}.
 */
export function buildFocusedMap(files: FileEntry[], opts: FocusMapOptions = {}): string {
  const requestedBudget = opts.budgetTokens
  const budget = requestedBudget !== undefined && Number.isFinite(requestedBudget) && requestedBudget > 0
    ? Math.floor(requestedBudget)
    : DEFAULT_FOCUS_BUDGET_TOKENS
  const budgetBytes = budget * 4
  const focus = normalizeFocus(opts.focus)
  const recent = new Set(
    (opts.recentPaths ?? []).map(normalizeFilePath).filter((path) => path !== ''),
  )
  const importance = computeImportance(files)
  let maxImportance = 0
  for (const value of Object.values(importance)) {
    if (value > maxImportance) maxImportance = value
  }
  const importanceNorm = (path: string): number =>
    maxImportance > 0 ? (importance[path] ?? 0) / maxImportance : 0
  const fileByPath = new Map(files.map((file) => [file.path, file]))
  const candidates = new Map<string, { file: FileEntry; rank: number }>()
  const raise = (file: FileEntry, rank: number): void => {
    const existing = candidates.get(file.path)
    if (existing === undefined || rank > existing.rank) candidates.set(file.path, { file, rank })
  }

  if (focus === null) {
    for (const file of files) {
      let rank = 1 + importanceNorm(file.path) * 100
      if (recent.has(file.path)) rank += 500
      raise(file, rank)
    }
  } else {
    const primary = new Set<string>()
    const hits = findEntries(files, focus, { limit: Math.max(1, files.length) })
    for (const hit of hits) {
      primary.add(hit.path)
      const file = fileByPath.get(hit.path)
      if (file !== undefined) raise(file, 1000 + Math.min(400, hit.score) + importanceNorm(hit.path) * 50)
    }
    for (const file of files) {
      if (file.path === focus || file.path.startsWith(focus.endsWith('/') ? focus : `${focus}/`)) {
        if (primary.has(file.path)) continue
        primary.add(file.path)
        raise(file, 950 + importanceNorm(file.path) * 50)
      }
    }
    const importers = new Map<string, string[]>()
    for (const file of files) {
      for (const target of file.imports ?? []) {
        const list = importers.get(target)
        if (list === undefined) importers.set(target, [file.path])
        else list.push(file.path)
      }
    }
    for (const path of primary) {
      const file = fileByPath.get(path)
      if (file === undefined) continue
      for (const target of file.imports ?? []) {
        const related = fileByPath.get(target)
        if (related !== undefined) raise(related, 200 + importanceNorm(related.path) * 50)
      }
      for (const importer of importers.get(path) ?? []) {
        const related = fileByPath.get(importer)
        if (related !== undefined) raise(related, 150 + importanceNorm(related.path) * 50)
      }
    }
    for (const path of recent) {
      const file = fileByPath.get(path)
      if (file !== undefined) raise(file, 300 + importanceNorm(file.path) * 50)
    }
  }

  const ordered = [...candidates.values()].sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank
    return a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0
  })
  const focusLabel = focus === null ? '(all files)' : shorten(focus, 80)
  const header = `# Focused Map\nFocus: ${focusLabel} · ${files.length} file(s) indexed · ${ordered.length} selected · budget ${budget} tokens`
  if (ordered.length === 0) {
    const message = focus === null ? 'No files indexed.' : `No files match "${shorten(focus, 80)}".`
    return fitToBytes(`${header}\n${message}`, budgetBytes)
  }

  const lines = ordered.map((candidate) => focusLine(candidate.file))
  const fitted: string[] = []
  let usedBytes = Buffer.byteLength(header, 'utf8') + 1
  for (let i = 0; i < lines.length; i++) {
    const line = `${lines[i]}\n`
    const lineBytes = Buffer.byteLength(line, 'utf8')
    const omittedAfter = lines.length - i - 1
    const reserve = omittedAfter > 0
      ? Buffer.byteLength(`${omissionLine(omittedAfter, budget)}\n`, 'utf8')
      : 0
    if (usedBytes + lineBytes + reserve > budgetBytes) break
    fitted.push(line)
    usedBytes += lineBytes
  }
  let omitted = lines.length - fitted.length
  const assemble = (): string =>
    `${header}\n${fitted.join('')}${omitted > 0 ? `${omissionLine(omitted, budget)}\n` : ''}`
  let text = assemble()
  while (fitted.length > 0 && Buffer.byteLength(text, 'utf8') > budgetBytes) {
    fitted.pop()
    omitted++
    text = assemble()
  }
  return fitToBytes(text, budgetBytes)
}

// ── Merkle freshness ──────────────────────────────────────────────────────

const EMPTY_MERKLE_ROOT = sha256Hex('dsh-openwolf:merkle:empty')

function merkleRoot(entries: ReadonlyArray<{ path: string; hash?: string }>): string {
  if (entries.length === 0) return EMPTY_MERKLE_ROOT
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  let level = sorted.map((entry) => sha256Hex(`file:${entry.path}\u0000${entry.hash ?? ''}`))
  while (level.length > 1) {
    const next: string[] = []
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!
      const right = level[i + 1]
      next.push(right === undefined ? left : sha256Hex(`node:${left}${right}`))
    }
    level = next
  }
  return level[0]!
}

/**
 * Merkle root over sorted leaves of `(workspace path, content hash)`. The
 * result is order-independent, changes when a file is added/removed/renamed,
 * and changes when a content hash changes; files without a hash get an empty
 * hash marker (use {@link compareIndexToStats} to spot those).
 */
export function contentRootHash(files: FileEntry[]): string {
  return merkleRoot(files)
}

/** A stat (and optionally content-hash) snapshot for one workspace path. */
export interface FileStatSnapshot {
  path: string
  size?: number
  mtimeMs?: number
  hash?: string
}

/** Result of comparing a durable index against current snapshots. */
export interface FreshnessReport {
  /** True when stat size/mtime and any provided content hashes all agree. */
  fresh: boolean
  /** Indexed files whose current size or mtime differs. */
  changed: string[]
  /** Current paths absent from the index. */
  added: string[]
  /** Indexed paths absent from the current snapshot set. */
  removed: string[]
  /** Common files whose provided content hash differs from the index hash. */
  contentChanged: string[]
  /** Indexed files that carry no content hash (cannot be Merkle-verified). */
  missingHash: string[]
  /** Merkle root of the indexed entries. */
  rootHash: string
  /** Merkle root of current hashes, or null unless every current file has one. */
  currentRootHash: string | null
  /** mtime tolerance used, in milliseconds. */
  toleranceMs: number
}

/**
 * Compare an index with current snapshots. Stat checks use size and mtime
 * (mtime abs delta >= tolerance counts as changed, matching the scanner's
 * reuse rule); content hashes are compared only when the snapshot provides
 * one. Paths in the snapshot but not in the index are reported as added, and
 * missing indexed paths are reported as removed. `fresh` is false when any
 * of changed/added/removed/contentChanged is non-empty; `missingHash` is
 * informational because a stat-fresh index can still lack hashes.
 */
export function compareIndexToStats(
  indexed: FileEntry[],
  current: readonly FileStatSnapshot[],
  toleranceMs = 1,
): FreshnessReport {
  const indexedByPath = new Map(indexed.map((file) => [file.path, file]))
  const currentByPath = new Map<string, FileStatSnapshot>()
  for (const snapshot of current) currentByPath.set(snapshot.path, snapshot)
  const changed: string[] = []
  const removed: string[] = []
  const contentChanged: string[] = []
  const missingHash: string[] = []

  for (const file of indexed) {
    if (file.hash === undefined) missingHash.push(file.path)
    const snapshot = currentByPath.get(file.path)
    if (snapshot === undefined) {
      removed.push(file.path)
      continue
    }
    if (snapshot.size !== undefined && snapshot.size !== file.size) changed.push(file.path)
    else if (
      snapshot.mtimeMs !== undefined &&
      file.mtimeMs !== undefined &&
      Math.abs(snapshot.mtimeMs - file.mtimeMs) >= toleranceMs
    ) changed.push(file.path)
    if (snapshot.hash !== undefined && snapshot.hash !== file.hash) contentChanged.push(file.path)
  }
  const added: string[] = []
  for (const snapshot of current) {
    if (!indexedByPath.has(snapshot.path)) added.push(snapshot.path)
  }

  const allCurrentHashes = current.every((snapshot) => snapshot.hash !== undefined)
  const currentRootHash = allCurrentHashes
    ? merkleRoot(current.map((snapshot) => ({ path: snapshot.path, hash: snapshot.hash })))
    : null

  changed.sort()
  added.sort()
  removed.sort()
  contentChanged.sort()
  missingHash.sort()
  return {
    fresh: changed.length === 0 && added.length === 0 && removed.length === 0 && contentChanged.length === 0,
    changed,
    added,
    removed,
    contentChanged,
    missingHash,
    rootHash: contentRootHash(indexed),
    currentRootHash,
    toleranceMs,
  }
}

function safeWorkspacePath(root: string, path: string): string | null {
  const rel = normalizeFilePath(path)
  if (rel === '' || rel === '..' || rel.startsWith('../') || rel.startsWith('/')) return null
  if (/^[A-Za-z]:[\\/]/.test(rel)) return null
  return `${root.replace(/[\\/]+$/, '')}/${rel}`
}

/** Stat the given workspace-relative paths; missing/non-file paths are skipped. */
export async function statSnapshot(root: string, paths: readonly string[]): Promise<FileStatSnapshot[]> {
  const out: FileStatSnapshot[] = []
  for (const path of [...paths].sort()) {
    const rel = normalizeFilePath(path)
    const abs = safeWorkspacePath(root, rel)
    if (abs === null) continue
    try {
      const info = await stat(abs)
      if (!info.isFile()) continue
      out.push({ path: rel, size: info.size, mtimeMs: info.mtimeMs })
    } catch {
      // Missing file: omitted from the snapshot (shows up as removed/changed).
    }
  }
  return out
}

/**
 * Read the given workspace-relative paths and include SHA-256 content hashes;
 * missing/non-file paths are skipped.
 */
export async function contentSnapshot(root: string, paths: readonly string[]): Promise<FileStatSnapshot[]> {
  const out: FileStatSnapshot[] = []
  for (const path of [...paths].sort()) {
    const rel = normalizeFilePath(path)
    const abs = safeWorkspacePath(root, rel)
    if (abs === null) continue
    try {
      const [info, buffer] = await Promise.all([stat(abs), readFile(abs)])
      if (!info.isFile()) continue
      out.push({ path: rel, size: info.size, mtimeMs: info.mtimeMs, hash: sha256Hex(buffer) })
    } catch {
      // Missing file: omitted from the snapshot.
    }
  }
  return out
}

/**
 * Convenience freshness check for the paths already in an index. This cannot
 * detect files added after the scan; pass a full snapshot (for example from
 * `statSnapshot` over a fresh `walkFiles` result) to
 * {@link compareIndexToStats} when additions matter.
 */
export async function checkIndexFreshness(
  root: string,
  indexed: FileEntry[],
  opts: { toleranceMs?: number; withContent?: boolean } = {},
): Promise<FreshnessReport> {
  const paths = indexed.map((file) => file.path)
  const snapshots = opts.withContent === true
    ? await contentSnapshot(root, paths)
    : await statSnapshot(root, paths)
  return compareIndexToStats(indexed, snapshots, opts.toleranceMs)
}
