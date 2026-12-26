/**
 * Rendering: turns a {@link CodeMap} into a compact Markdown map for model
 * context. The full code map stays in `.dshwolf/anatomy.md` and is returned by
 * `wolf_map`.
 *
 * @module dsh-openwolf/render
 */

import type { CodeMap } from './types.ts'

const MAX_SYMBOLS_INLINE = 6
const MAX_FILES_PER_DIR = 60
const MAX_DIRS = 40

/** Group files under a directory heading; files in the root go under `./`. */
export function renderMap(map: CodeMap, maxBytes: number): { text: string; truncated: boolean } {
  const lines: string[] = []
  const head = `# Code Map\nGenerated ${new Date(map.scannedAt).toISOString()} · ${map.totalFiles} files · ${map.totalLines} lines · ${(map.elapsedMs / 1000).toFixed(2)}s\n`
  lines.push(head.replace(/\n$/, ''))
  if ((map.scopes ?? []).length > 0) {
    lines.push(`Nested scopes excluded: ${map.scopes!.map((scope) => `${scope.path} (${scope.marker})`).join(', ')}`)
  }

  const dirGroups = new Map<string, typeof map.files>()
  for (const file of map.files) {
    const idx = file.path.lastIndexOf('/')
    const dir = idx === -1 ? '' : file.path.slice(0, idx)
    let group = dirGroups.get(dir)
    if (group === undefined) {
      group = []
      dirGroups.set(dir, group)
    }
    group.push(file)
  }

  const dirs = [...dirGroups.keys()].sort()
  for (const dir of dirs.slice(0, MAX_DIRS)) {
    const group = dirGroups.get(dir) ?? []
    lines.push('')
    lines.push(`## ${dir === '' ? './' : dir}`)
    for (const file of group.slice(0, MAX_FILES_PER_DIR)) {
      const sym = file.symbols.slice(0, MAX_SYMBOLS_INLINE).join(', ')
      const detail = [`${file.lines} lines`]
      if (sym !== '') detail.push(sym)
      if (file.summary !== '') detail.push(file.summary)
      lines.push(`- \`${file.path}\` — ${detail.join(' · ')}`)
    }
    if (group.length > MAX_FILES_PER_DIR) {
      lines.push(`- … ${group.length - MAX_FILES_PER_DIR} more file(s)`)
    }
  }
  if (dirs.length > MAX_DIRS) {
    lines.push(`\n… ${dirs.length - MAX_DIRS} more director${dirs.length - MAX_DIRS === 1 ? 'y' : 'ies'} not shown`)
  }
  if (map.truncated) {
    lines.push('\n⚠ scan hit the file budget; some files are not listed')
  }

  let text = lines.join('\n')
  let truncated = false
  if (text.length > maxBytes) {
    text = `${text.slice(0, maxBytes)}…\n(rendered map truncated at ${maxBytes} bytes)`
    truncated = true
  }
  return { text, truncated }
}
