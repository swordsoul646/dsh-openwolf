/**
 * `/wolf-cli` — run the dshwolf companion CLI from a DSH chat command.
 *
 * The command handler reuses `main(argv, io, { cwd })` from `bin/wolf.mjs`, so
 * every CLI subcommand keeps its exact grammar and output. The workspace root
 * comes from the invoking agent's session instead of the host process cwd.
 *
 * @module dsh-openwolf/cli-command
 */

import { resolve } from 'node:path'

/** Name of the slash command registered with the DSH command registry. */
export const WOLF_CLI_COMMAND_NAME = 'wolf-cli'

/** Maximum characters of CLI output returned to the chat UI. */
export const WOLF_CLI_MAX_OUTPUT_CHARS = 16_000

/** Line-oriented output sink matching the CLI's `main(argv, io)` contract. */
export interface WolfCliIo {
  out(line: string): void
  err(line: string): void
}

/** Options accepted by the CLI's importable entry point. */
export interface WolfCliOptions {
  /** Directory the CLI treats as `process.cwd()`; relative paths resolve against it. */
  cwd?: string
  /** Plugin's cerebrum warning threshold; 0/undefined falls back to the workspace budget. */
  cerebrumWarnTokens?: number
  /** Absolute DSH-home directory for workspace total memory (internal target). */
  workspaceDataDir?: string
  /** Main folder of the workspace target (root for relative archive paths). */
  workspaceRoot?: string
}

/** The CLI entry point (`main` from `bin/wolf.mjs`). */
export type WolfCliMain = (argv: string[], io: WolfCliIo, options?: WolfCliOptions) => Promise<number>

/** Captured result of one in-process CLI run. */
export interface WolfCliOutcome {
  /** Process-style exit code. */
  code: number
  /** Flattened stdout plus `[stderr] `-prefixed stderr lines. */
  text: string
}

/** Outcome expected by the DSH command registry. */
export type WolfCliCommandOutcome =
  | { kind: 'success'; text?: string }
  | { kind: 'error'; text: string }

/** One workspace total-memory target resolved by the plugin. */
export interface WolfCliWorkspaceTarget {
  id: string
  title: string
  /** Main folder, used as the CLI context root. */
  root: string
  folders: string[]
  /** Absolute DSH-home brain directory for the total memory. */
  dataDir: string
  /** Whether workspace total memory is active for this workspace. */
  totalMemoryActive: boolean
}

/** Workspace targets visible to one `/wolf-cli` invocation. */
export interface WolfCliWorkspaceResolution {
  /** The workspace that owns the invoking session, when resolvable. */
  current?: WolfCliWorkspaceTarget
  /** Every workspace enabled by the plugin settings. */
  all: WolfCliWorkspaceTarget[]
}

/** Resolves workspace total-memory targets for `--workspace` and `--all`. */
export type WolfCliWorkspaceResolver = (sessionId: string, cwd: string) => Promise<WolfCliWorkspaceResolution>

/** The slice of one command invocation this command needs. */
export interface WolfCliInvocation {
  readonly agent?: { id?: unknown; session?: { id?: unknown; header?: { cwd?: string } } }
  readonly rawInput: string
  readonly signal?: AbortSignal
}

/** The slice of the host `commands` service this command needs. */
export interface WolfCliCommandsService {
  register(definition: {
    name: string
    description: string
    input?: { hint: string }
    handler: (invocation: WolfCliInvocation) => WolfCliCommandOutcome | Promise<WolfCliCommandOutcome>
  }): () => void
}

/** Options for one `/wolf-cli` execution. */
export interface WolfCliCommandOptions {
  /** Everything after the command name (quotes group words; backslashes are literal). */
  rawInput: string
  /** Workspace root the CLI runs in. */
  cwd: string
  /** Whether the plugin operates in a workspace root (master switch + scope). */
  workspaceEnabled: (root: string) => boolean
  /** Plugin's cerebrum warning threshold; 0/undefined falls back to the workspace budget. */
  cerebrumWarnTokens?: number
  /** Session id passed to the workspace resolver. */
  sessionId?: string
  /** Resolves workspace total-memory targets; absent outside a plugin session. */
  resolveWorkspaces?: WolfCliWorkspaceResolver
}

