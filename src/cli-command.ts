/**
 * `/wolf-cli` — run the dshwolf companion CLI from a DSH chat command.
 *
 * The command handler reuses `main(argv, io, { cwd })` from `bin/wolf.mjs`, so
 * every CLI subcommand keeps its exact grammar and output. The workspace root
 * comes from the invoking agent's session instead of the host process cwd.
 *
 * @module dsh-openwolf/cli-command
 */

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

/** The slice of one command invocation this command needs. */
export interface WolfCliInvocation {
  readonly agent?: { session?: { header?: { cwd?: string } } }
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
export async function runWolfCli(argv: readonly string[], cwd: string, cerebrumWarnTokens?: number): Promise<WolfCliOutcome> {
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
  })
  return { code, text: clampWolfCliOutput(lines.join('\n')) }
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
  if (!helpOnly && !options.workspaceEnabled(options.cwd)) {
    return {
      kind: 'error',
      text: `dsh-openwolf is disabled for workspace "${options.cwd}". Enable it in Settings → Plugins → OpenWolf (enabled / workspaceMode / workspaces).`,
    }
  }
  if (isLongRunningWolfCliCommand(args)) {
    return {
      kind: 'error',
      text: `dshwolf ${args[0]} keeps running until stopped, so it cannot run as a chat command. Run it in a terminal instead: dshwolf ${args.join(' ')}`,
    }
  }
  try {
    const { code, text } = await runWolfCli(args, options.cwd, options.cerebrumWarnTokens)
    const body = text === ''
      ? (code === 0 ? 'dshwolf: no output' : `dshwolf exited with code ${code}`)
      : text
    return code === 0 ? { kind: 'success', text: body } : { kind: 'error', text: body }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: `dshwolf failed: ${message}` }
  }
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
): () => void {
  return service.register({
    name: WOLF_CLI_COMMAND_NAME,
    description: 'Run a dshwolf CLI subcommand in the current workspace',
    input: { hint: '<args>  e.g. status | scan | map | find <query> | --help' },
    handler: (invocation) => executeWolfCliCommand({
      rawInput: invocation.rawInput ?? '',
      cwd: invocation.agent?.session?.header?.cwd ?? process.cwd(),
      workspaceEnabled,
      ...(getCerebrumWarnTokens !== undefined ? { cerebrumWarnTokens: getCerebrumWarnTokens() } : {}),
    }),
  })
}
