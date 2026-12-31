/**
 * DSH profile diagnostics for the dsh-openwolf bundle.
 *
 * A profile that lists this package in `dsh.profile.bundles` already gets the
 * `openwolf` row from the bundle's own `cordis.patch.yml`. If the same
 * profile's `cordis.patch.yml` still carries an old
 * `- insert: - id: openwolf name: '@frankrwu/dsh-openwolf'`, the composed
 * profile has two rows with id `openwolf`. `dsh-settings` then compares the
 * first (config-less) row against a written config and rejects every save
 * ("保存被拒绝"). The upstream `dsh-openwolf` package is also mutually
 * exclusive with this one: both insert id `openwolf` and register the same
 * `wolf_*` tools.
 */
import { existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isMap, isSeq, parseDocument } from 'yaml'

/** The profile patch this module inspects. */
export const PATCH_FILENAME = 'cordis.patch.yml'

/** The upstream package this project forks from; the two cannot share a profile. */
export const UPSTREAM_PACKAGE = 'dsh-openwolf'

/** Row id both packages insert. */
export const OPENWOLF_ROW_ID = 'openwolf'

const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }

/** One removable stale insert row (or the whole single-row insert item). */
export interface StaleInsert {
  /** 1-based first line of the removed block. */
  line: number
  /** 1-based last line of the removed block. */
  endLine: number
  /** True when the whole top-level `- insert:` item goes away. */
  wholeItem: boolean
}

/** A half-open character range to delete from the original file text. */
export interface RemovalRange {
  start: number
  end: number
}

/** Result of scanning profile patch text for the cases this tool fixes. */
export interface PatchAnalysis {
  /** Insert rows for this package that duplicate its bundle layer. */
  staleInserts: StaleInsert[]
  /** Character ranges that remove those rows; empty when the file needs manual help. */
  removals: RemovalRange[]
  /** 1-based lines of profile patch insert rows naming the upstream package. */
  upstreamRows: number[]
  /** Set when the patch could not be safely analysed or edited. */
  problem?: string
}

/** Read-only diagnosis of one DSH profile. */
export interface ProfileDiagnosis {
  name: string
  dir: string
  patchPath: string
  /** True when this package is both a dependency and a selected bundle. */
  wired: boolean
  /** True when the upstream package is a dependency or a selected bundle. */
  upstreamWired: boolean
  staleInserts: StaleInsert[]
  upstreamRows: number[]
  /** True when both this package and the upstream package are present. */
  mutualExclusion: boolean
  removals: RemovalRange[]
  problem?: string
}

/** Outcome of one profile clean run (preview when `written` is false). */
export interface CleanResult {
  name: string
  patchPath: string
  stale: StaleInsert[]
  removed: number
  written: boolean
  backupPath?: string
  mutualExclusion: boolean
  upstreamRows: number[]
  problem?: string
}