let cliMainPromise: Promise<WolfCliMain> | undefined

/** Load the CLI entry point lazily and once; `bin/` sits beside both `src/` and `lib/`. */
function loadWolfCliMain(): Promise<WolfCliMain> {
  if (cliMainPromise === undefined) {
    const url = new URL('../bin/wolf.mjs', import.meta.url).href
    cliMainPromise = import(url).then((mod) => (mod as { main: WolfCliMain }).main)
  }
  return cliMainPromise
}

/**
 * Split command input into CLI argv.
 *
 * Single and double quotes group words (a closed quote is not part of the
 * token). Whitespace outside quotes separates words. Backslashes are kept
 * verbatim so Windows paths such as `C:\Users\me` survive; an unterminated
 * quote keeps the partial token instead of throwing.
 */
export function splitWolfCliArgs(rawInput: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (const ch of rawInput) {
    if (quote !== null) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      started = true
      continue
    }
    if (/\s/u.test(ch)) {
      if (started) {
        args.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += ch
    started = true
  }
  if (started) args.push(current)
  return args
}

/** Commands that keep running until stopped and would hang a chat command. */
export function isLongRunningWolfCliCommand(args: readonly string[]): boolean {
  const command = args[0]
  return command === 'dashboard' || command === 'serve'
}

/** Cap CLI output so the session log stays readable. */
export function clampWolfCliOutput(text: string, maxChars: number = WOLF_CLI_MAX_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  const notice = `\n… output truncated (${text.length} chars total); narrow the command or add a flag such as --limit/--json.`
  return text.slice(0, Math.max(0, maxChars - notice.length)) + notice
}

/** Run the CLI in-process with captured output, against `cwd` instead of the host cwd. */
export async function runWolfCli(
  argv: readonly string[],
  cwd: string,
  cerebrumWarnTokens?: number,
  target: { workspaceDataDir?: string; workspaceRoot?: string } = {},
): Promise<WolfCliOutcome> {
  const lines: string[] = []
  const io: WolfCliIo = {
    out: (line) => { lines.push(String(line)) },
    err: (line) => {
      for (const part of String(line).split('\n')) lines.push(`[stderr] ${part}`)
    },
  }
  const main = await loadWolfCliMain()
  const code = await main([...argv], io, {
    cwd,
    ...(cerebrumWarnTokens !== undefined ? { cerebrumWarnTokens } : {}),
    ...(target.workspaceDataDir !== undefined ? { workspaceDataDir: target.workspaceDataDir } : {}),
    ...(target.workspaceRoot !== undefined ? { workspaceRoot: target.workspaceRoot } : {}),
  })
  return { code, text: clampWolfCliOutput(lines.join('\n')) }
}

interface WolfCliTargetSelection {
  args: string[]
  all: boolean
  workspace: boolean
  workspaceId?: string
  folder?: string
}

function parseTargetSelection(tokens: readonly string[]): { selection?: WolfCliTargetSelection; error?: string } {
  const args: string[] = []
  let all = false
  let workspace = false
  let workspaceId: string | undefined
  let folder: string | undefined
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token === '--all') {
      all = true
      continue
    }
    if (token === '--workspace') {
      workspace = true
      continue
    }
    if (token.startsWith('--workspace=')) {
      workspace = true
      workspaceId = token.slice('--workspace='.length)
      continue
    }
    if (token === '--folder') {
      return { error: '--folder needs a path (use --folder=<path>)' }
    }
    if (token.startsWith('--folder=')) {
      folder = token.slice('--folder='.length)
      continue
    }
    args.push(token)
  }
  if (workspaceId !== undefined && workspaceId.trim() === '') return { error: '--workspace=<id> needs a workspace id' }
  if (folder !== undefined && folder.trim() === '') return { error: '--folder needs a path' }
  if (workspace && folder !== undefined) return { error: '--workspace and --folder cannot be combined' }
  if (all && folder !== undefined) return { error: '--all and --folder cannot be combined' }
  if (all && workspaceId !== undefined) return { error: '--all cannot be combined with --workspace=<id>' }
  return {
    selection: {
      args,
      all,
      workspace,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(folder !== undefined ? { folder } : {}),
    },
  }
}

