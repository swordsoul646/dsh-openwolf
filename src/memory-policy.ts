/**
 * Memory write policy: decides whether a model-issued memory write is allowed,
 * requires user approval, or is refused. The plugin exposes this through the
 * DSH `tools/pre-execute` hook: `auto` keeps the historical behavior,
 * `approve` asks the native approval flow, and `manual` reserves writes for the
 * user (CLI commands or direct file edits).
 *
 * @module dsh-openwolf/memory-policy
 */

/** How memory writes from the model are gated. */
export type MemoryWriteMode = 'auto' | 'approve' | 'manual'

/** One gate decision for a tool call. */
export type MemoryWriteGate =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; reason: string; displayReason: { en: string; zh: string } }

/** Longest detail shown in an approval prompt. */
const MAX_DETAIL_CHARS = 240

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > MAX_DETAIL_CHARS ? `${oneLine.slice(0, MAX_DETAIL_CHARS - 1)}…` : oneLine
}

/**
 * Describe a memory write, or return null when the call is not a write.
 * `wolf_bug` without an `error` is a search, so it is not gated.
 */
export function describeMemoryWrite(
  toolName: string,
  args: Record<string, unknown> | undefined,
): string | null {
  const target = args?.target === 'workspace' ? 'workspace total memory' : 'current scope'
  if (toolName === 'wolf_learn') {
    const section = typeof args?.section === 'string' && args.section !== '' ? args.section : 'Preferences'
    const entry = typeof args?.entry === 'string' ? args.entry : ''
    if (entry === '') return null
    return `${target}: cerebrum.md §${clip(section)}: ${clip(entry)}`
  }
  if (toolName === 'wolf_bug') {
    const error = typeof args?.error === 'string' ? args.error : ''
    if (error === '') return null // search mode is a read
    const fix = typeof args?.fix === 'string' ? args.fix : ''
    return `${target}: buglog.json: ${clip(error)}${fix === '' ? '' : ` → ${clip(fix)}`}`
  }
  return null
}

/** Gate one tool call. Non-memory tools and read-only `wolf_bug` searches allow. */
export function memoryWriteGate(
  mode: MemoryWriteMode,
  toolName: string,
  args: Record<string, unknown> | undefined,
): MemoryWriteGate {
  if (mode === 'auto') return { kind: 'allow' }
  const detail = describeMemoryWrite(toolName, args)
  if (detail === null) return { kind: 'allow' }
  if (mode === 'manual') {
    return {
      kind: 'deny',
      reason:
        'Memory writes are disabled for the model (memoryWriteMode=manual). Do not call wolf_learn or wolf_bug to write; '
        + 'ask the user to record it with `/wolf-cli memory add ...` or `/wolf-cli memory bug ...`, '
        + 'or to edit .dshwolf/cerebrum.md / buglog.json directly. '
        + 'Searching existing bugs with wolf_bug (no `error`) is still allowed.',
    }
  }
  return {
    kind: 'ask',
    reason: `Approve writing to project memory? ${detail}`,
    displayReason: {
      en: `Record in project memory?\n${detail}`,
      zh: `写入项目记忆？\n${detail}`,
    },
  }
}
