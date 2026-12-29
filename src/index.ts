/**
 * dsh-openwolf — a compact code-map "second brain" for DeepSeek Harness.
 *
 * v0.2 adds the OpenWolf-class context core on top of the v0.1 code map:
 *
 * - `.dshwolf/` brain directory per workspace (STATUS, cerebrum, memory, buglog,
 *   token ledger, session state) — see {@link module:dsh-openwolf/brain}.
 * - Progressive session digest injected on `agent/created` (DSH >= 0.4, with
 *   `source`) via `agent.inject()`: state-file index, filled STATUS, top rules,
 *   `always` files and the OPENWOLF.md operating protocol; compaction survival
 *   via the `compact` source.
 * - Read/write interception on `tools/post-execute`: anatomy hints, ranged-read
 *   awareness, duplicate-read warn/deny modes, per-session state, and single
 *   file index refresh. Bash output governance uses the pre-cache original.
 * - Tools: `wolf_map`, `wolf_file`, `wolf_refresh` (v0.1) plus `wolf_init`,
 *   `wolf_scan`, `wolf_status`, `wolf_learn`, `wolf_bug`, `wolf_report`,
 *   `wolf_schedule`.
 *
 * Independent MIT implementation; the AGPL reference is used only as a
 * behavioral spec.
 *
 * @module dsh-openwolf
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import { defineTool, type PostToolDecision } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import Schema from '@deepseek-ai/schemastery'
import { watch, type FSWatcher } from 'chokidar'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import {
  scanCodebase, summarizeFile, analyzeFile, dirsFromFiles, refreshMapFromIndex, mergePartialMap,
  DEFAULT_IGNORE_PATTERNS, DEFAULT_SCOPE_MARKERS,
} from './scanner.ts'
import { renderMap } from './render.ts'
import {
  WolfBrain, isSensitiveFile, DEFAULT_BRAIN_DIR, estimateTokens, cerebrumSizeStatus,
  DEFAULT_SESSION_DIGEST_BUDGET_TOKENS, DEFAULT_RESCAN_INTERVAL_HOURS, DEFAULT_SYMBOL_THRESHOLD_TOKENS,
} from './brain.ts'
import {
  buildSessionDigestWithWarning, currentGitHead, anatomyStaleReason, extractTopRules, extractSection,
  DEFAULT_STATUS_DIGEST_BUDGET_TOKENS, type TokenEstimator,
} from './digest.ts'
import { applyImportGraph } from './query.ts'
import { governBashOutput, type BashCommandFamily } from './bash-governor.ts'
import { bundledSkills } from './skills.ts'
import { parseCron } from './cron.ts'
import {
  registerWolfCliCommand,
  type WolfCliCommandsService,
  type WolfCliWorkspaceResolution,
  type WolfCliWorkspaceTarget,
} from './cli-command.ts'
import { memoryWriteGate, type MemoryWriteMode } from './memory-policy.ts'
import { registerDashboardRoutes, type DashboardWorkspace } from './dashboard-routes.ts'
import type { CodeMap, FileEntry, ScanOptions, ScopeBoundary, SymbolBackend } from './types.ts'
import { isWorkspaceEnabled, type WorkspaceMode, type WorkspaceScope } from './workspace-scope.ts'
import {
  resolveWorkspaceInfo, workspaceInfoFrom, workspaceMemoryEnabled,
  workspaceMemoryPaths,
  type WorkspaceLike, type WorkspaceMemoryInfo, type WorkspaceMemoryMode, type WorkspaceRegistryLike,
} from './workspace-memory.ts'

/** Plugin display name used in diagnostics. */
export const name = 'dsh-openwolf'

/** Hard dependencies: the tool registry must exist before we register. */
export const inject = ['tools']

/**
 * Global tool names this plugin registers. The upstream `dsh-openwolf` package
 * (npm name `dsh-openwolf`) registers the same names, so both plugins cannot
 * run in one DSH profile.
 */
const WOLF_TOOL_NAMES = [
  'wolf_map', 'wolf_file', 'wolf_refresh', 'wolf_scan', 'wolf_init',
  'wolf_status', 'wolf_learn', 'wolf_bug', 'wolf_report', 'wolf_schedule',
] as const

/** User-facing configuration. */
export interface Config {
  /** Cap on the rendered map (bytes) returned by wolf_map. */
  maxMapBytes: number
  /** Files larger than this are listed but not opened. */
  maxFileBytes: number
  /** Hard cap on scanned files per workspace. */
  maxFiles: number
  /** Watch the workspace and refresh the map on changes. */
  watch: boolean
  /** Honor the workspace root `.gitignore`. */
  useGitignore: boolean
  /** Extra ignore patterns (gitignore-lite syntax). */
  ignore: string[]
  /** Include dot-files/dot-directories (`.git` is always excluded). */
  hidden: boolean
  /** Extract top-level symbols for map entries and digests. */
  symbols: boolean
  /** Symbol backend: `auto` (lezer when available) | `regex` | `lezer`. */
  symbolBackend: SymbolBackend
  /** Debounce (ms) for watcher-triggered rescans. */
  debounceMs: number
  /** Sort map files by `path` (ascending) or `size` (descending). */
  sortBy: 'path' | 'size'
  /** Enable the `.dshwolf/` brain (session digests, memory, buglog, ledger). */
  brainEnabled: boolean
  /** Cap on the injected session digest (tokens). */
  sessionDigestBudgetTokens: number
  /** Extra cap for the STATUS next-phase section inside the digest (tokens; 0 = total budget only). */
  statusDigestBudgetTokens: number
  /** Archive older STATUS Done entries when the file exceeds its state budget. */
  statusAutoArchive: boolean
  /** Newest Done entries kept live when archiving STATUS. */
  statusArchiveKeep: number
  /** Token threshold for the cerebrum size reminder (0 = use the per-workspace state budget). */
  cerebrumWarnTokens: number
  /** Anatomy scan freshness window (hours) before a staleness warning. */
  rescanIntervalHours: number
  /** Files above this estimated token count get symbol-level read hints. */
  symbolThresholdTokens: number
  /** Inject the session digest on session start. */
  digestEnabled: boolean
  /** Intercept `read` tool calls (repeated-read warnings + anatomy hints). */
  interceptReads: boolean
  /** Repeated full-file reads: `warn` (default), `deny` (block before read), or `off`. */
  duplicateReadMode: 'warn' | 'deny' | 'off'
  /** Re-inject the top Do-Not-Repeat rules every N tool calls (0 disables). */
  reinjectionInterval: number
  /** Bash/winbash output governance: off, suggest, or on. */
  bashOutputMode: 'off' | 'suggest' | 'on'
  /** Minimum original output size before Bash condensation is considered. */
  bashOutputThresholdTokens: number
  /** Minimum fraction of output tokens that must be saved before replacement. */
  bashOutputMinSavingsRatio: number
  /** Optional per-family overrides for Bash governance. */
  bashOutputFamilies: Record<string, 'off' | 'suggest' | 'on'>
  /** Intercept `write`/`edit` tool calls (action log + session tracking). */
  interceptWrites: boolean
  /** Snapshot session state on compaction (survival belt-and-braces). */
  compactionSurvival: boolean
  /** Register the bundled skills (wolf-security-audit, wolf-reframe). */
  skillsEnabled: boolean
  /** Auto-rescan cached roots every N minutes (0 = off). */
  autoRescanMinutes: number
  /** Master switch; false disables dsh-openwolf in every workspace. */
  enabled: boolean
  /** `all` = every workspace, `only` = listed workspaces, `except` = all but listed. */
  workspaceMode: WorkspaceMode
  /** Workspace root paths for `only` / `except` (`~` and surrounding quotes accepted). */
  workspaces: string[]
  /** DSH workspace ids for `only` / `except` (preferred when the session resolves to one). */
  workspaceIds: string[]
  /**
   * Workspace-level total memory for multi-folder workspaces: `auto` creates it
   * when an environment has ≥2 folder resources, `always` forces it, `never`
   * disables it.
   */
  workspaceMemory: WorkspaceMemoryMode
  /** How model-issued memory writes are gated: auto, approve, or manual. */
  memoryWriteMode: MemoryWriteMode
  /** Auto-archive stale memory.md rows when a session ends. */
  memoryAutoArchive: boolean
  /** Archive memory rows older than this many days. */
  memoryArchiveDays: number
  /** Always keep at least this many most recent memory rows. */
  memoryArchiveKeep: number
  /** Auto-archive stale bug records at the end of the first turn. */
  buglogAutoArchive: boolean
  /** Archive bug records older than this many days. */
  buglogArchiveDays: number
  /** Always keep at least this many most recent bug records. */
  buglogArchiveKeep: number
}

/**
 * Config schema — validated at load; defaults fill omitted fields.
 *
 * Every field is `.volatile()`: `dsh-settings` only exposes volatile fields in
 * its settings forms, and the settings panel edits these live without a
 * profile patch or a plugin restart. `apply` receives references and reads
 * them through {@link liveConfig}.
 */
export const Config: Schema<any, any> = Schema.object({
  maxMapBytes: Schema.number().min(512).max(1 << 20).default(16384).volatile(),
  maxFileBytes: Schema.number().min(1024).max(1 << 24).default(65536).volatile(),
  maxFiles: Schema.number().min(1).max(100000).default(4000).volatile(),
  watch: Schema.boolean().default(true).volatile(),
  useGitignore: Schema.boolean().default(true).volatile(),
  ignore: Schema.array(String).default([...DEFAULT_IGNORE_PATTERNS]).volatile(),
  hidden: Schema.boolean().default(false).volatile(),
  symbols: Schema.boolean().default(true).volatile(),
  symbolBackend: Schema.union(['auto', 'regex', 'lezer']).default('auto').volatile(),
  debounceMs: Schema.number().min(0).max(60000).default(1000).volatile(),
  sortBy: Schema.union(['path', 'size']).default('path').volatile(),
  brainEnabled: Schema.boolean().default(true).volatile(),
  sessionDigestBudgetTokens: Schema.number().min(128).max(1 << 15).default(DEFAULT_SESSION_DIGEST_BUDGET_TOKENS).volatile(),
  statusDigestBudgetTokens: Schema.number().min(0).max(1 << 15).default(DEFAULT_STATUS_DIGEST_BUDGET_TOKENS).volatile(),
  statusAutoArchive: Schema.boolean().default(true).description('Archive older STATUS Done entries when the file exceeds its state budget.').volatile(),
  statusArchiveKeep: Schema.number().min(1).max(1000).default(10).description('Newest Done entries kept live when archiving STATUS.').volatile(),
  cerebrumWarnTokens: Schema.number().min(0).max(1 << 15).default(2000).description('Token threshold for the cerebrum size reminder (0 = use the per-workspace state_budgets["cerebrum.md"]).').volatile(),
  rescanIntervalHours: Schema.number().min(0.1).max(24 * 30).default(DEFAULT_RESCAN_INTERVAL_HOURS).volatile(),
  symbolThresholdTokens: Schema.number().min(100).max(1 << 20).default(DEFAULT_SYMBOL_THRESHOLD_TOKENS).volatile(),
  digestEnabled: Schema.boolean().default(true).volatile(),
  interceptReads: Schema.boolean().default(true).volatile(),
  duplicateReadMode: Schema.union(['warn', 'deny', 'off']).default('warn').volatile(),
  reinjectionInterval: Schema.number().min(0).max(10_000).default(25).volatile(),
  bashOutputMode: Schema.union(['off', 'suggest', 'on']).default('on').volatile(),
  bashOutputThresholdTokens: Schema.number().min(100).max(1 << 20).default(2000).volatile(),
  bashOutputMinSavingsRatio: Schema.number().min(0).max(0.95).default(0.3).volatile(),
  bashOutputFamilies: Schema.dict(Schema.union(['off', 'suggest', 'on'])).default({}).volatile(),
  interceptWrites: Schema.boolean().default(true).volatile(),
  compactionSurvival: Schema.boolean().default(true).volatile(),
  skillsEnabled: Schema.boolean().default(true).volatile(),
  autoRescanMinutes: Schema.number().min(0).max(24 * 60).default(0).volatile(),
  enabled: Schema.boolean().default(true).description('Enable dsh-openwolf (master switch).').volatile(),
  workspaceMode: Schema.union(['all', 'only', 'except']).default('all').description('Workspace scope: all workspaces, only the listed ones, or all except the listed ones.').volatile(),
  workspaces: Schema.array(String).default([]).description('Workspace root paths used by workspaceMode (one path per entry; ~ is expanded).').volatile(),
  workspaceIds: Schema.array(String).default([]).description('DSH workspace ids used by workspaceMode (preferred over workspace paths when the session resolves to a workspace).').volatile(),
  workspaceMemory: Schema.union(['auto', 'always', 'never']).default('auto').description('Workspace-level total memory: auto (created when the workspace environment has two or more folders), always, or never.').volatile(),
  memoryWriteMode: Schema.union(['auto', 'approve', 'manual']).default('auto').description('Long-term memory write mode for wolf_learn/wolf_bug: auto (model may write), approve (ask before each write; shows the scope/workspace target), manual (model may not write cerebrum/buglog; wolf_status, automatic action logging and direct file edits are unaffected).').volatile(),
  memoryAutoArchive: Schema.boolean().default(true).description('Archive stale memory.md rows at the end of the first turn.').volatile(),
  memoryArchiveDays: Schema.number().min(1).max(3650).default(30).description('Archive memory rows older than this many days.').volatile(),
  memoryArchiveKeep: Schema.number().min(0).max(1000).default(20).description('Always keep at least this many most recent memory rows.').volatile(),
  buglogAutoArchive: Schema.boolean().default(true).description('Archive stale buglog records at the end of the first turn.').volatile(),
  buglogArchiveDays: Schema.number().min(1).max(3650).default(90).description('Archive bug records older than this many days.').volatile(),
  buglogArchiveKeep: Schema.number().min(0).max(1000).default(50).description('Always keep at least this many most recent bug records.').volatile(),
})