function supportsWorkspaceTargets(args: readonly string[]): boolean {
  const command = args[0]
  if (command === 'status' || command === 'bug') return true
  return command === 'memory' && args[1] !== 'archive'
}

function outcomeFromRun(code: number, text: string): WolfCliCommandOutcome {
  const body = text === ''
    ? (code === 0 ? 'dshwolf: no output' : `dshwolf exited with code ${code}`)
    : text
  return code === 0 ? { kind: 'success', text: body } : { kind: 'error', text: body }
}

function disabledWorkspaceOutcome(root: string): WolfCliCommandOutcome {
  return {
    kind: 'error',
    text: `dsh-openwolf is disabled for workspace "${root}". Enable it in Settings → Plugins → OpenWolf (enabled / workspaceMode / workspaces).`,
  }
}

function aggregateRuns(runs: Array<{ label: string; outcome: WolfCliOutcome }>): WolfCliCommandOutcome {
  const sections = runs.map(({ label, outcome }) => {
    const body = outcome.text === ''
      ? (outcome.code === 0 ? 'dshwolf: no output' : `dshwolf exited with code ${outcome.code}`)
      : outcome.text
    return `## ${label}\n${body}`
  })
  const text = clampWolfCliOutput(sections.join('\n\n'))
  const failed = runs.filter(({ outcome }) => outcome.code !== 0)
  return failed.length === 0
    ? { kind: 'success', text }
    : { kind: 'error', text: `${text}\n\n${failed.length} of ${runs.length} target(s) failed` }
}

/**
 * Execute one `/wolf-cli` invocation and normalize it into a command result.
 * Help/version responses stay available even when the plugin is disabled for
 * the workspace; every other subcommand needs the plugin enabled there.
 */