/** Outcome of the automatic repair the settings page triggers on a rejected save. */
export interface RepairResult {
  /** True when stale duplicate insert rows were removed from the patch. */
  repaired: boolean
  /** Number of removed insert rows. */
  removed: number
  /** Backup of the patch taken before the removal. */
  backupPath?: string
  /** Set when the patch could not be analysed or safely edited. */
  problem?: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1
  const limit = Math.min(Math.max(offset, 0), text.length)
  for (let i = 0; i < limit; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function nodeSpan(node: unknown): { start: number; nodeEnd: number } | undefined {
  if (node === null || typeof node !== 'object') return undefined
  const range: unknown = (node as { range?: unknown }).range
  if (!Array.isArray(range) || typeof range[0] !== 'number') return undefined
  const nodeEnd = typeof range[2] === 'number' ? range[2] : typeof range[1] === 'number' ? range[1] : undefined
  if (nodeEnd === undefined || nodeEnd < range[0]) return undefined
  return { start: range[0], nodeEnd }
}

/**
 * Turn a YAML node into the exact full lines that carry it. Returns undefined
 * for flow-style rows whose line also holds other content, so a cleanup can
 * never corrupt a one-line `insert: [...]` list.
 */
function lineRemoval(text: string, span: { start: number; nodeEnd: number }): RemovalRange | undefined {
  const lineStart = text.lastIndexOf('\n', span.start - 1) + 1
  const prefix = text.slice(lineStart, span.start)
  if (!/^[ \t]*(?:-[ \t]+)?$/.test(prefix)) return undefined
  // A block node's range end may already sit after its trailing newline
  // (at the start of the next line); otherwise it is inside the last line.
  let lineEnd: number
  let suffix: string
  if (span.nodeEnd > span.start && text[span.nodeEnd - 1] === '\n') {
    lineEnd = span.nodeEnd
    suffix = ''
  } else {
    const newline = text.indexOf('\n', span.nodeEnd)
    lineEnd = newline === -1 ? text.length : newline + 1
    suffix = text.slice(span.nodeEnd, newline === -1 ? text.length : newline)
  }
  if (!/^[ \t]*(?:#.*)?$/.test(suffix)) return undefined
  return { start: lineStart, end: lineEnd }
}

/**
 * Scan profile patch text for stale own-package inserts and upstream rows.
 * Pure: no filesystem access, so the CLI and tests share one implementation.
 */
export function analyzePatch(
  text: string,
  options: { ownPackage: string; bundleInsertsRow: boolean },
): PatchAnalysis {
  const result: PatchAnalysis = { staleInserts: [], removals: [], upstreamRows: [] }
  if (text.trim() === '') return result
  let doc
  try {
    doc = parseDocument(text, { customTags: [JS_TAG as never] })
  } catch (error) {
    result.problem = `${PATCH_FILENAME} could not be parsed: ${messageOf(error)}`
    return result
  }
  if (doc.errors.length > 0) {
    result.problem = `${PATCH_FILENAME} is not valid YAML: ${doc.errors[0]!.message}`
    return result
  }
  const root = doc.contents
  if (!isSeq(root)) {
    result.problem = `${PATCH_FILENAME} is not a YAML sequence`
    return result
  }
  if (root.flow) {
    result.problem = `${PATCH_FILENAME} uses a flow-style top level; fix stale inserts by hand`
    return result
  }
  for (const item of root.items) {
    if (!isMap(item)) continue
    const insert = item.get('insert')
    if (!isSeq(insert)) continue
    const rows: Array<{ get(key: string): unknown }> = []
    for (const row of insert.items) {
      if (isMap(row)) rows.push(row)
    }
    for (const row of rows) {
      if (String(row.get('name')) !== UPSTREAM_PACKAGE) continue
      const span = nodeSpan(row)
      if (span !== undefined) result.upstreamRows.push(lineNumberAt(text, span.start))
    }
    if (!options.bundleInsertsRow) continue
    const matching = rows.filter(
      (row) => String(row.get('id')) === OPENWOLF_ROW_ID && String(row.get('name')) === options.ownPackage,
    )
    if (matching.length === 0) continue
    if (matching.length === rows.length) {
      // The whole item exists only to duplicate this package's bundle row.
      const span = nodeSpan(item)
      const removal = span === undefined ? undefined : lineRemoval(text, span)
      if (span === undefined || removal === undefined) {
        result.problem = `stale insert at line ${span === undefined ? '?' : String(lineNumberAt(text, span.start))} needs manual removal`
        continue
      }
      result.staleInserts.push({
        line: lineNumberAt(text, span.start),
        endLine: lineNumberAt(text, Math.max(span.start, span.nodeEnd - 1)),
        wholeItem: true,
      })
      result.removals.push(removal)
    } else {
      for (const row of matching) {
        const span = nodeSpan(row)
        const removal = span === undefined ? undefined : lineRemoval(text, span)
        if (span === undefined || removal === undefined) {
          result.problem = `a stale insert row at line ${span === undefined ? '?' : String(lineNumberAt(text, span.start))} needs manual removal`
          continue
        }
        result.staleInserts.push({
          line: lineNumberAt(text, span.start),
          endLine: lineNumberAt(text, Math.max(span.start, span.nodeEnd - 1)),
          wholeItem: false,
        })
        result.removals.push(removal)
      }
    }
  }
  return result
}

/** Apply half-open character ranges to text, merging overlaps first. */
export function removeRanges(text: string, ranges: readonly RemovalRange[]): string {
  const sorted = [...ranges].sort((left, right) => left.start - right.start)
  const merged: RemovalRange[] = []
  for (const range of sorted) {
    const last = merged.at(-1)
    if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  let output = ''
  let cursor = 0
  for (const range of merged) {
    output += text.slice(cursor, range.start)
    cursor = range.end
  }
  output += text.slice(cursor)
  return output
}

/**
 * Whether the bundle layer of `packageName` installed in this profile inserts
 * `rowId`. Without this confirmation a profile insert may be the only way the
 * plugin is mounted, so it must not be treated as stale.
 */
export async function profileBundleInsertsRow(
  profileDir: string,
  packageName: string,
  rowId: string,
): Promise<boolean> {
  try {
    const packageDir = join(profileDir, 'node_modules', ...packageName.split('/'))
    const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string | string[] } }
    }
    const declared = manifest.dsh?.bundle?.patch
    const files = typeof declared === 'string' ? [declared] : Array.isArray(declared) ? declared : []
    for (const file of files) {
      if (typeof file !== 'string') continue
      const text = await readFile(join(packageDir, file), 'utf8')
      const doc = parseDocument(text, { customTags: [JS_TAG as never] })
      if (doc.errors.length > 0 || !isSeq(doc.contents)) continue
      for (const item of doc.contents.items) {
        if (!isMap(item)) continue
        const insert = item.get('insert')
        if (!isSeq(insert)) continue
        for (const row of insert.items) {
          if (isMap(row) && String(row.get('id')) === rowId) return true
        }
      }
    }
  } catch {
    // Unresolvable package: cannot confirm, so never treat the profile row as stale.
  }
  return false
}

/** Read-only diagnosis of one profile directory. Returns undefined when it has no manifest. */
async function diagnoseProfileDir(
  dir: string,
  name: string,
  ownPackage: string,
): Promise<ProfileDiagnosis | undefined> {
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>
  } catch {
    return undefined
  }
  const dependencies = (manifest.dependencies ?? {}) as Record<string, unknown>
  const profile = (manifest.dsh as { profile?: { bundles?: unknown } } | undefined)?.profile
  const bundles = Array.isArray(profile?.bundles)
    ? profile.bundles.filter((bundle): bundle is string => typeof bundle === 'string')
    : []
  const wired = dependencies[ownPackage] !== undefined && bundles.includes(ownPackage)
  const upstreamWired = dependencies[UPSTREAM_PACKAGE] !== undefined || bundles.includes(UPSTREAM_PACKAGE)
  const patchPath = join(dir, PATCH_FILENAME)
  let text = ''
  let problem: string | undefined
  if (existsSync(patchPath)) {
    try {
      text = await readFile(patchPath, 'utf8')
    } catch (error) {
      problem = `cannot read ${PATCH_FILENAME}: ${messageOf(error)}`
    }
  }
  const bundleInsertsRow = wired && await profileBundleInsertsRow(dir, ownPackage, OPENWOLF_ROW_ID)
  const analysis = problem === undefined
    ? analyzePatch(text, { ownPackage, bundleInsertsRow })
    : { staleInserts: [], removals: [], upstreamRows: [] }
  const finalProblem = problem ?? analysis.problem
  return {
    name,
    dir,
    patchPath,
    wired,
    upstreamWired,
    staleInserts: analysis.staleInserts,
    upstreamRows: analysis.upstreamRows,
    mutualExclusion: wired && (upstreamWired || analysis.upstreamRows.length > 0),
    removals: analysis.removals,
    ...(finalProblem !== undefined ? { problem: finalProblem } : {}),
  }
}

/** Read-only diagnosis of one profile. Returns undefined when it has no manifest. */
export async function diagnoseProfile(
  profilesDir: string,
  name: string,
  ownPackage: string,
): Promise<ProfileDiagnosis | undefined> {
  return diagnoseProfileDir(join(profilesDir, name), name, ownPackage)
}

/** Remove the given ranges from a patch, verifying the result, after backing it up. */
async function applyRemovals(
  patchPath: string,
  removals: readonly RemovalRange[],
  ownPackage: string,
): Promise<string> {
  const text = await readFile(patchPath, 'utf8')
  const next = removeRanges(text, removals)
  const verify = analyzePatch(next, { ownPackage, bundleInsertsRow: true })
  if (verify.problem !== undefined || verify.staleInserts.length > 0) {
    throw new Error(`cleanup verification failed: ${verify.problem ?? 'stale insert still present'}`)
  }
  const fileStat = await stat(patchPath)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = `${patchPath}.bak-${stamp}`
  await writeFile(backupPath, text, { encoding: 'utf8', mode: fileStat.mode & 0o777 })
  await writeFile(patchPath, next, 'utf8')
  return backupPath
}

/**
 * Repair one profile directory for the automatic settings-page recovery: remove
 * stale duplicate inserts of this package from its cordis.patch.yml, after a
 * backup. A no-op unless the package is a selected bundle that inserts the row
 * and the patch really duplicates it, so an unrelated rejected save is untouched.
 */
export async function repairProfileDir(profileDir: string, ownPackage: string): Promise<RepairResult> {
  const diagnosis = await diagnoseProfileDir(profileDir, basename(profileDir), ownPackage)
  if (diagnosis === undefined) return { repaired: false, removed: 0 }
  if (diagnosis.staleInserts.length === 0) {
    return {
      repaired: false,
      removed: 0,
      ...(diagnosis.problem !== undefined ? { problem: diagnosis.problem } : {}),
    }
  }
  const backupPath = await applyRemovals(diagnosis.patchPath, diagnosis.removals, ownPackage)
  return { repaired: true, removed: diagnosis.staleInserts.length, backupPath }
}

/**
 * Preview or apply the stale-insert cleanup for one profile. With `write`,
 * backs up `cordis.patch.yml` next to itself before replacing it.
 */
export async function cleanProfile(
  profilesDir: string,
  name: string,
  options: { ownPackage: string; write?: boolean },
): Promise<CleanResult | undefined> {
  const diagnosis = await diagnoseProfile(profilesDir, name, options.ownPackage)
  if (diagnosis === undefined) return undefined
  const base: CleanResult = {
    name,
    patchPath: diagnosis.patchPath,
    stale: diagnosis.staleInserts,
    removed: diagnosis.staleInserts.length,
    written: false,
    mutualExclusion: diagnosis.mutualExclusion,
    upstreamRows: diagnosis.upstreamRows,
    ...(diagnosis.problem !== undefined ? { problem: diagnosis.problem } : {}),
  }
  if (options.write !== true || diagnosis.staleInserts.length === 0) return base

  const backupPath = await applyRemovals(diagnosis.patchPath, diagnosis.removals, options.ownPackage)
  return { ...base, written: true, backupPath }
}