/** A volatile config field as the loader hands it to `apply`. */
interface ConfigRef<T> {
  get(): T
}

/** `Config` as delivered to `apply`: every field arrives as a live reference. */
type ConfigRefs = { [K in keyof Config]: ConfigRef<Config[K]> }

/**
 * Read volatile config references through a plain object of live getters, so
 * every `config.field` read returns the current value while the rest of the
 * plugin keeps working with ordinary values.
 */
function liveConfig(refs: ConfigRefs): Config {
  const values: Record<string, unknown> = {}
  for (const key of Object.keys(refs) as Array<keyof Config>) {
    Object.defineProperty(values, key, { enumerable: true, get: () => refs[key].get() })
  }
  return values as unknown as Config
}

/** Derive scan options from validated config. */
function scanOptionsOf(config: Config): ScanOptions {
  return {
    maxFiles: config.maxFiles,
    maxFileBytes: config.maxFileBytes,
    symbols: config.symbols,
    symbolBackend: config.symbolBackend,
    symbolThresholdTokens: config.symbolThresholdTokens,
    hidden: config.hidden,
    // The instruction file and the brain dir are infrastructure — both stay
    // out of the map.
    extraIgnore: [...config.ignore, 'AGENTS.md', DEFAULT_BRAIN_DIR],
    useGitignore: config.useGitignore,
    sortBy: config.sortBy,
    scopeMarkers: [...DEFAULT_SCOPE_MARKERS],
  }
}

/** Workspace root for one tool call: the agent's session cwd, else the process cwd. */
function resolveWorkspace(exec: { agent?: { session?: { header?: { cwd?: string } } } }): string {
  return exec.agent?.session?.header?.cwd ?? process.cwd()
}

/** Map cache entry with an optional active watcher. */
interface CacheEntry {
  map: CodeMap
  watcher: FSWatcher | null
}

/**
 * Session format generation at which producer-owned sources became mandatory.
 * Format v4 refuses the retired `{kind:'plugin', plugin}` wrapper, and the
 * refusal is sticky: the offending append poisons the live session, so every
 * later append (`turn/end`, projection cache) and the session delete fail too.
 */
const PRODUCER_OWNED_SESSION_FORMAT = 4

/** Producer-owned source kind this plugin attributes its own messages with. */
const PRODUCER_SOURCE_KIND = `plugin:${name}`

/** The slice of a live session needed to read its format generation. */
interface SessionFormatCarrier {
  header?: { version?: number }
}

/**
 * Session format generation recorded by one live session header, or `0` when
 * the header is missing or carries no integer generation (treated as pre-v4).
 */
function sessionFormatVersionOf(session: SessionFormatCarrier | undefined): number {
  const version = session?.header?.version
  return typeof version === 'number' && Number.isInteger(version) ? version : 0
}

/**
 * A user-role context message owned by this plugin.
 *
 * The attribution follows the session the message lands in: released v3
 * sessions keep the historical `{kind:'plugin', plugin}` wrapper (the v3→v4
 * reader rewrites it during migration), while v4 sessions — which refuse that
 * wrapper outright — are attributed with the producer-owned kind.
 *
 * @param text - the context text to inject.
 * @param session - the session receiving the message; omit only when the caller
 *   genuinely has no session, which yields the legacy (pre-v4) attribution.
 */
function wolfMessage(text: string, session?: SessionFormatCarrier) {
  const source = (
    sessionFormatVersionOf(session) >= PRODUCER_OWNED_SESSION_FORMAT
      ? { kind: PRODUCER_SOURCE_KIND }
      : { kind: 'plugin', plugin: name }
  ) as Parameters<typeof createUserMessage>[0]['source']
  return createUserMessage({
    content: [{ type: 'text', text }],
    source,
  })
}

/**
 * Whether a Session already has model-visible history.
 *
 * DSH persists a blank Session for the New Session page before the first
 * message, and restoring it announces the Agent as `resume` even though the
 * Session has never made a model request. Only a recorded `request/header`
 * proves history is intact. Hosts that do not expose `requestHeader()` keep
 * the old conservative resume skip.
 */
function sessionHasHistory(session: unknown): boolean {
  const carrier = session as { requestHeader?: () => unknown } | undefined
  if (typeof carrier?.requestHeader !== 'function') return true
  return carrier.requestHeader() !== undefined
}