export async function executeWolfCliCommand(options: WolfCliCommandOptions): Promise<WolfCliCommandOutcome> {
  const args = splitWolfCliArgs(options.rawInput)
  const helpOnly = args.length === 0
    || args[0] === '-h' || args[0] === '--help'
    || args[0] === '-v' || args[0] === '--version'
  if (helpOnly) {
    try {
      const { code, text } = await runWolfCli(args, options.cwd, options.cerebrumWarnTokens)
      return outcomeFromRun(code, text)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { kind: 'error', text: `dshwolf failed: ${message}` }
    }
  }
  const command = args[0]!
  const parsed = parseTargetSelection(args.slice(1))
  if (parsed.selection === undefined) {
    return { kind: 'error', text: parsed.error ?? 'invalid target flags' }
  }
  const selection = parsed.selection
  const cleanedArgs = [command, ...selection.args]
  if (isLongRunningWolfCliCommand(cleanedArgs)) {
    return {
      kind: 'error',
      text: `dshwolf ${cleanedArgs[0]} keeps running until stopped, so it cannot run as a chat command. Run it in a terminal instead: dshwolf ${cleanedArgs.join(' ')}`,
    }
  }
  const runTarget = async (
    cwd: string,
    target: { workspaceDataDir: string; workspaceRoot: string } | undefined = undefined,
  ): Promise<WolfCliOutcome> => {
    try {
      return await runWolfCli(cleanedArgs, cwd, options.cerebrumWarnTokens, target ?? {})
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { code: 1, text: `dshwolf failed: ${message}` }
    }
  }
  if (selection.folder !== undefined) {
    const folder = resolve(options.cwd, selection.folder)
    if (!options.workspaceEnabled(folder)) return disabledWorkspaceOutcome(folder)
    const outcome = await runTarget(folder)
    return outcomeFromRun(outcome.code, outcome.text)
  }
  if (!selection.workspace && !selection.all) {
    if (!options.workspaceEnabled(options.cwd)) return disabledWorkspaceOutcome(options.cwd)
    const outcome = await runTarget(options.cwd)
    return outcomeFromRun(outcome.code, outcome.text)
  }
  if (options.resolveWorkspaces === undefined) {
    return {
      kind: 'error',
      text: 'workspace targeting (--workspace / --all) is only available inside a DSH session with the workspace registry',
    }
  }
  let resolution: WolfCliWorkspaceResolution
  try {
    resolution = await options.resolveWorkspaces(options.sessionId ?? '', options.cwd)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: `workspace resolution failed: ${message}` }
  }
  if (selection.all && !selection.workspace) {
    const folders: string[] = []
    const seen = new Set<string>()
    for (const target of resolution.all) {
      for (const folder of target.folders) {
        if (seen.has(folder)) continue
        seen.add(folder)
        folders.push(folder)
      }
    }
    if (folders.length === 0) {
      return { kind: 'error', text: 'no enabled workspaces with folders are available' }
    }
    const runs: Array<{ label: string; outcome: WolfCliOutcome }> = []
    for (const folder of folders) {
      runs.push({ label: `folder ${folder}`, outcome: await runTarget(folder) })
    }
    return aggregateRuns(runs)
  }
  if (!supportsWorkspaceTargets(cleanedArgs)) {
    return {
      kind: 'error',
      text: '--workspace is only supported for status, bug search/archive, memory add and memory bug',
    }
  }
  if (selection.all) {
    const targets = resolution.all.filter((target) => target.totalMemoryActive)
    if (targets.length === 0) {
      return { kind: 'error', text: 'no workspaces have active total memory' }
    }
    const runs: Array<{ label: string; outcome: WolfCliOutcome }> = []
    for (const target of targets) {
      runs.push({
        label: `workspace ${target.id} (${target.title})`,
        outcome: await runTarget(target.root, { workspaceDataDir: target.dataDir, workspaceRoot: target.root }),
      })
    }
    return aggregateRuns(runs)
  }
  let target: WolfCliWorkspaceTarget | undefined
  if (selection.workspaceId !== undefined) {
    target = resolution.all.find((item) => item.id === selection.workspaceId)
    if (target === undefined) {
      return { kind: 'error', text: `workspace not found or disabled: ${selection.workspaceId}` }
    }
  } else {
    target = resolution.current
    if (target === undefined) {
      return { kind: 'error', text: 'current session is not attached to a workspace; use --workspace=<id>' }
    }
  }
  if (!target.totalMemoryActive) {
    return {
      kind: 'error',
      text: `workspace total memory is not active for ${target.id} (${target.title}); it needs a multi-folder workspace or workspaceMemory=always`,
    }
  }
  const outcome = await runTarget(target.root, { workspaceDataDir: target.dataDir, workspaceRoot: target.root })
  return outcomeFromRun(outcome.code, outcome.text)
}

/**
 * Register `/wolf-cli` on the host command registry.
 * @param service - the host `commands` service.
 * @param workspaceEnabled - the plugin's workspace enablement check.
 * @param getCerebrumWarnTokens - live getter for the plugin's cerebrum threshold.
 * @returns the registration disposer.
 */
export function registerWolfCliCommand(
  service: WolfCliCommandsService,
  workspaceEnabled: (root: string) => boolean,
  getCerebrumWarnTokens?: () => number,
  resolveWorkspaces?: WolfCliWorkspaceResolver,
): () => void {
  return service.register({
    name: WOLF_CLI_COMMAND_NAME,
    description: 'Run a dshwolf CLI subcommand in the current workspace',
    input: { hint: '<args>  e.g. status | scan | memory archive --workspace | status --all --workspace' },
    handler: (invocation) => executeWolfCliCommand({
      rawInput: invocation.rawInput ?? '',
      cwd: invocation.agent?.session?.header?.cwd ?? process.cwd(),
      workspaceEnabled,
      ...(getCerebrumWarnTokens !== undefined ? { cerebrumWarnTokens: getCerebrumWarnTokens() } : {}),
      ...(resolveWorkspaces !== undefined ? { resolveWorkspaces } : {}),
      sessionId: String(invocation.agent?.id ?? invocation.agent?.session?.id ?? ''),
    }),
  })
}