/** Main plugin: registers the service internals, the brain, hooks, and tools. */
export function apply(ctx: Context, rawConfig: ConfigRefs) {
  // Upstream `dsh-openwolf` is mutually exclusive with this package: it inserts
  // the same `openwolf` row id and registers the same wolf_* tools. Refuse to
  // load on top of it instead of silently making every tool ambiguous.
  const alreadyRegistered = WOLF_TOOL_NAMES.filter((toolName) => ctx.tools.get(toolName) !== undefined)
  if (alreadyRegistered.length > 0) {
    throw new Error(
      `dsh-openwolf is mutually exclusive with the upstream "dsh-openwolf" plugin: `
      + `tool ${alreadyRegistered.join(', ')} is already registered. `
      + 'Keep only one of "@frankrwu/dsh-openwolf" and "dsh-openwolf" '
      + '(remove it through DSH: Plugins page or `dsh plugin --profile <name> remove <package>`), then restart DSH.',
    )
  }

  const config = liveConfig(rawConfig)
  const cache = new Map<string, CacheEntry>()
  const brains = new Map<string, WolfBrain>()
  const workspaceBrains = new Map<string, WolfBrain>()
  const rootWorkspace = new Map<string, WorkspaceMemoryInfo>()
  const timers = new Set<NodeJS.Timeout>()
  const toolCallCounts = new Map<string, number>()
  const selfReadWarned = new Map<string, Set<string>>()
  const memoryArchivePending = new Map<string, string>()
  const buglogArchivePending = new Map<string, { root: string; scope: boolean; workspace: boolean }>()
  const optsOf = (): ScanOptions => scanOptionsOf(config)

  // The plugin ships its own settings page (lib/client.js). Tell dsh-settings
  // not to expect an automatic form, when that optional service is present.
  ctx.inject(['settings'], (inner: any) => {
    inner.effect(() => inner.settings.configure({ auto: false }, ctx.fiber), 'openwolf: settings presentation')
  })

  /** Current workspace scope settings. */
  const workspaceScope = (): WorkspaceScope => ({
    enabled: config.enabled,
    mode: config.workspaceMode,
    workspaces: config.workspaces,
    workspaceIds: config.workspaceIds,
  })

  /** Whether dsh-openwolf operates in this workspace. */
  const workspaceEnabled = (root: string, workspaceId?: string): boolean =>
    isWorkspaceEnabled(root, workspaceScope(), process.platform, homedir(), workspaceId)

  /** Throw the tool-level disabled error for an out-of-scope workspace. */
  const assertWorkspaceEnabled = (root: string, workspaceId?: string): void => {
    if (!workspaceEnabled(root, workspaceId)) {
      throw new Error(`dsh-openwolf is disabled for workspace "${root}". Enable it in Settings → Plugins → OpenWolf (enabled / workspaceMode / workspaces / workspaceIds).`)
    }
  }

  /** Optional DSH workspace registry (`ctx.workspaceRegistry`). */
  const registryOf = (): WorkspaceRegistryLike | undefined =>
    ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined

  /** Resolve the DSH workspace context for a root/session (path fallback). */
  const workspaceInfoOf = async (root: string, sessionId = ''): Promise<WorkspaceMemoryInfo | undefined> => {
    let info: WorkspaceMemoryInfo | undefined
    try {
      info = await resolveWorkspaceInfo(registryOf(), sessionId, root)
    } catch {
      info = undefined
    }
    if (info !== undefined && root !== '') rootWorkspace.set(root, info)
    return info
  }

  /** Workspace targets for `/wolf-cli --workspace` / `--all`. */
  const resolveWolfCliWorkspaces = async (sessionId: string, cwd: string): Promise<WolfCliWorkspaceResolution> => {
    const toTarget = (info: WorkspaceMemoryInfo): WolfCliWorkspaceTarget => {
      const root = info.mainDirectory || info.folders[0] || ''
      return {
        id: info.id,
        title: info.title,
        root,
        folders: info.folders,
        dataDir: workspaceMemoryPaths(info.id).dataDir,
        totalMemoryActive: workspaceMemoryEnabled(config.workspaceMemory, info),
      }
    }
    const currentInfo = await workspaceInfoOf(cwd, sessionId)
    const currentRoot = currentInfo === undefined ? '' : (currentInfo.mainDirectory || currentInfo.folders[0] || '')
    const current = currentInfo !== undefined && currentRoot !== '' && workspaceEnabled(currentRoot, currentInfo.id)
      ? toTarget(currentInfo)
      : undefined
    const registry = registryOf()
    let workspaces: WorkspaceLike[] = []
    try {
      workspaces = registry?.list?.() ?? []
    } catch {
      workspaces = []
    }
    const all: WolfCliWorkspaceTarget[] = []
    for (const workspace of workspaces) {
      const info = workspaceInfoFrom(registry, workspace)
      if (info === undefined) continue
      const root = info.mainDirectory || info.folders[0] || ''
      if (root === '' || !workspaceEnabled(root, info.id)) continue
      all.push(toTarget(info))
    }
    return { ...(current !== undefined ? { current } : {}), all }
  }

  /** The workspace-level total brain, when multi-folder memory is active. */
  const totalBrainOf = async (info: WorkspaceMemoryInfo | undefined): Promise<WolfBrain | null> => {
    if (info === undefined || !config.brainEnabled) return null
    if (!workspaceMemoryEnabled(config.workspaceMemory, info)) return null
    const scopeRoot = info.mainDirectory || info.folders[0] || ''
    if (!workspaceEnabled(scopeRoot, info.id)) return null
    let brain = workspaceBrains.get(info.id)
    if (brain === undefined) {
      const paths = workspaceMemoryPaths(info.id)
      brain = new WolfBrain(scopeRoot, paths.dataDir, { minimal: true })
      await brain.ensure()
      workspaceBrains.set(info.id, brain)
    }
    return brain
  }

  /** Read-only workspace-level STATUS/cerebrum/memory summary for injection. */
  const buildWorkspaceDigest = async (brain: WolfBrain, info: WorkspaceMemoryInfo, currentRoot: string): Promise<string> => {
    const nextPhase = extractSection(await brain.readStatus(), /^## 🚀 Next phase/).trim()
    const rules = extractTopRules(await brain.readCerebrum(), 3)
    const buglog = await brain.readBuglog()
    const lines = [
      '## Workspace memory (multi-folder)',
      `Workspace: ${info.title} (${info.id})`,
      `Folders: ${info.folders.join(', ')}`,
      `Current folder: ${currentRoot}`,
      'Scope: cross-folder facts only — per-folder details stay in each folder\'s .dshwolf/.',
    ]
    if (nextPhase !== '') lines.push(nextPhase.slice(0, 800))
    if (rules.length > 0) lines.push(`Do-Not-Repeat: ${rules.join(' | ').slice(0, 800)}`)
    if (buglog.bugs.length > 0) {
      lines.push(`Recent bugs: ${buglog.bugs.slice(-3).map((bug) => `${bug.error_message} → ${bug.fix}`).join(' | ').slice(0, 800)}`)
    }
    return lines.join('\n')
  }

  /** The brain for a workspace root (lazy-created). */
  const brainOf = async (root: string, workspace?: WorkspaceMemoryInfo): Promise<WolfBrain | null> => {
    if (!config.brainEnabled) return null
    if (!workspaceEnabled(root, workspace?.id)) return null
    const sessionsDir = workspaceMemoryEnabled(config.workspaceMemory, workspace)
      ? workspaceMemoryPaths(workspace!.id).sessionsDir
      : undefined
    const key = sessionsDir === undefined ? root : `${root}\u0000${sessionsDir}`
    let brain = brains.get(key)
    if (brain === undefined) {
      brain = new WolfBrain(root, DEFAULT_BRAIN_DIR, sessionsDir === undefined ? {} : { sessionsDir })
      await brain.ensure()
      await brain.cleanTmpFiles()
      brains.set(key, brain)
    }
    return brain
  }

  /** Workspaces visible to the side-panel dashboard, with their plugin-enabled flag. */
  const sidebarWorkspaceInfos = new Map<string, WorkspaceMemoryInfo>()
  const sidebarWorkspaces = async (): Promise<DashboardWorkspace[]> => {
    sidebarWorkspaceInfos.clear()
    const registry = registryOf()
    let workspaces: WorkspaceLike[] = []
    try {
      workspaces = registry?.list?.() ?? []
    } catch {
      workspaces = []
    }
    const result: DashboardWorkspace[] = []
    for (const workspace of workspaces) {
      const info = workspaceInfoFrom(registry, workspace)
      if (info === undefined) continue
      const root = info.mainDirectory || info.folders[0] || ''
      if (root === '') continue
      sidebarWorkspaceInfos.set(info.id, info)
      result.push({
        id: info.id,
        title: info.title,
        root,
        folders: info.folders,
        enabled: workspaceEnabled(root, info.id),
      })
    }
    return result
  }

  /** Brain for one sidebar dashboard workspace. */
  const sidebarBrainFor = async (workspaceId: string): Promise<WolfBrain | null> => {
    if (!sidebarWorkspaceInfos.has(workspaceId)) await sidebarWorkspaces()
    const info = sidebarWorkspaceInfos.get(workspaceId)
    if (info === undefined) return null
    const root = info.mainDirectory || info.folders[0] || ''
    if (root === '') return null
    return brainOf(root, info)
  }

  /** The workspace that owns one session, for the session-bound side panel. */
  const sidebarSessionWorkspace = async (sessionId: string): Promise<DashboardWorkspace | null> => {
    const info = await resolveWorkspaceInfo(registryOf(), sessionId, '')
    if (info === undefined) return null
    const root = info.mainDirectory || info.folders[0] || ''
    if (root === '') return null
    sidebarWorkspaceInfos.set(info.id, info)
    return {
      id: info.id,
      title: info.title,
      root,
      folders: info.folders,
      enabled: workspaceEnabled(root, info.id),
    }
  }

  // In-app dashboard panel data: same-origin JSON on DSH's own web listener.
  // The standalone CLI dashboard keeps its own port/token server.
  ctx.inject(['webServer'], (inner: any) => {
    registerDashboardRoutes(inner, {
      workspaces: sidebarWorkspaces,
      brainFor: sidebarBrainFor,
      sessionWorkspace: sidebarSessionWorkspace,
    })
  })

  /** Refresh the cached map for a root and pin the scan state. */
  const refresh = async (root: string): Promise<CodeMap> => {
    const scanned = await scanCodebase(root, optsOf())
    const workspace = rootWorkspace.get(root) ?? await workspaceInfoOf(root)
    const brain = await brainOf(root, workspace)
    const partial = scanned.truncated || scanned.skippedFiles > 0
    let map = scanned
    if (partial && brain !== null) {
      const existing = await brain.readAnatomyIndex()
      if (existing !== null && existing.files.length > 0) {
        // Confirmed nested scope boundaries are active exclusions, not files
        // merely skipped by the file cap; clean stale parent entries under them.
        map = mergePartialMap(scanned, existing, (scanned.scopes ?? []).map((scope) => scope.path))
      }
    }
    const prev = cache.get(root)
    cache.set(root, { map, watcher: prev?.watcher ?? null })
    if (brain !== null) {
      await brain.writeScanState({
        last_scanned: new Date().toISOString(),
        git_head: (await currentGitHead(root)) ?? undefined,
        total_files: map.totalFiles,
        total_lines: map.totalLines,
        ...(partial ? { partial: true } : {}),
        scopes: map.scopes ?? [],
      })
      // Keep the human-readable index view in sync (additive absorb on edits).
      await brain.syncAnatomy(map)
      // Persist the durable per-file index for incremental restarts (B1).
      await brain.writeAnatomyIndex(map)
    }
    return map
  }

  /** Return the current map, scanning on first access or when forced. */
  const getMap = async (root: string, force = false): Promise<CodeMap> => {
    const existing = cache.get(root)
    if (existing !== undefined && !force) {
      return existing.map
    }
    if (!force) {
      // Cold start: refresh incrementally from the durable index (B1) —
      // re-analyzes only files that drifted since the last scan.
      const brain = await brainOf(root)
      if (brain !== null) {
        const index = await brain.readAnatomyIndex()
        if (index !== null && index.files.length > 0) {
          const { map } = await refreshMapFromIndex(root, index, optsOf())
          cache.set(root, { map, watcher: null })
          return map
        }
      }
    }
    return refresh(root)
  }

  /** Find a file entry in the cached map, or null. */
  const fileEntryOf = (root: string, relPath: string): FileEntry | null => {
    const entry = cache.get(root)
    if (entry === undefined) return null
    return entry.map.files.find((f) => f.path === relPath) ?? null
  }

  /**
   * Nearest enclosing nested scope root for a workspace-relative path, or null
   * when the path belongs to the current (root) scope. Uses the cached boundary
   * list first, then confirms real marker directories on disk so a stale cache
   * cannot leak cross-scope writes into the parent map.
   */
  const scopeRootOfPath = async (root: string, relPath: string): Promise<string | null> => {
    const normalized = relPath.replace(/\\/g, '/')
    const scopes: ScopeBoundary[] = cache.get(root)?.map.scopes ?? []
    const cached = scopes.find(
      (scope) => normalized === scope.path || normalized.startsWith(`${scope.path}/`),
    )
    if (cached !== undefined) return cached.path
    const segments = normalized.split('/')
    if (segments.length < 2) return null
    const markers = new Set(DEFAULT_SCOPE_MARKERS)
    const base = root.replace(/[\\/]+$/, '')
    let found: string | null = null
    let dir = ''
    for (let i = 0; i < segments.length - 1; i++) {
      dir = dir === '' ? segments[i]! : `${dir}/${segments[i]!}`
      for (const marker of markers) {
        try {
          if ((await stat(`${base}/${dir}/${marker}`)).isDirectory()) {
            found = dir
            break
          }
        } catch {
          // no marker directory here
        }
      }
    }
    return found
  }

  /** True when a workspace-relative path lies inside a nested scope boundary. */
  const isNestedScopePath = async (root: string, relPath: string): Promise<boolean> =>
    (await scopeRootOfPath(root, relPath)) !== null

  /** Re-analyze one file and patch the cached map (write interception). */
  const reanalyzeFile = async (root: string, absPath: string, relPath: string): Promise<void> => {
    // A nested scope owns its own map; never write its files into the parent.
    if (await isNestedScopePath(root, relPath)) return
    const entry = cache.get(root)
    if (entry === undefined) return
    try {
      const { stat } = await import('node:fs/promises')
      const st = await stat(absPath)
      const updated = await analyzeFile(absPath, st.size, st.mtimeMs, optsOf())
      updated.path = relPath
      const idx = entry.map.files.findIndex((f) => f.path === relPath)
      if (idx !== -1) {
        const files = [...entry.map.files]
        files[idx] = updated
        const withImports = applyImportGraph(files)
        // Keep per-directory aggregates in sync with the patched file list.
        cache.set(root, { ...entry, map: { ...entry.map, files: withImports, dirs: dirsFromFiles(withImports) } })
      }
    } catch {
      // best-effort single-file refresh
    }
  }

  // ── lifecycle cleanup (effects) ───────────────────────────────────────
  ctx.effect(() => () => {
    for (const [, entry] of cache) void entry.watcher?.close()
    for (const timer of timers) clearTimeout(timer)
    for (const brain of brains.values()) void brain.flushMemory().catch(() => {})
    for (const brain of workspaceBrains.values()) void brain.flushMemory().catch(() => {})
    cache.clear()
    brains.clear()
    workspaceBrains.clear()
    rootWorkspace.clear()
    timers.clear()
  })

  // ── bundled skills (registry is host-plane; optional when absent) ─────
  if (config.skillsEnabled) {
    const skills = ctx.get('skills')
    if (skills !== undefined) {
      for (const skill of bundledSkills) {
        skills.register(skill)
      }
    }
  }

  // ── /wolf-cli slash command (host command registry; optional) ─────────
  // Headless and ACP hosts compose no interactive command adapter, so the
  // `commands` service is injected optionally; registering never gates the
  // tools on a UI-only capability.
  ctx.inject(['commands'], (inner: any) => {
    inner.effect(
      () => registerWolfCliCommand(
        inner.commands as WolfCliCommandsService,
        workspaceEnabled,
        () => config.cerebrumWarnTokens,
        resolveWolfCliWorkspaces,
      ),
      'openwolf: /wolf-cli command',
    )
  })

  // ── auto-rescan: keep cached roots fresh without tool calls ───────────
  const scheduleAutoRescan = (): void => {
    // Re-read on every arm so a live settings change is picked up at the next tick.
    const minutes = config.autoRescanMinutes
    if (!Number.isFinite(minutes) || minutes <= 0) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      scheduleAutoRescan()
      if (!config.enabled) return
      for (const root of [...cache.keys()]) {
        if (!workspaceEnabled(root, rootWorkspace.get(root)?.id)) continue
        void refresh(root).catch((err: unknown) => {
          console.warn(`[dsh-openwolf] auto-rescan failed for ${root}: ${err instanceof Error ? err.message : String(err)}`)
        })
      }
    }, minutes * 60_000)
    timer.unref?.() // one-shot processes can still exit
    timers.add(timer)
  }
  scheduleAutoRescan()

  // ── session digest injection ──────────────────────────────────────────
  // DSH >= 0.4 publishes `agent/created` (serial and awaited, carrying `source`);
  // digest each agent once.
  const digestedAgents = new WeakSet<object>()
  const injectSessionDigest = async (agent: Agent, source: SessionStartSource): Promise<void> => {
    if (digestedAgents.has(agent)) return
    digestedAgents.add(agent)
    const root = agent.session?.header?.cwd ?? process.cwd()
    const sessionId = String(agent.id ?? (agent.session as { id?: unknown } | undefined)?.id ?? '')
    const workspace = await workspaceInfoOf(root, sessionId)
    if (!workspaceEnabled(root, workspace?.id)) return
    // Memory archive lifecycle: detect at session start without producing
    // output; the actual archive runs at the first turn/end after detection.
    if (config.memoryAutoArchive && config.brainEnabled) {
      try {
        const scopeBrain = await brainOf(root, workspace)
        if (scopeBrain !== null) {
          const due = await scopeBrain.memoryArchiveDue({
            days: config.memoryArchiveDays,
            keepLatest: config.memoryArchiveKeep,
          })
          if (due.due && sessionId !== '') memoryArchivePending.set(sessionId, root)
        }
      } catch {
        // detection is best-effort; never block session start
      }
    }
    // A multi-folder workspace gets its total-memory skeleton when its first
    // session starts, even when digest injection is disabled.
    let totalBrain: WolfBrain | null = null
    try {
      totalBrain = await totalBrainOf(workspace)
    } catch {
      totalBrain = null
    }
    // Buglog archive lifecycle: same detect-at-start, archive-at-first-turn-end
    // pattern as memory.md, covering both the current scope and total memory.
    if (config.buglogAutoArchive && config.brainEnabled) {
      try {
        const scopeBrain = await brainOf(root, workspace)
        const scopeDue = scopeBrain !== null
          && (await scopeBrain.buglogArchiveDue({
            days: config.buglogArchiveDays,
            keepLatest: config.buglogArchiveKeep,
          })).due
        const workspaceDue = totalBrain !== null
          && (await totalBrain.buglogArchiveDue({
            days: config.buglogArchiveDays,
            keepLatest: config.buglogArchiveKeep,
          })).due
        if ((scopeDue || workspaceDue) && sessionId !== '') {
          buglogArchivePending.set(sessionId, { root, scope: scopeDue, workspace: workspaceDue })
        }
      } catch {
        // detection is best-effort; never block session start
      }
    }
    if (!config.digestEnabled) return
    const brain = await brainOf(root, workspace)
    if (brain === null) return
    toolCallCounts.delete(sessionId)
    selfReadWarned.delete(sessionId)
    try {
      if (source === 'compact') {
        // Compaction survival: resurface in-flight session state.
        const session = await brain.readSession(sessionId)
        const files = [...new Set(session.files_written.map((w) => w.file))].slice(-15)
        if (files.length > 0) {
          const text = `## Session in progress (context was just compacted)\nFiles already modified this session: ${files.join(', ')}. Do not re-read them wholesale — check .dshwolf/memory.md for what was done.`
          agent.inject(wolfMessage(text, agent.session))
          await recordInjection(brain, sessionId, 'compaction_restore', text)
        }
        return
      }
      // A resumed blank Session (the New Session page precedes the first
      // message) has no history yet, so it still needs the digest. Skip only
      // when the Session has actually made a model request.
      if (source === 'resume' && sessionHasHistory(agent.session)) return
      // Multi-folder workspaces inject the workspace total memory summary
      // before the current scope's local digest; other scopes stay out.
      if (totalBrain !== null && workspace !== undefined) {
        try {
          const workspaceText = await buildWorkspaceDigest(totalBrain, workspace, root)
          if (workspaceText !== '') {
            agent.inject(wolfMessage(workspaceText, agent.session))
            // Account the injection in the current scope's ledger; the total
            // memory keeps no ledger of its own (nothing reads it).
            await recordInjection(brain, sessionId, 'workspace_digest', workspaceText)
          }
        } catch {
          // workspace digest is best-effort
        }
      }
      const budget = await brain.digestBudget(agent.options?.model ?? undefined, config.sessionDigestBudgetTokens)
      // Prefer the harness token meter's fixed-density heuristic for digest
      // budgeting when available; the char-ratio default applies otherwise.
      const meter = ctx.get('tokenMeter') as
        | { estimateMessage?: (m: { role: string; content: Array<{ type: string; text: string }> }) => number }
        | undefined
      const estimateMessage = meter?.estimateMessage
      const estimate: TokenEstimator | undefined = estimateMessage
        ? (text) => {
            try {
              return estimateMessage({ role: 'system', content: [{ type: 'text', text }] })
            } catch {
              return Math.ceil(text.length / 4)
            }
          }
        : undefined
      const digest = await buildSessionDigestWithWarning(brain, budget, config.rescanIntervalHours, estimate, config.memoryWriteMode, config.statusDigestBudgetTokens, config.cerebrumWarnTokens)
      if (digest !== '') {
        agent.inject(wolfMessage(digest, agent.session))
        await recordInjection(brain, sessionId, 'session_digest', digest)
      }
      // Housekeeping reminders: nudge the model to keep the brain fed.
      try {
        const cerebrum = await brain.readCerebrum()
        const entryLines = cerebrum.split('\n').filter((l) => {
          const t = l.trim()
          return t.startsWith('- ') || t.startsWith('* ')
        })
        const buglog = await brain.readBuglog()
        const reminders: string[] = []
        // In manual mode the model cannot write memory, so nudging it to call
        // the write tools would only produce refusals.
        if (config.memoryWriteMode !== 'manual') {
          if (entryLines.length < 3) {
            reminders.push(`💡 .dshwolf/cerebrum.md has only ${entryLines.length} entr${entryLines.length === 1 ? 'y' : 'ies'}. Record preferences, conventions, and mistakes with wolf_learn this session.`)
          }
          if (buglog.bugs.length === 0) {
            reminders.push('📋 .dshwolf/buglog.json is empty. Log any bugs you find or fix with wolf_bug.')
          }
        }
        if (reminders.length > 0) {
          const reminderText = reminders.join('\n')
          agent.inject(wolfMessage(reminderText, agent.session))
          await recordInjection(brain, sessionId, 'housekeeping_reminder', reminderText)
        }
      } catch {
        // best-effort
      }
      // Reset per-session read/write tracking for a fresh session.
      await brain.writeSession({
        session_id: sessionId,
        started: new Date().toISOString(),
        files_read: {},
        files_written: [],
        edit_counts: {},
        anatomy_hits: 0,
        anatomy_misses: 0,
        repeated_reads_warned: 0,
        repeated_reads_blocked: 0,
        cerebrum_warnings: 0,
        state_budget_warned: {},
      })
    } catch {
      // injection is best-effort; never break the session lifecycle
    }
  }
  ctx.on('agent/created', async (payload) => {
    const created = payload as { agent: Agent; source: SessionStartSource }
    await injectSessionDigest(created.agent, created.source)
  })

  // ── compaction snapshot + token ledger (session/event) ────────────────
  ctx.on('session/event', async (session, event) => {
    const type = (event as { type: string }).type
    // Web GUI sessions can keep a turn open across many user messages, so
    // `turn/end` alone never fires for them; the ledger is upserted on every
    // `assistant/message` instead (provider-reported usage when available).
    const sessionId = String((session as { id?: unknown }).id ?? 'unknown')
    // Memory archive lifecycle: a due check at first-turn start leaves a
    // marker; the first turn/end after it archives. This keeps the archive
    // off the first-turn output path and off session teardown.
    if (type === 'turn/end') {
      const pendingRoot = memoryArchivePending.get(sessionId)
      if (pendingRoot !== undefined) {
        memoryArchivePending.delete(sessionId)
        if (config.memoryAutoArchive) {
          try {
            const pendingWorkspace = await workspaceInfoOf(pendingRoot, sessionId)
            if (workspaceEnabled(pendingRoot, pendingWorkspace?.id)) {
              const pendingBrain = await brainOf(pendingRoot, pendingWorkspace)
              if (pendingBrain !== null) {
                await pendingBrain.archiveMemory({
                  days: config.memoryArchiveDays,
                  keepLatest: config.memoryArchiveKeep,
                })
              }
            }
          } catch (err: unknown) {
            console.warn(`[dsh-openwolf] memory archive failed: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
      const pendingBugs = buglogArchivePending.get(sessionId)
      if (pendingBugs !== undefined) {
        buglogArchivePending.delete(sessionId)
        if (config.buglogAutoArchive) {
          try {
            const pendingWorkspace = await workspaceInfoOf(pendingBugs.root, sessionId)
            if (workspaceEnabled(pendingBugs.root, pendingWorkspace?.id)) {
              if (pendingBugs.scope) {
                const pendingBrain = await brainOf(pendingBugs.root, pendingWorkspace)
                if (pendingBrain !== null) {
                  await pendingBrain.archiveBuglog({
                    days: config.buglogArchiveDays,
                    keepLatest: config.buglogArchiveKeep,
                  })
                }
              }
              if (pendingBugs.workspace) {
                const pendingTotal = await totalBrainOf(pendingWorkspace)
                if (pendingTotal !== null) {
                  await pendingTotal.archiveBuglog({
                    days: config.buglogArchiveDays,
                    keepLatest: config.buglogArchiveKeep,
                  })
                }
              }
            }
          } catch (err: unknown) {
            console.warn(`[dsh-openwolf] buglog archive failed: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
    }
    const root =
      (session as { header?: { cwd?: string } }).header?.cwd ??
      (() => {
        const agents = ctx.get('agents') as { get?: (id: unknown) => { session?: { header?: { cwd?: string } } } | undefined } | undefined
        return agents?.get?.((session as { id?: unknown }).id)?.session?.header?.cwd
      })()
    if (root === undefined) return
    const workspace = await workspaceInfoOf(root, sessionId)
    if (!workspaceEnabled(root, workspace?.id)) return
    const brain = await brainOf(root, workspace)
    if (brain === null) return
    if (type === 'compaction/start') {
      if (!config.compactionSurvival) return
      try {
        await brain.snapshotPrecompact(await brain.readSession(sessionId), 'auto')
      } catch (err: unknown) {
        console.warn(`[dsh-openwolf] compaction snapshot failed: ${err instanceof Error ? err.message : String(err)}`)
      }
      return
    }
    if (type === 'turn/end' || type === 'assistant/message') {
      try {
        let measured = 0
        if (type === 'assistant/message') {
          // Provider-reported usage when the adapter attached it.
          const usage = (event as { data?: { usage?: unknown } }).data?.usage
          if (usage !== null && typeof usage === 'object') {
            const u = usage as Record<string, number | undefined>
            measured = (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
          }
        }
        if (measured === 0) {
          const meter = ctx.get('tokenMeter')
          if (meter !== undefined) {
            try {
              measured = (meter as { measure: (s: unknown) => { totalTokens: number } }).measure(session).totalTokens
            } catch {
              measured = 0
            }
          }
        }
        const agents = ctx.get('agents') as { get?: (id: unknown) => { options?: { model?: string } } | undefined } | undefined
        const agent = agents?.get?.((session as { id?: unknown }).id)
        await brain.recordSessionUsage(sessionId, agent?.options?.model, measured)
        await brain.flushTurnLedger(sessionId, measured > 0 ? measured : undefined)
      } catch (err: unknown) {
        console.warn(`[dsh-openwolf] ledger upsert failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  })

  const agentSessionId = (agent: { id?: unknown; session?: { id?: unknown } } | undefined): string =>
    String(agent?.id ?? agent?.session?.id ?? '')

  // Memory archive lifecycle: a session that ends before its first turn end
  // never archives; drop its pending marker.
  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = agentSessionId(agent)
    memoryArchivePending.delete(sessionId)
    buglogArchivePending.delete(sessionId)
  })

  const readMtimeMs = async (root: string, rel: string): Promise<number | undefined> => {
    try {
      return (await stat(`${root.replace(/[\\/]+$/, '')}/${rel}`)).mtimeMs
    } catch {
      return undefined
    }
  }

  const isRangedRead = (args: { offset?: unknown; limit?: unknown }): boolean =>
    args.offset !== undefined || args.limit !== undefined

  const hadFullRead = (prev: { full?: boolean; ranged?: number } | undefined): boolean =>
    prev !== undefined && (prev.full === true || (prev.full === undefined && (prev.ranged ?? 0) === 0))

  /** dsh-token-optimizer is active when its public archive service is mounted. */
  const hasTokenOptimizer = (): boolean => {
    try {
      const service = ctx.get('tokenOptimizerArchive' as never) as unknown
      return service !== undefined && service !== null
    } catch {
      return false
    }
  }

  /** Extract the SPILL_ID from the tail of a final read result, if TO wrote one. */
  const tokenOptimizerSpillId = (text: string): string | undefined => {
    const tail = text.length > 2048 ? text.slice(-2048) : text
    const match = tail.match(/\[SPILL_ID: (sha256:[a-f0-9]{64}); mode=(?:medium|large); original=\d+; saved=\d+\] Content was trimmed, not lost\. Retrieve the complete original with retrieve_spill\(spillId="(sha256:[a-f0-9]{64})"\)\./)
    if (match === null || match[1] !== match[2]) return undefined
    return match[1]
  }

  const contentText = (content: ReadonlyArray<{ type: string; text?: string }>): string =>
    content.map((block) => (block.type === 'text' ? block.text ?? '' : '')).join('')

  const pendingSessionWrites = new Map<string, Promise<void>>()
  /** Serialize TO read-state corrections; the next hook can await them first. */
  const enqueueSessionWrite = (sessionId: string, task: () => Promise<void>): void => {
    const previous = pendingSessionWrites.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(task).catch((err: unknown) => {
      console.warn(`[dsh-openwolf] session state write failed: ${err instanceof Error ? err.message : String(err)}`)
    })
    pendingSessionWrites.set(sessionId, next)
    void next.finally(() => {
      if (pendingSessionWrites.get(sessionId) === next) pendingSessionWrites.delete(sessionId)
    })
  }
  const awaitSessionWrites = async (sessionId: string): Promise<void> => {
    const pending = pendingSessionWrites.get(sessionId)
    if (pending !== undefined) await pending
  }

  /**
   * Resolve a tool's file path into a workspace-relative POSIX path, rejecting
   * anything outside the root. The lexical check matches the upstream path
   * containment; a realpath fallback proves symlinks do not escape the root.
   */
  const trackablePath = async (root: string, filePath: string): Promise<string | null> => {
    const base = resolve(root)
    const abs = resolve(base, filePath)
    const escapes = (rel: string): boolean =>
      rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
    const lexicalRel = relative(base, abs)
    if (escapes(lexicalRel)) return null
    const lexical = lexicalRel.split(/[\\/]+/).join('/')
    try {
      const realBase = await realpath(base)
      const realAbs = await realpath(abs)
      const realRel = relative(realBase, realAbs)
      if (escapes(realRel)) return null
      return realRel.split(/[\\/]+/).join('/')
    } catch {
      return lexical
    }
  }

  /** Warn once per session when STATUS.md / cerebrum.md exceeds its token budget. */
  const stateBudgetWarning = async (
    brain: WolfBrain,
    agent: { id?: unknown; session?: { id?: unknown } } | undefined,
    file: 'STATUS.md' | 'cerebrum.md',
    text: string,
  ): Promise<string | undefined> => {
    const budget = file === 'cerebrum.md' && config.cerebrumWarnTokens > 0
      ? config.cerebrumWarnTokens
      : await brain.stateBudgetTokens(file)
    const tokens = estimateTokens(text, 'prose')
    if (tokens <= budget) return undefined
    const sessionId = agentSessionId(agent)
    const first = sessionId === ''
      ? true
      : await brain.updateSession(sessionId, (state) => {
          const warned = state.state_budget_warned ?? (state.state_budget_warned = {})
          if (warned[file] === true) return false
          warned[file] = true
          return true
        })
    if (!first) return undefined
    return `⚠ .dshwolf/${file} is ~${tokens} tokens (budget ${budget}). Consider compressing or trimming; this warning fires once per session.`
  }

  const estimateInjectedTokens = (text: string): number => {
    try {
      const meter = ctx.get('tokenMeter') as
        | { estimateMessage?: (m: { role: string; content: Array<{ type: string; text: string }> }) => number }
        | undefined
      if (meter?.estimateMessage !== undefined) {
        return meter.estimateMessage({ role: 'system', content: [{ type: 'text', text }] })
      }
    } catch {
      // fall through to the char-ratio estimate
    }
    return estimateTokens(text, 'prose')
  }

  /** Injection accounting is best-effort and must never break a tool call. */
  const recordInjection = async (brain: WolfBrain, sessionId: string, source: string, text: string): Promise<void> => {
    try {
      await brain.recordInjection(sessionId, source, estimateInjectedTokens(text))
    } catch {
      // ignore accounting failures
    }
  }

  /** Savings accounting is best-effort and must never break a tool call. */
  const recordSaving = async (brain: WolfBrain, sessionId: string, source: string, tokens: number): Promise<void> => {
    try {
      await brain.recordSaving(sessionId, source, tokens)
    } catch {
      // ignore accounting failures
    }
  }

  // ── duplicate-read denial before the read runs (deny mode) ────────────
  ctx.on('tools/pre-execute', async (exec, next) => {
    const root = resolveWorkspace(exec)
    const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
    if (!workspaceEnabled(root, workspace?.id)) return next()
    if (!config.interceptReads || config.duplicateReadMode !== 'deny' || exec.name !== 'read' || exec.agent === undefined) {
      return next()
    }
    try {
      const args = (exec.arguments ?? {}) as { file_path?: string; offset?: unknown; limit?: unknown }
      const filePath = args.file_path
      if (typeof filePath !== 'string' || filePath === '' || isRangedRead(args)) return next()
      const path = await trackablePath(root, filePath)
      if (path === null || isSensitiveFile(path)) return next()
      if (await isNestedScopePath(root, path)) return next()
      if (path.startsWith(`${DEFAULT_BRAIN_DIR}/`)) return next()
      const brain = await brainOf(root, workspace)
      if (brain === null) return next()
      const sessionId = agentSessionId(exec.agent)
      await awaitSessionWrites(sessionId)
      const prev = (await brain.readSession(sessionId)).files_read[path]
      if (prev === undefined) return next()
      const mtimeMs = await readMtimeMs(root, path)
      const unchanged = prev.mtimeMs === undefined || (mtimeMs !== undefined && Math.abs(mtimeMs - prev.mtimeMs) < 1)
      if (!unchanged) return next()
      if (prev.spillId !== undefined && hasTokenOptimizer()) {
        await brain.updateSession(sessionId, (state) => { state.repeated_reads_blocked += 1 })
        const reason = `⚡ ${path} was previously read through dsh-token-optimizer and only a compressed preview was delivered. Retrieve the full text with retrieve_spill(spillId="${prev.spillId}", offset=0), or read a specific line range with offset/limit.`
        await recordSaving(
          brain,
          sessionId,
          'duplicate_read_denied',
          Math.max(0, prev.tokens - estimateTokens(reason, 'prose')),
        )
        return {
          kind: 'deny' as const,
          reason,
        }
      }
      if (!hadFullRead(prev)) return next()
      await brain.updateSession(sessionId, (state) => { state.repeated_reads_blocked += 1 })
      const reason = `⚡ ${path} was already read in full this session and is unchanged (~${Math.max(1, prev.tokens)} tokens). Use the content you already have, or read a specific line range with offset/limit.`
      await recordSaving(
        brain,
        sessionId,
        'duplicate_read_denied',
        Math.max(0, prev.tokens - estimateTokens(reason, 'prose')),
      )
      return {
        kind: 'deny' as const,
        reason,
      }
    } catch {
      return next()
    }
  })

  // ── memory-write policy before wolf_learn / wolf_bug writes ───────────
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (config.memoryWriteMode === 'auto' || !config.brainEnabled) return next()
    if (exec.name !== 'wolf_learn' && exec.name !== 'wolf_bug') return next()
    const gate = memoryWriteGate(
      config.memoryWriteMode,
      exec.name,
      (exec.arguments ?? {}) as Record<string, unknown>,
    )
    if (gate.kind === 'allow') return next()
    const root = resolveWorkspace(exec)
    const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
    if (!workspaceEnabled(root, workspace?.id)) return next()
    if (gate.kind === 'deny') return { kind: 'deny' as const, reason: gate.reason }
    return { kind: 'ask' as const, reason: gate.reason, displayReason: gate.displayReason }
  })

  // ── own-tool results stay verbatim (token-optimizer passthrough) ──────
  // dsh-token-optimizer compresses large successful pure-text results, but
  // its post-execute policy explicitly skips a decision that already carries
  // its own `content`. Claiming our model-facing result by returning it as
  // explicit content therefore keeps it intact regardless of hook order:
  // openwolf currently registers before the optimizer, so the optimizer
  // compresses first and this listener restores `result.content` on the way
  // out; if the order is reversed, the explicit content is what the
  // optimizer's skip guard sees.
  //
  // wolf_map is the navigation index — a head/tail preview would drop most
  // entries, so it is exempt from result compression. Extend this set only
  // for tools whose complete text is deliberately budgeted by the tool
  // itself (for example wolf_file's previewBytes).
  const verbatimResultTools = new Set(['wolf_map'])
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = (await next()) as PostToolDecision
    if (!verbatimResultTools.has(exec.name) || !hasTokenOptimizer()) return decision
    if (decision.kind !== 'accept' || result.isError === true) return decision
    // An accept decision carries either `content` or `value`, never both.
    // Leave a structured value alone (the optimizer skips it already) and
    // claim the plain-text result with explicit content.
    if (Object.hasOwn(decision, 'value')) return decision
    return {
      kind: 'accept',
      content: [...result.content],
      ...(decision.additionalContexts !== undefined
        ? { additionalContexts: decision.additionalContexts }
        : {}),
    }
  })

  // ── read / write interception (tools/post-execute) ────────────────────
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = (await next()) as PostToolDecision
    try {
      if (exec.agent === undefined) return decision
      const root = resolveWorkspace(exec)
      const sessionId = agentSessionId(exec.agent)
      const workspace = await workspaceInfoOf(root, sessionId)
      if (!workspaceEnabled(root, workspace?.id)) return decision
      const args = (exec.arguments ?? {}) as { file_path?: string; offset?: unknown; limit?: unknown }
      const filePath = args.file_path
      if (typeof filePath !== 'string' || filePath === '') return decision
      const path = await trackablePath(root, filePath)
      if (path === null || isSensitiveFile(path)) return decision
      // Nested scopes are boundaries: parent-scope read/write tracking,
      // hints and single-file reindexing stay inside the parent scope.
      if (await isNestedScopePath(root, path)) return decision
      if (path.startsWith(`${DEFAULT_BRAIN_DIR}/`)) {
        // Self-read governance: reading the brain's own state in full is
        // expensive; nudge once per session toward the cheap tools.
        if (config.interceptReads && exec.name === 'read' && result.isError !== true && !isRangedRead(args)) {
          const target = path.slice(DEFAULT_BRAIN_DIR.length + 1)
          if (target === 'anatomy.md' || target === 'cerebrum.md') {
            let warned = selfReadWarned.get(sessionId)
            if (warned === undefined) {
              warned = new Set()
              selfReadWarned.set(sessionId, warned)
            }
            if (!warned.has(target)) {
              warned.add(target)
              try {
                const st = await stat(resolve(root, path))
                const tokens = Math.max(1, Math.ceil(st.size / 4))
                const hint = `📋 .dshwolf/${target} is the brain's state file (~${tokens} tok). Prefer wolf_map, wolf_file, or a targeted section read instead of reading it whole.`
                if (decision.kind === 'accept') {
                  const brainForSelf = await brainOf(root, workspace)
                  if (brainForSelf !== null) await recordInjection(brainForSelf, sessionId, 'self_read_governance', hint)
                  return {
                    ...decision,
                    additionalContexts: [...(decision.additionalContexts ?? []), wolfMessage(hint, exec.agent.session)],
                  }
                }
              } catch {
                // best-effort governance
              }
            }
          }
        }
        return decision
      }

      if (config.interceptReads && exec.name === 'read') {
        // A denied pre-execute arrives here as an error result (or a block);
        // never record a read that did not deliver content.
        if (result.isError === true) return decision
        const brain = await brainOf(root, workspace)
        if (brain === null) return decision
        const ranged = isRangedRead(args)
        await awaitSessionWrites(sessionId)
        const mtimeMs = await readMtimeMs(root, path)
        let entry = fileEntryOf(root, path)
        if (entry === null) {
          // First read before any wolf_map / wolf_refresh in this session:
          // hydrate the map from the durable index so the anatomy hint still fires.
          try {
            await getMap(root)
            entry = fileEntryOf(root, path)
          } catch {
            // best-effort hint hydration; a scan failure must not break the read
          }
        }
        const entryFresh = entry !== null && await fileIsFresh(root, entry)
        const hints: string[] = []
        let hintSource = 'read_hint'

        await brain.updateSession(sessionId, (session) => {
          const prev = session.files_read[path]
          const prevFull = hadFullRead(prev)
          const unchanged = prev?.mtimeMs === undefined || (mtimeMs !== undefined && Math.abs(mtimeMs - prev.mtimeMs) < 1)
          const repeated = !ranged && prevFull && unchanged
          const prevSpillId = prev?.spillId
          const repeatedOptimizedRead = !ranged && unchanged && prevSpillId !== undefined && hasTokenOptimizer()
          if (repeatedOptimizedRead) {
            if (config.duplicateReadMode === 'warn') {
              session.repeated_reads_warned += 1
              hintSource = 'duplicate_read_warning'
              hints.push(`⚡ ${path} was previously read through dsh-token-optimizer and only a compressed preview was delivered. Retrieve the full text with retrieve_spill(spillId="${prevSpillId}", offset=0), or read a specific line range with offset/limit.`)
            }
          } else if (repeated) {
            if (config.duplicateReadMode === 'warn') {
              session.repeated_reads_warned += 1
              hintSource = 'duplicate_read_warning'
              hints.push(`⚡ ${path} was already read this session (~${Math.max(1, prev?.tokens ?? entry?.tokens ?? 0)} tokens). Consider using your existing knowledge of this file.`)
            }
          } else if (entry !== null) {
            session.anatomy_hits += 1
            hintSource = 'anatomy_hint'
            let line = `📋 anatomy: ${entry.path} — ${entry.summary || '[no summary]'} (~${entry.tokens} tok)`
            // Symbol hint with line ranges — suppressed when the file changed
            // since indexing (a stale range must never misdirect a read).
            if (entry.tokens >= config.symbolThresholdTokens && entry.symbolLines !== undefined && entry.symbolLines.length > 0) {
              if (entryFresh) {
                // Biggest symbols first (OpenWolf parity: token-desc order).
                const top = [...entry.symbolLines]
                  .sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0))
                  .slice(0, 5)
                const list = top
                  .map((s) => `${s.name} L${s.line}${s.endLine !== undefined && s.endLine !== s.line ? `-${s.endLine}` : ''}${s.tokens !== undefined ? ` ~${s.tokens} tok` : ''}`)
                  .join('; ')
                line += `\n   ↳ symbols: ${list}. Use read offset/limit starting at the relevant line to fetch just what you need.`
              } else {
                line += '\n   ↳ file changed since index — run wolf_refresh before trusting this range.'
              }
            }
            hints.push(line)
          } else if (prev === undefined) {
            session.anatomy_misses += 1
          }
          const rangedCount = (prev?.ranged ?? 0) + (ranged ? 1 : 0)
          const carriedSpillId = ranged ? prevSpillId : undefined
          session.files_read[path] = {
            count: (prev?.count ?? 0) + 1,
            tokens: entry?.tokens ?? prev?.tokens ?? 0,
            first_read: prev?.first_read ?? new Date().toISOString(),
            full: ranged ? prevFull : true,
            ...(carriedSpillId !== undefined ? { spillId: carriedSpillId } : {}),
            ...(rangedCount > 0 ? { ranged: rangedCount } : {}),
            ...(mtimeMs !== undefined ? { mtimeMs } : {}),
          }
        })

        if (hints.length > 0 && decision.kind === 'accept') {
          const hintText = hints.join('\n')
          await recordInjection(brain, sessionId, hintSource, hintText)
          return {
            ...decision,
            additionalContexts: [...(decision.additionalContexts ?? []), wolfMessage(hintText, exec.agent.session)],
          }
        }
        return decision
      }

      if (config.interceptWrites && (exec.name === 'write' || exec.name === 'edit')) {
        const brain = await brainOf(root, workspace)
        if (brain === null) return decision
        await awaitSessionWrites(sessionId)
        await brain.updateSession(agentSessionId(exec.agent), (session) => {
          session.files_written.push({ file: path, at: new Date().toISOString() })
          session.edit_counts[path] = (session.edit_counts[path] ?? 0) + 1
          // A write invalidates any earlier read snapshot of this file.
          delete session.files_read[path]
        })
        await brain.appendMemory(exec.name, [path], result.isError ? 'error' : 'ok')
        await reanalyzeFile(root, `${root.replace(/[\\/]+$/, '')}/${path}`, path)
        return decision
      }
      return decision
    } catch {
      return decision
    }
  })

  // ── token-optimizer compressed reads (final outcome observer) ─────────
  // The read post-execute above may run before or after dsh-token-optimizer
  // depending on registration order. `tools/result` fires after every
  // post-execute with the frozen final outcome, so detecting TO's SPILL_ID
  // marker here is independent of that order. Only the marker is parsed —
  // openwolf never keeps a copy of the original result text.
  ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'read' || result.isError === true || exec.agent === undefined) return
    if (!config.interceptReads || !hasTokenOptimizer()) return
    const args = (exec.arguments ?? {}) as { file_path?: string; offset?: unknown; limit?: unknown }
    const filePath = args.file_path
    if (typeof filePath !== 'string' || filePath === '' || isRangedRead(args)) return
    const spillId = tokenOptimizerSpillId(contentText(result.content))
    if (spillId === undefined) return
    const root = resolveWorkspace(exec)
    const sessionId = agentSessionId(exec.agent)
    enqueueSessionWrite(sessionId, async () => {
      const workspace = await workspaceInfoOf(root, sessionId)
      if (!workspaceEnabled(root, workspace?.id)) return
      const path = await trackablePath(root, filePath)
      if (path === null || isSensitiveFile(path)) return
      if (await isNestedScopePath(root, path)) return
      if (path.startsWith(`${DEFAULT_BRAIN_DIR}/`)) return
      const brain = await brainOf(root, workspace)
      if (brain === null) return
      await brain.updateSession(sessionId, (state) => {
        const entry = state.files_read[path]
        if (entry === undefined) return
        entry.full = false
        entry.spillId = spillId
      })
    })
  })

  // ── instruction re-injection (every N tool calls) ─────────────────────
  ctx.on('tools/post-execute', async (exec, _result, next) => {
    const decision = (await next()) as PostToolDecision
    if (config.reinjectionInterval <= 0 || exec.agent === undefined) return decision
    if (decision.kind !== 'accept') return decision
    const root = resolveWorkspace(exec)
    const sessionId = agentSessionId(exec.agent)
    const workspace = await workspaceInfoOf(root, sessionId)
    if (!workspaceEnabled(root, workspace?.id)) return decision
    if (sessionId === '') return decision
    const count = (toolCallCounts.get(sessionId) ?? 0) + 1
    if (count < config.reinjectionInterval) {
      toolCallCounts.set(sessionId, count)
      return decision
    }
    toolCallCounts.set(sessionId, 0)
    try {
      const brain = await brainOf(root, workspace)
      if (brain === null) return decision
      const rules = extractTopRules(await brain.readCerebrum(), 3)
      if (rules.length === 0) return decision
      const text = `## Do-Not-Repeat (reinforced after ${config.reinjectionInterval} tool calls)\n${rules.join('\n')}`
      await recordInjection(brain, sessionId, 'instruction_reinjection', text)
      return {
        ...decision,
        additionalContexts: [...(decision.additionalContexts ?? []), wolfMessage(text, exec.agent.session)],
      }
    } catch {
      return decision
    }
  })

  // ── Bash / winbash output governance ──────────────────────────────────
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = (await next()) as PostToolDecision
    if (decision.kind !== 'accept') return decision
    if (exec.name !== 'bash' && exec.name !== 'winbash') return decision
    if (result.isError === true || config.bashOutputMode === 'off') return decision
    const root = resolveWorkspace(exec)
    const sessionId = agentSessionId(exec.agent)
    const workspace = await workspaceInfoOf(root, sessionId)
    if (!workspaceEnabled(root, workspace?.id)) return decision
    const args = (exec.arguments ?? {}) as { command?: unknown }
    if (typeof args.command !== 'string' || args.command.trim() === '') return decision
    const content = decision.content ?? result.content
    const textBlocks = content.filter((block) => block.type === 'text')
    if (textBlocks.length !== 1) return decision
    const original = textBlocks[0]!.text
    // winbash mixes stderr and failure markers into the same text block; do
    // not condense those results (stderr is never modified).
    if (exec.name === 'winbash' && (original.includes('[stderr]\n') || /\[(?:exit code: [1-9]\d*|timed out|killed by signal)/.test(original))) {
      return decision
    }
    const governed = await governBashOutput(root, args.command, original, {
      mode: config.bashOutputMode,
      thresholdTokens: config.bashOutputThresholdTokens,
      minSavingsRatio: config.bashOutputMinSavingsRatio,
      families: config.bashOutputFamilies as Partial<Record<BashCommandFamily, 'off' | 'suggest' | 'on'>>,
      brainDir: DEFAULT_BRAIN_DIR,
    })
    if (governed.changed) {
      const brain = await brainOf(root, workspace)
      if (brain !== null) await recordSaving(brain, sessionId, 'bash_output_governor', governed.savedTokens)
      const replaced = content.map((block) =>
        block.type === 'text' ? { ...block, text: governed.text } : block,
      )
      return {
        kind: 'accept' as const,
        content: replaced,
        ...(decision.additionalContexts !== undefined ? { additionalContexts: decision.additionalContexts } : {}),
      }
    }
    if (governed.text !== original) {
      const brain = await brainOf(root, workspace)
      if (brain !== null) await recordInjection(brain, sessionId, 'bash_output_governor', governed.text)
      return {
        ...decision,
        additionalContexts: [...(decision.additionalContexts ?? []), wolfMessage(governed.text, exec.agent?.session)],
      }
    }
    return decision
  })

  // ── watcher ──────────────────────────────────────────────────────────
  const ensureWatcher = (root: string): void => {
    if (!config.watch || !workspaceEnabled(root, rootWorkspace.get(root)?.id)) return
    const existing = cache.get(root)
    if (existing?.watcher !== null && existing?.watcher !== undefined) return
    const markers = new Set(DEFAULT_SCOPE_MARKERS)
    const watcher = watch(root, {
      ignoreInitial: true,
      ignored: (path: string) => {
        // Guard against paths at/below the root boundary — on Windows,
        // comparing a path equal to or shorter than the root can crash
        // libuv (chokidar 4 known issue). Any path not strictly inside
        // root is not our concern.
        const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
        const normalized = path.replace(/\\/g, '/')
        // Keep the watched root itself visible: chokidar v4 treats an ignored
        // root path as the whole tree being ignored (no events at all).
        if (normalized === base || normalized === `${base}/`) return false
        const rel = rootRelativePath(root, path)
        if (rel === null) return true
        const segments = rel.split('/')
        const markerIndex = segments.findIndex((seg) => markers.has(seg))
        // The root's own brain dir is not a boundary. A nested marker directory
        // is watched only so its add/unlink can refresh the parent map; its
        // contents never matter to the parent scope.
        if (markerIndex === 0) return true
        if (markerIndex !== -1) return markerIndex < segments.length - 1
        if (!config.hidden && segments.some((seg) => seg.startsWith('.'))) return true
        return optsOf().extraIgnore.some((p) => matchLite(p, rel))
      },
      awaitWriteFinish: { stabilityThreshold: Math.max(200, config.debounceMs / 2), pollInterval: 100 },
    })
    let pending: NodeJS.Timeout | null = null
    const schedule = () => {
      if (pending !== null) clearTimeout(pending)
      pending = setTimeout(() => {
        if (pending !== null) timers.delete(pending)
        pending = null
        if (!workspaceEnabled(root, rootWorkspace.get(root)?.id)) return
        void refresh(root).catch((err: unknown) => {
          console.warn(`[dsh-openwolf] refresh failed for ${root}: ${err instanceof Error ? err.message : String(err)}`)
        })
      }, config.debounceMs)
      timers.add(pending)
    }
    // Changes inside a known nested scope must not refresh the parent map.
    // Marker directory add/unlink (and the scope directory disappearing) do
    // change the parent's boundaries, so those stay relevant.
    const eventRelevant = (rel: string): boolean => {
      const segments = rel.split('/')
      const last = segments[segments.length - 1] ?? ''
      if (markers.has(last) && segments.length > 1) return true
      const scopes = cache.get(root)?.map.scopes ?? []
      for (const scope of scopes) {
        if (rel === scope.path) return true
        if (rel.startsWith(`${scope.path}/`)) return false
      }
      return true
    }
    const onFsEvent = (path: string): void => {
      const rel = rootRelativePath(root, path)
      if (rel === null || !eventRelevant(rel)) return
      schedule()
    }
    watcher.on('change', onFsEvent)
    watcher.on('add', onFsEvent)
    watcher.on('unlink', onFsEvent)
    watcher.on('addDir', onFsEvent)
    watcher.on('unlinkDir', onFsEvent)
    const prev = cache.get(root)
    if (prev !== undefined) {
      cache.set(root, { ...prev, watcher })
    }
  }

  // ── tools ─────────────────────────────────────────────────────────────

  ctx.tools.register(defineTool({
    name: 'wolf_map',
    description:
      'Read the compact dsh-openwolf code map for the current workspace: file tree, per-file one-line summaries, top symbols, and token estimates. Use this before reading whole files; only read a file when the map shows it is relevant.',
    parameters: {
      refresh: {
        type: 'boolean',
        description: 'Force a rescan instead of returning the cached map.',
      },
      maxBytes: {
        type: 'number',
        description: 'Cap on the returned map text, in bytes (default: the plugin maxMapBytes).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', required: true },
          generatedAt: { type: 'number', required: true },
          totalFiles: { type: 'number', required: true },
          totalLines: { type: 'number', required: true },
          truncated: { type: 'boolean', required: true },
          map: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.map }],
    },
    async execute(args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const map = await getMap(root, args.refresh === true)
      // Start watching after the map cache entry exists (ensureWatcher stores
      // the watcher on that entry; a cold call would otherwise leak it).
      ensureWatcher(root)
      const cap = typeof args.maxBytes === 'number' ? Math.max(512, Math.floor(args.maxBytes)) : config.maxMapBytes
      const { text, truncated } = renderMap(map, cap)
      return {
        root,
        generatedAt: map.scannedAt,
        totalFiles: map.totalFiles,
        totalLines: map.totalLines,
        truncated,
        map: text,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_file',
    description:
      'Read the dsh-openwolf digest of one workspace file: language, size, line count, token estimate, top-level symbols with line numbers, and a bounded preview. Prefer this over reading the whole file when the code map shows a file is relevant.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Workspace-relative file path (e.g. src/server.ts). Absolute paths and parent traversal are rejected.',
      },
      previewBytes: {
        type: 'number',
        description: 'Preview budget in bytes (default 4096).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          exists: { type: 'boolean', required: true },
          size: { type: 'number' },
          lines: { type: 'number' },
          lang: { type: 'string' },
          tokens: { type: 'number' },
          symbols: { type: 'array', items: { type: 'string' }, required: true },
          preview: { type: 'string' },
          previewTruncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.exists
            ? [
                `# ${value.path} (${value.lang ?? 'text'})`,
                `${value.size ?? 0} bytes · ${value.lines ?? 0} lines${value.tokens !== undefined ? ` · ~${value.tokens} tok` : ''}`,
                value.symbols.length > 0 ? `symbols: ${value.symbols.join(', ')}` : '',
                '```',
                value.preview ?? '',
                '```',
                value.previewTruncated === true ? '(preview truncated)' : '',
              ].filter((line) => line !== '').join('\n')
            : `not found in workspace: ${value.path}`,
        },
      ],
    },
    async execute(args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const previewBytes = typeof args.previewBytes === 'number' ? Math.max(256, Math.floor(args.previewBytes)) : undefined
      const digest = await summarizeFile(root, args.path, optsOf(), previewBytes)
      return {
        path: digest.path,
        exists: digest.exists,
        symbols: digest.symbols ?? [],
        ...(digest.size !== undefined ? { size: digest.size } : {}),
        ...(digest.lines !== undefined ? { lines: digest.lines } : {}),
        ...(digest.lang !== undefined ? { lang: digest.lang } : {}),
        ...(digest.preview !== undefined ? { preview: digest.preview } : {}),
        ...(digest.previewTruncated !== undefined ? { previewTruncated: digest.previewTruncated } : {}),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_refresh',
    description:
      'Force a rescan of the current workspace and pin the scan state (git HEAD + timestamp). Use after large structural changes or when warned that anatomy may be stale.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', required: true },
          totalFiles: { type: 'number', required: true },
          totalLines: { type: 'number', required: true },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: [
            `rescanned ${value.root}`,
            `${value.totalFiles} files · ${value.totalLines} lines${value.truncated ? ' (truncated)' : ''}`,
          ].join('\n'),
        },
      ],
    },
    async execute(_args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const map = await refresh(root)
      ensureWatcher(root)
      return {
        root,
        totalFiles: map.totalFiles,
        totalLines: map.totalLines,
        truncated: map.truncated,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_scan',
    description:
      'Verify the cached code map against the filesystem (CI-friendly, read-only): reports files whose size or mtime changed since indexing and whether the pinned git HEAD moved. Run wolf_refresh to rebuild when it reports drift.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', required: true },
          checked: { type: 'number', required: true },
          fresh: { type: 'boolean', required: true },
          drifted: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                sizeChanged: { type: 'boolean', required: true },
                mtimeChanged: { type: 'boolean', required: true },
              },
            },
            required: true,
          },
          gitHeadMoved: { type: 'boolean', required: true },
          report: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    async execute(_args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const entry = cache.get(root)
      // Read-only brain access: cold-start verification must not create or
      // rewrite brain files just to check the durable index.
      const brain = new WolfBrain(root, DEFAULT_BRAIN_DIR)
      let files: FileEntry[]
      if (entry !== undefined) {
        files = entry.map.files
      } else {
        const index = await brain.readAnatomyIndex()
        if (index === null || index.files.length === 0) {
          throw new Error('no index found for this workspace — run wolf_refresh first')
        }
        files = index.files
      }
      const scanState = await brain.readScanState()
      const drifted: Array<{ path: string; sizeChanged: boolean; mtimeChanged: boolean }> = []
      for (const f of files) {
        try {
          const { stat } = await import('node:fs/promises')
          const st = await stat(`${root.replace(/[\\/]+$/, '')}/${f.path}`)
          const sizeChanged = st.size !== f.size
          const mtimeChanged = f.mtimeMs === undefined || Math.abs(st.mtimeMs - f.mtimeMs) >= 1
          if (sizeChanged || mtimeChanged) drifted.push({ path: f.path, sizeChanged, mtimeChanged })
        } catch {
          drifted.push({ path: f.path, sizeChanged: true, mtimeChanged: true })
        }
      }
      const head = await currentGitHead(root)
      const gitHeadMoved = scanState.git_head !== undefined && head !== null && scanState.git_head !== head
      const partial = scanState.partial === true
      const fresh = drifted.length === 0 && !gitHeadMoved && !partial
      const lines = [
        `checked ${files.length} indexed files against ${root}`,
        drifted.length > 0
          ? `drifted: ${drifted.length} file(s) changed since indexing${drifted.slice(0, 8).map((d) => `\n  - ${d.path}${d.sizeChanged ? ' (size)' : ''}${d.mtimeChanged ? ' (mtime)' : ''}`).join('')}${drifted.length > 8 ? `\n  … ${drifted.length - 8} more` : ''}`
          : 'no files changed since indexing',
        gitHeadMoved ? '⚠ git HEAD moved since the last scan' : 'git HEAD matches the scan pin',
        ...(partial ? ['⚠ the last scan was partial — run wolf_refresh for a complete map'] : []),
        fresh ? 'INDEX FRESH' : 'run wolf_refresh to rebuild',
      ]
      return {
        root,
        checked: files.length,
        fresh,
        drifted,
        gitHeadMoved,
        report: lines.join('\n'),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_init',
    description:
      'Initialize the .dshwolf/ brain directory for the current workspace (STATUS.md, cerebrum.md, memory.md, buglog.json, token ledger, config). Idempotent; existing data is preserved.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', required: true },
          brainDir: { type: 'string', required: true },
          config: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `brain initialized at ${value.root}/${value.brainDir}\n${value.config}`,
      }],
    },
    async execute(_args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const brain = await brainOf(root, workspace)
      if (brain === null) throw new Error('brain is disabled (brainEnabled=false)')
      return {
        root,
        brainDir: DEFAULT_BRAIN_DIR,
        config: JSON.stringify(await brain.readConfig(), null, 2),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_status',
    description:
      'Read or update the .dshwolf/STATUS.md handoff document. With no body, returns the current STATUS.md; with body, replaces it (the ## 🚀 Next phase section feeds the session digest). When STATUS exceeds its state budget, older Done entries are archived to .dshwolf/archive/ and the result reports the archived count.',
    parameters: {
      body: {
        type: 'string',
        description: 'Optional full replacement content for STATUS.md.',
      },
      target: {
        type: 'string',
        description: 'Target: scope (default, current folder .dshwolf) or workspace (workspace-level total memory for cross-folder facts only, multi-folder only).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          body: { type: 'string', required: true },
          changed: { type: 'boolean', required: true },
          archived: { type: 'number' },
          archive: { type: 'string' },
          warning: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `# STATUS (${value.path})\n${value.body}`
          + (value.archived !== undefined && value.archived > 0
            ? `\n\nArchived ${value.archived} older Done entr${value.archived === 1 ? 'y' : 'ies'} to ${value.archive ?? 'the archive'}.`
            : '')
          + (value.warning !== undefined ? `\n\n${value.warning}` : ''),
      }],
    },
    async execute(args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const target = args.target === 'workspace' ? 'workspace' : 'scope'
      const brain = target === 'workspace' ? await totalBrainOf(workspace) : await brainOf(root, workspace)
      if (brain === null) {
        throw new Error(target === 'workspace'
          ? 'workspace total memory is not active for this workspace (workspaceMemory=never, single-folder workspace, or no workspace registry)'
          : 'brain is disabled (brainEnabled=false)')
      }
      if (typeof args.body === 'string') {
        await brain.writeStatus(args.body)
        let archived = 0
        let archive: string | undefined
        if (config.statusAutoArchive) {
          try {
            const result = await brain.archiveStatus({
              keepEntries: config.statusArchiveKeep,
              budgetTokens: await brain.stateBudgetTokens('STATUS.md'),
            })
            if (result.archived > 0 && result.archive !== null) {
              archived = result.archived
              archive = result.archive
            }
          } catch (err: unknown) {
            console.warn(`[dsh-openwolf] STATUS archive failed: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
        const finalText = archived > 0 ? await brain.readStatus() : args.body
        const warning = await stateBudgetWarning(brain, exec.agent, 'STATUS.md', finalText)
        return {
          path: `${brain.dir}/STATUS.md`, body: args.body, changed: true,
          ...(archived > 0 ? { archived, archive } : {}),
          ...(warning !== undefined ? { warning } : {}),
        }
      }
      return { path: `${brain.dir}/STATUS.md`, body: await brain.readStatus(), changed: false }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_learn',
    description:
      'Record a learned preference, convention, or mistake in .dshwolf/cerebrum.md. Use for durable cross-session knowledge; the Do-Not-Repeat section feeds the session digest.',
    parameters: {
      section: {
        type: 'string',
        description: 'Section name, e.g. Preferences, Conventions, Do-Not-Repeat.',
      },
      entry: {
        type: 'string',
        required: true,
        description: 'The learned fact, one line.',
      },
      target: {
        type: 'string',
        description: 'Target: scope (default, current folder .dshwolf) or workspace (workspace-level total memory for cross-folder facts only, multi-folder only).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          section: { type: 'string', required: true },
          entry: { type: 'string', required: true },
          warning: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `learned → ${value.section}: ${value.entry}${value.warning !== undefined ? `\n${value.warning}` : ''}`,
      }],
    },
    async execute(args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const target = args.target === 'workspace' ? 'workspace' : 'scope'
      const brain = target === 'workspace' ? await totalBrainOf(workspace) : await brainOf(root, workspace)
      if (brain === null) {
        throw new Error(target === 'workspace'
          ? 'workspace total memory is not active for this workspace (workspaceMemory=never, single-folder workspace, or no workspace registry)'
          : 'brain is disabled (brainEnabled=false)')
      }
      await brain.appendCerebrum(args.section ?? 'Preferences', args.entry)
      const warning = await stateBudgetWarning(brain, exec.agent, 'cerebrum.md', await brain.readCerebrum())
      return {
        section: args.section ?? 'Preferences', entry: args.entry,
        ...(warning !== undefined ? { warning } : {}),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_bug',
    description:
      'Log a fixed bug to .dshwolf/buglog.json (searchable, prevents rediscovery), or search existing entries when only a query is given. Recent bugs feed the session digest.',
    parameters: {
      error: {
        type: 'string',
        description: 'The error message / symptom to remember.',
      },
      fix: {
        type: 'string',
        description: 'How it was fixed.',
      },
      file: {
        type: 'string',
        description: 'Optional file where the bug was found.',
      },
      search: {
        type: 'string',
        description: 'Search term for existing bugs (no error given = search mode).',
      },
      target: {
        type: 'string',
        description: 'Target: scope (default, current folder .dshwolf) or workspace (workspace-level total memory for cross-folder facts only, multi-folder only).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', required: true },
          results: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                error_message: { type: 'string', required: true },
                fix: { type: 'string', required: true },
                file: { type: 'string' },
                at: { type: 'string', required: true },
              },
            },
            required: true,
          },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.mode === 'logged'
            ? `bug logged: ${value.results[0]?.error_message} → ${value.results[0]?.fix}`
            : value.results.length === 0
              ? 'no matching bugs in .dshwolf/buglog.json'
              : value.results.map((b) => `- ${b.error_message} → ${b.fix}${b.file !== undefined ? ` (${b.file})` : ''}`).join('\n'),
        },
      ],
    },
    async execute(args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const target = args.target === 'workspace' ? 'workspace' : 'scope'
      const brain = target === 'workspace' ? await totalBrainOf(workspace) : await brainOf(root, workspace)
      if (brain === null) {
        throw new Error(target === 'workspace'
          ? 'workspace total memory is not active for this workspace (workspaceMemory=never, single-folder workspace, or no workspace registry)'
          : 'brain is disabled (brainEnabled=false)')
      }
      if (typeof args.error === 'string' && args.error !== '') {
        const record = await brain.logBug(args.error, args.fix ?? '', args.file)
        return {
          mode: 'logged',
          results: [{ error_message: record.error_message, fix: record.fix, at: record.at, ...(record.file !== undefined ? { file: record.file } : {}) }],
        }
      }
      const term = args.search ?? ''
      const hits = await brain.searchBugs(term)
      return {
        mode: 'search',
        results: hits.map((b) => ({ error_message: b.error_message, fix: b.fix, at: b.at, ...(b.file !== undefined ? { file: b.file } : {}) })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_report',
    description:
      'Report token usage for this workspace: the .dshwolf token ledger (per session, estimated), injected and saved tokens, plus the current session measurement from the harness token meter when available. Also reports the cerebrum.md token size against its state budget, with a compression reminder when over.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          totalSessions: { type: 'number', required: true },
          totalEstimatedTokens: { type: 'number', required: true },
          totalMeasuredTokens: { type: 'number' },
          currentSessionTokens: { type: 'number' },
          totalInjectedTokens: { type: 'number' },
          totalSavedTokens: { type: 'number' },
          cerebrumTokens: { type: 'number' },
          cerebrumBudget: { type: 'number' },
          cerebrumOverBudget: { type: 'boolean' },
          report: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    async execute(_args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const brain = await brainOf(root, workspace)
      if (brain === null) throw new Error('brain is disabled (brainEnabled=false)')
      const ledger = await brain.readLedger()
      const sessions = ledger.sessions as Array<{
        measured_tokens?: number
        estimated_tokens?: number
        injected_tokens?: number
        saved_tokens?: number
      }>
      const totalMeasured = sessions.reduce((sum, s) => sum + (s.measured_tokens ?? 0), 0)
      const totalEstimated = sessions.reduce((sum, s) => sum + (s.estimated_tokens ?? 0), 0)
      const totalInjected = sessions.reduce((sum, s) => sum + (s.injected_tokens ?? 0), 0)
      const totalSaved = ledger.lifetime.saved_tokens ?? sessions.reduce((sum, s) => sum + (s.saved_tokens ?? 0), 0)
      const injectedBySource = ledger.lifetime.injected_by_source ?? {}
      const injectedSources = Object.entries(injectedBySource)
        .sort((a, b) => b[1] - a[1])
        .map(([source, tokens]) => `${source} ~${tokens.toLocaleString()}`)
        .join(', ')
      const savedBySource = ledger.lifetime.saved_by_source ?? {}
      const savedSources = Object.entries(savedBySource)
        .sort((a, b) => b[1] - a[1])
        .map(([source, tokens]) => `${source} ~${tokens.toLocaleString()}`)
        .join(', ')
      const cerebrumText = await brain.readCerebrum()
      const cerebrumBudget = config.cerebrumWarnTokens > 0
        ? config.cerebrumWarnTokens
        : await brain.stateBudgetTokens('cerebrum.md')
      const cerebrum = cerebrumSizeStatus(cerebrumText, cerebrumBudget)
      let currentTokens: number | undefined
      const meter = ctx.get('tokenMeter')
      const agent = exec.agent as { session?: unknown } | undefined
      if (meter !== undefined && agent?.session !== undefined) {
        try {
          currentTokens = (meter as { measure: (s: unknown) => { totalTokens: number } }).measure(agent.session).totalTokens
        } catch {
          currentTokens = undefined
        }
      }
      const lines = [
        `token ledger: ${ledger.lifetime.total_sessions} sessions`,
        totalMeasured > 0 ? `measured (harness token meter): ~${totalMeasured.toLocaleString()} tokens` : `measured: none recorded yet`,
        totalEstimated > 0 ? `estimated (heuristic): ~${totalEstimated.toLocaleString()} tokens` : '',
        totalInjected > 0 ? `injected by openwolf: ~${totalInjected.toLocaleString()} tokens${injectedSources !== '' ? ` (${injectedSources})` : ''}` : '',
        totalSaved > 0 ? `saved by openwolf (estimated): ~${totalSaved.toLocaleString()} tokens net${savedSources !== '' ? ` (${savedSources})` : ''}` : '',
        ...(currentTokens !== undefined ? [`current session: ~${currentTokens.toLocaleString()} tokens`] : []),
        `cerebrum: ~${cerebrum.tokens.toLocaleString()} tokens (budget ${cerebrum.budget})${cerebrum.overBudget ? ' — over budget; compress duplicate/outdated entries' : ''}`,
      ].filter((l) => l !== '')
      return {
        totalSessions: ledger.lifetime.total_sessions,
        totalEstimatedTokens: totalEstimated,
        ...(totalMeasured > 0 ? { totalMeasuredTokens: totalMeasured } : {}),
        ...(currentTokens !== undefined ? { currentSessionTokens: currentTokens } : {}),
        ...(totalInjected > 0 ? { totalInjectedTokens: totalInjected } : {}),
        ...(totalSaved > 0 ? { totalSavedTokens: totalSaved } : {}),
        cerebrumTokens: cerebrum.tokens,
        cerebrumBudget: cerebrum.budget,
        cerebrumOverBudget: cerebrum.overBudget,
        report: lines.join('\n'),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'wolf_schedule',
    description:
      'Schedule a zero-token recurring task (scan or check) in .dshwolf/cron-tasks.json. The daemon executes it on schedule without any LLM call per run. Use for unattended maintenance: map refreshes, integrity checks.',
    parameters: {
      add_name: { type: 'string', description: 'When adding: task name.' },
      add_expr: { type: 'string', description: 'When adding: 5-field cron expression or @daily/@hourly/@weekly/@monthly/@yearly.' },
      add_action: { type: 'string', description: 'When adding: scan or check.' },
      remove_id: { type: 'string', description: 'When removing: the task id to delete.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                expr: { type: 'string', required: true },
                action: { type: 'string', required: true },
                enabled: { type: 'boolean', required: true },
                last_run: { type: 'string' },
                last_status: { type: 'string' },
              },
            },
            required: true,
          },
          report: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    async execute(args, exec) {
      const root = resolveWorkspace(exec)
      const workspace = await workspaceInfoOf(root, agentSessionId(exec.agent))
      assertWorkspaceEnabled(root, workspace?.id)
      const brain = await brainOf(root, workspace)
      if (brain === null) throw new Error('brain is disabled (brainEnabled=false)')
      if (typeof args.remove_id === 'string' && args.remove_id !== '') {
        const removed = await brain.removeCronTask(args.remove_id)
        const tasks = await brain.readCronTasks()
        return {
          tasks: tasks.map(summarizeTask),
          report: removed ? `removed ${args.remove_id}` : `no such task: ${args.remove_id}`,
        }
      }
      if (typeof args.add_name === 'string' && typeof args.add_expr === 'string') {
        const action = args.add_action === 'check' ? 'check' : 'scan'
        parseCron(args.add_expr) // validate; throws → tool error
        const id = `task-${Date.now().toString(36)}`
        await brain.upsertCronTask({
          id,
          name: args.add_name,
          expr: args.add_expr,
          action,
          enabled: true,
          created_at: new Date().toISOString(),
        })
        const tasks = await brain.readCronTasks()
        return {
          tasks: tasks.map(summarizeTask),
          report: `scheduled ${id} (${args.add_name}: ${args.add_expr} → ${action}). The daemon runs it with zero token cost per run.`,
        }
      }
      const tasks = await brain.readCronTasks()
      return {
        tasks: tasks.map(summarizeTask),
        report: tasks.length === 0
          ? 'no cron tasks scheduled'
          : tasks.map((t) => `- ${t.id} ${t.name} "${t.expr}" ${t.action}${t.last_run !== undefined ? ` · last ${t.last_run.slice(0, 16)} ${t.last_status ?? ''}` : ''}`).join('\n'),
      }
    },
  }))
}

/** Project a cron task to the tool's JSON shape. */
function summarizeTask(t: { id: string; name: string; expr: string; action: string; enabled: boolean; last_run?: string; last_status?: string }) {
  return {
    id: t.id,
    name: t.name,
    expr: t.expr,
    action: t.action,
    enabled: t.enabled,
    ...(t.last_run !== undefined ? { last_run: t.last_run } : {}),
    ...(t.last_status !== undefined ? { last_status: t.last_status } : {}),
  }
}

/** Verify that cached size and modification time still describe the file on disk. */
async function fileIsFresh(root: string, entry: FileEntry): Promise<boolean> {
  try {
    const { stat } = await import('node:fs/promises')
    const path = `${root.replace(/[\\/]+$/, '')}/${entry.path}`
    const info = await stat(path)
    if (entry.size !== undefined && info.size !== entry.size) return false
    if (entry.mtimeMs !== undefined) {
      const drift = Math.abs(info.mtimeMs - entry.mtimeMs)
      if (!(drift < 1)) return false
    }
    return true
  } catch {
    return false
  }
}

/** Tiny wildcard matcher for the watcher's ignored() pre-filter. */
function matchLite(pattern: string, rel: string): boolean {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*'
        i++
      } else {
        re += '[^/]*'
      }
    } else if (ch === '?') {
      re += '[^/]'
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(re).test(rel)
}

/** Workspace-relative POSIX path for a watcher path strictly under root. */
function rootRelativePath(root: string, path: string): string | null {
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalized = path.replace(/\\/g, '/')
  if (normalized.length <= base.length || !normalized.startsWith(`${base}/`)) return null
  const rel = normalized.slice(base.length + 1)
  return rel === '' ? null : rel
}

export { anatomyStaleReason }
