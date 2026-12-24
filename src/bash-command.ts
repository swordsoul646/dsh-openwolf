/**
 * Pure shell-command recognition for the Bash output governor.
 *
 * The parser is deliberately conservative: it recognizes a useful subset of
 * POSIX-ish commands that DSH's bash tool commonly runs, and returns `null`
 * (no read target / `generic` family) instead of guessing when a command uses
 * pipes, redirections, expansions, globs, or unknown option forms.
 *
 * It is independent of OpenWolf (MIT; the AGPL reference is only a behavioral
 * spec) and performs no I/O.
 *
 * @module dsh-openwolf/bash-command
 */

/** Command families used by the Bash governor. */
export const BASH_COMMAND_FAMILIES = [
  'file-read',
  'grep',
  'git-show',
  'git-diff',
  'diff',
  'git',
  'test',
  'build',
  'generic',
] as const

/** One recognized command family. */
export type BashCommandFamily = (typeof BASH_COMMAND_FAMILIES)[number]

/**
 * The line range a simple file-read command prints.
 *
 * - `all`: the whole file (`cat`, `nl`, `tac`, `sed -n 'p'`).
 * - `lines`: a bounded 1-based inclusive range (`sed -n '10,20p'`).
 * - `from`: from a 1-based line to EOF (`tail -n +5`, `sed -n '10,$p'`).
 * - `head` / `tail`: a count from the head or tail (`head -n 20`, `tail -20`).
 */
export type BashReadRange =
  | { kind: 'all' }
  | { kind: 'lines'; start: number; end: number }
  | { kind: 'from'; start: number }
  | { kind: 'head'; count: number }
  | { kind: 'tail'; count: number }

/** A single-file read target recognized in a simple command. */
export interface BashReadInfo {
  /** The path exactly as written in the command (no normalization). */
  path: string
  range: BashReadRange
}

/** Result of parsing one shell command string. */
export interface ParsedBashCommand {
  /** The original command string, unchanged. */
  command: string
  /** The most relevant family for the output this command prints. */
  family: BashCommandFamily
  /**
   * Present only when the entire command is one simple single-file read:
   * no pipes, `&&`/`;` chains, redirections, expansions, or globs.
   */
  read?: BashReadInfo
}

interface WordToken {
  kind: 'word'
  value: string
  /**
   * True when the word contains an unquoted expansion or glob (`$`, backtick,
   * `*`, `?`, `[`, `{`, or a leading `~`). Such a word cannot be treated as a
   * concrete path.
   */
  unsafe: boolean
}

interface OperatorToken {
  kind: 'operator'
  value: string
}

type ShellToken = WordToken | OperatorToken

interface SimpleCommand {
  /** Lowercased basename with a `.exe`/`.cmd`/`.bat` suffix removed. */
  name: string
  args: WordToken[]
}

/** Priority when several commands appear in a chain or pipeline. */
const FAMILY_PRIORITY: Record<BashCommandFamily, number> = {
  'file-read': 4,
  grep: 6,
  'git-show': 5,
  'git-diff': 5,
  diff: 4,
  git: 3,
  test: 7,
  build: 7,
  generic: 1,
}

// ── tokenizer ─────────────────────────────────────────────────────────────

/**
 * Split a command into words and unquoted operators. Quotes are removed from
 * word values; unquoted expansions/globs set `unsafe` on the word.
 */
function tokenizeShell(input: string): ShellToken[] {
  const tokens: ShellToken[] = []
  const n = input.length
  let word = ''
  let inWord = false
  let unsafe = false
  let i = 0

  const flush = (): void => {
    if (!inWord) return
    tokens.push({ kind: 'word', value: word, unsafe })
    word = ''
    inWord = false
    unsafe = false
  }
  const operator = (value: string): void => {
    flush()
    tokens.push({ kind: 'operator', value })
  }

  while (i < n) {
    const ch = input[i]!

    if (ch === ' ' || ch === '\t' || ch === '\r') {
      flush()
      i++
      continue
    }
    if (ch === '\n') {
      operator('\n')
      i++
      continue
    }
    // A `#` at the start of a word starts a comment through end of line.
    if (ch === '#' && !inWord) {
      while (i < n && input[i] !== '\n') i++
      continue
    }
    if (ch === ';' || ch === '(' || ch === ')') {
      operator(ch)
      i++
      continue
    }
    if (ch === '&') {
      const next = input[i + 1]
      if (next === '&') {
        operator('&&')
        i += 2
      } else if (next === '>') {
        operator('&>')
        i += 2
      } else {
        operator('&')
        i++
      }
      continue
    }
    if (ch === '|') {
      const next = input[i + 1]
      if (next === '|') {
        operator('||')
        i += 2
      } else if (next === '&') {
        operator('|&')
        i += 2
      } else {
        operator('|')
        i++
      }
      continue
    }
    if (ch === '>' || ch === '<') {
      if (input[i + 1] === ch) {
        operator(ch + ch)
        i += 2
      } else {
        operator(ch)
        i++
      }
      continue
    }
    if (ch === "'") {
      inWord = true
      i++
      while (i < n && input[i] !== "'") {
        word += input[i]!
        i++
      }
      if (i < n) i++ // closing quote
      continue
    }
    if (ch === '"') {
      inWord = true
      i++
      while (i < n && input[i] !== '"') {
        const c = input[i]!
        if (c === '\\') {
          const next = input[i + 1]
          if (next === '\n') {
            i += 2 // line continuation
            continue
          }
          if (next === '"' || next === '\\' || next === '$' || next === '`') {
            word += next
            i += 2
            continue
          }
          // POSIX: a backslash before any other character stays literal.
          word += '\\'
          i++
          continue
        }
        if (c === '$' || c === '`') unsafe = true
        word += c
        i++
      }
      if (i < n) i++ // closing quote
      continue
    }
    if (ch === '\\') {
      inWord = true
      const next = input[i + 1]
      if (next === '\n') {
        i += 2
        continue
      }
      if (next !== undefined) {
        word += next
        i += 2
      } else {
        word += '\\'
        i++
      }
      continue
    }
    if (ch === '$' || ch === '`') {
      unsafe = true
      word += ch
      inWord = true
      i++
      continue
    }
    if (ch === '*' || ch === '?' || ch === '[' || ch === '{' || ch === '}') {
      unsafe = true
      word += ch
      inWord = true
      i++
      continue
    }
    if (ch === '~' && !inWord) unsafe = true
    word += ch
    inWord = true
    i++
  }

  flush()
  return tokens
}

/** Split tokens into simple commands at every unquoted operator. */
function commandGroups(tokens: ShellToken[]): WordToken[][] {
  const groups: WordToken[][] = []
  let current: WordToken[] = []
  for (const token of tokens) {
    if (token.kind === 'operator') {
      if (current.length > 0) {
        groups.push(current)
        current = []
      }
    } else {
      current.push(token)
    }
  }
  if (current.length > 0) groups.push(current)
  return groups
}

// ── command normalization ────────────────────────────────────────────────

function isEnvAssignment(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(value)
}

function commandBaseName(value: string): string {
  const parts = value.split(/[\\/]+/)
  let base = (parts[parts.length - 1] ?? '').toLowerCase()
  base = base.replace(/\.(?:exe|cmd|bat|com)$/i, '')
  return base
}

const WRAPPER_NAMES = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'time'])
const WRAPPER_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  command: new Set(),
  builtin: new Set(),
  exec: new Set(['-a']),
  nohup: new Set(),
  time: new Set(['-f', '-o', '--format', '--output']),
}

/** Strip leading env assignments and harmless wrappers (`env`, `command`, `time`). */
function normalizeCommand(words: WordToken[]): SimpleCommand | null {
  let i = 0
  for (;;) {
    while (i < words.length && isEnvAssignment(words[i]!.value)) i++
    const head = words[i]
    if (head === undefined) return null
    const name = commandBaseName(head.value)
    if (!WRAPPER_NAMES.has(name)) {
      return { name, args: words.slice(i + 1) }
    }
    const valueOptions = WRAPPER_VALUE_OPTIONS[name] ?? new Set<string>()
    i++
    let done = false
    while (!done && i < words.length) {
      const token = words[i]!
      const value = token.value
      if (value === '--') {
        i++
        done = true
        continue
      }
      if (value.startsWith('-') && value !== '-') {
        const option = value.split('=')[0]!
        if (valueOptions.has(option) && !value.includes('=')) i += 2
        else i++
        continue
      }
      if (isEnvAssignment(value)) {
        i++
        continue
      }
      break
    }
    // Loop again: another wrapper or env assignment may follow.
  }
}

// ── simple file-read recognition ─────────────────────────────────────────

interface OptionSpec {
  shortValue: ReadonlySet<string>
  shortBool: ReadonlySet<string>
  longValue: ReadonlySet<string>
  longBool: ReadonlySet<string>
}

/**
 * Parse GNU-style options, collecting operands. Unknown options make the
 * command non-simple (conservative: the caller can still use the family).
 */
function parseOptionArgs(args: WordToken[], spec: OptionSpec): { files: WordToken[] } | null {
  const files: WordToken[] = []
  let optionsDone = false
  let i = 0
  while (i < args.length) {
    const token = args[i]!
    const value = token.value
    if (!optionsDone) {
      if (value === '--') {
        optionsDone = true
        i++
        continue
      }
      if (value.startsWith('--')) {
        const eq = value.indexOf('=')
        const name = eq === -1 ? value : value.slice(0, eq)
        if (name === '--help' || name === '--version') return null
        if (spec.longValue.has(name)) {
          if (eq === -1) {
            if (args[i + 1] === undefined) return null
            i++
          }
          i++
          continue
        }
        if (spec.longBool.has(name)) {
          i++
          continue
        }
        return null
      }
      if (value.startsWith('-') && value !== '-') {
        const chars = value.slice(1)
        let j = 0
        while (j < chars.length) {
          const ch = chars[j]!
          if (spec.shortValue.has(ch)) {
            if (j === chars.length - 1) {
              if (args[i + 1] === undefined) return null
              i++
            }
            j = chars.length // a value consumes the rest of the token
            break
          }
          if (!spec.shortBool.has(ch)) return null
          j++
        }
        i++
        continue
      }
    }
    files.push(token)
    i++
  }
  return { files }
}

function oneFileRange(files: WordToken[], range: BashReadRange): BashReadInfo | null {
  if (files.length !== 1) return null
  const file = files[0]!
  if (file.unsafe || file.value === '' || file.value === '-') return null
  return { path: file.value, range }
}

const CAT_OPTIONS: OptionSpec = {
  shortValue: new Set(),
  shortBool: new Set(['A', 'b', 'e', 'E', 'n', 's', 't', 'T', 'u', 'v']),
  longValue: new Set(),
  longBool: new Set([
    '--number', '--number-nonblank', '--show-ends', '--squeeze-blank',
    '--show-tabs', '--show-nonprinting', '--show-all', '--verbose',
  ]),
}

const NL_OPTIONS: OptionSpec = {
  shortValue: new Set(['b', 'd', 'f', 'h', 'i', 'l', 'n', 's', 'v', 'w']),
  shortBool: new Set(),
  longValue: new Set([
    '--body-numbering', '--section-delimiter', '--footer-numbering',
    '--header-numbering', '--line-increment', '--join-blank-lines',
    '--number-format', '--number-separator', '--starting-line-number',
    '--number-width',
  ]),
  longBool: new Set(),
}

const TAC_OPTIONS: OptionSpec = {
  shortValue: new Set(['s']),
  shortBool: new Set(['b', 'r']),
  longValue: new Set(['--separator']),
  longBool: new Set(['--before', '--regex']),
}

function parseCat(args: WordToken[]): BashReadInfo | null {
  const parsed = parseOptionArgs(args, CAT_OPTIONS)
  return parsed === null ? null : oneFileRange(parsed.files, { kind: 'all' })
}

function parseNl(args: WordToken[]): BashReadInfo | null {
  const parsed = parseOptionArgs(args, NL_OPTIONS)
  return parsed === null ? null : oneFileRange(parsed.files, { kind: 'all' })
}

function parseTac(args: WordToken[]): BashReadInfo | null {
  const parsed = parseOptionArgs(args, TAC_OPTIONS)
  return parsed === null ? null : oneFileRange(parsed.files, { kind: 'all' })
}

function parseHeadTailRange(kind: 'head' | 'tail', spec: string | undefined): BashReadRange | null {
  const raw = (spec ?? '10').trim()
  if (raw === '') return null
  if (kind === 'head') {
    if (raw.startsWith('-')) return null // "all but last N" cannot be expressed as head/tail
    const match = /^\+?(\d+)$/.exec(raw)
    if (match === null) return null
    return { kind: 'head', count: Number(match[1]) }
  }
  if (raw.startsWith('+')) {
    const match = /^\+(\d+)$/.exec(raw)
    if (match === null) return null
    const start = Number(match[1])
    if (start < 1) return null
    return { kind: 'from', start }
  }
  const match = /^-?(\d+)$/.exec(raw)
  if (match === null) return null
  return { kind: 'tail', count: Number(match[1]) }
}

function parseHeadTail(kind: 'head' | 'tail', args: WordToken[]): BashReadInfo | null {
  let lineSpec: string | undefined
  let bytes = false
  let follow = false
  let zero = false
  let optionsDone = false
  const files: WordToken[] = []
  let i = 0

  while (i < args.length) {
    const token = args[i]!
    const value = token.value
    if (!optionsDone) {
      if (value === '--') {
        optionsDone = true
        i++
        continue
      }
      if (value.startsWith('--')) {
        const eq = value.indexOf('=')
        const name = eq === -1 ? value : value.slice(0, eq)
        const attached = eq === -1 ? undefined : value.slice(eq + 1)
        if (name === '--lines') {
          if (attached !== undefined) {
            lineSpec = attached
          } else {
            const next = args[i + 1]?.value
            if (next === undefined) return null
            lineSpec = next
            i++
          }
          i++
          continue
        }
        if (name === '--bytes') {
          bytes = true
          if (attached === undefined) {
            if (args[i + 1] === undefined) return null
            i++
          }
          i++
          continue
        }
        if (name === '--follow' || name === '--retry') {
          follow = true
          i++
          continue
        }
        if (name === '--quiet' || name === '--silent' || name === '--verbose') {
          i++
          continue
        }
        if (name === '--zero-terminated') {
          zero = true
          i++
          continue
        }
        return null
      }
      if (value.startsWith('-') && value !== '-') {
        if (/^-\d+$/.test(value)) {
          lineSpec = value.slice(1)
          i++
          continue
        }
        if (value.startsWith('-n')) {
          const rest = value.slice(2)
          if (rest !== '') {
            lineSpec = rest
          } else {
            const next = args[i + 1]?.value
            if (next === undefined) return null
            lineSpec = next
            i++
          }
          i++
          continue
        }
        if (value.startsWith('-c')) {
          bytes = true
          const rest = value.slice(2)
          if (rest === '') {
            if (args[i + 1] === undefined) return null
            i++
          }
          i++
          continue
        }
        if (value === '-q' || value === '-v') {
          i++
          continue
        }
        if (value === '-f' || value === '-F') {
          follow = true
          i++
          continue
        }
        if (value === '-z') {
          zero = true
          i++
          continue
        }
        return null
      }
    }
    files.push(token)
    i++
  }

  const info = oneFileRange(files, { kind: 'all' })
  if (info === null || bytes || follow || zero) return null
  const range = parseHeadTailRange(kind, lineSpec)
  return range === null ? null : { path: info.path, range }
}

interface SedExpression {
  value: string
  unsafe: boolean
}

function parseSedScript(script: string): BashReadRange | null {
  const match = /^\s*(?:(\d+)(?:,(\d+|\$))?)?p\s*$/.exec(script)
  if (match === null) return null
  const startText = match[1]
  const endText = match[2]
  if (startText === undefined) return { kind: 'all' }
  const start = Number(startText)
  if (start < 1) return null
  if (endText === undefined) return { kind: 'lines', start, end: start }
  if (endText === '$') return { kind: 'from', start }
  const end = Number(endText)
  if (end < start) return null
  return { kind: 'lines', start, end }
}

function parseSed(args: WordToken[]): BashReadInfo | null {
  let quiet = false
  const expressions: SedExpression[] = []
  const positionals: WordToken[] = []
  let optionsDone = false
  let i = 0

  while (i < args.length) {
    const token = args[i]!
    const value = token.value
    if (!optionsDone) {
      if (value === '--') {
        optionsDone = true
        i++
        continue
      }
      if (value.startsWith('--')) {
        const eq = value.indexOf('=')
        const name = eq === -1 ? value : value.slice(0, eq)
        const attached = eq === -1 ? undefined : value.slice(eq + 1)
        if (name === '--quiet' || name === '--silent') {
          quiet = true
          i++
          continue
        }
        if (name === '--expression') {
          if (attached !== undefined) {
            expressions.push({ value: attached, unsafe: token.unsafe })
          } else {
            const next = args[i + 1]
            if (next === undefined) return null
            expressions.push({ value: next.value, unsafe: next.unsafe })
            i++
          }
          i++
          continue
        }
        if (
          name === '--regexp-extended' || name === '--posix' || name === '--separate' ||
          name === '--unbuffered' || name === '--debug' || name === '--sandbox'
        ) {
          i++
          continue
        }
        return null
      }
      if (value.startsWith('-') && value !== '-') {
        const chars = value.slice(1)
        let j = 0
        while (j < chars.length) {
          const ch = chars[j]!
          if (ch === 'n') {
            quiet = true
            j++
            continue
          }
          if (ch === 'E' || ch === 'r' || ch === 's' || ch === 'u') {
            j++
            continue
          }
          if (ch === 'e') {
            const rest = chars.slice(j + 1)
            if (rest !== '') {
              expressions.push({ value: rest, unsafe: token.unsafe })
              j = chars.length
              break
            }
            const next = args[i + 1]
            if (next === undefined) return null
            expressions.push({ value: next.value, unsafe: next.unsafe })
            i++
            j = chars.length
            break
          }
          return null
        }
        i++
        continue
      }
    }
    positionals.push(token)
    i++
  }

  if (expressions.length > 1) return null
  let script: SedExpression
  let files: WordToken[]
  if (expressions.length === 1) {
    script = expressions[0]!
    files = positionals
  } else {
    const first = positionals[0]
    if (first === undefined) return null
    script = { value: first.value, unsafe: first.unsafe }
    files = positionals.slice(1)
  }
  if (!quiet || script.unsafe) return null
  const info = oneFileRange(files, { kind: 'all' })
  if (info === null) return null
  const range = parseSedScript(script.value)
  return range === null ? null : { path: info.path, range }
}

function parseReadCommand(command: SimpleCommand): BashReadInfo | null {
  switch (command.name) {
    case 'cat':
      return parseCat(command.args)
    case 'head':
      return parseHeadTail('head', command.args)
    case 'tail':
      return parseHeadTail('tail', command.args)
    case 'sed':
      return parseSed(command.args)
    case 'nl':
      return parseNl(command.args)
    case 'tac':
      return parseTac(command.args)
    default:
      return null
  }
}

// ── family classification ────────────────────────────────────────────────

const GREP_COMMANDS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ripgrep', 'ag', 'ack', 'ack-grep', 'pt', 'sift'])
const FILE_READ_COMMANDS = new Set(['cat', 'head', 'tail', 'sed', 'nl', 'tac'])
const DIFF_COMMANDS = new Set(['diff', 'delta', 'colordiff', 'icdiff'])
const TEST_COMMANDS = new Set([
  'vitest', 'jest', 'mocha', 'ava', 'tap', 'pytest', 'py.test', 'tox', 'nox',
  'phpunit', 'rspec', 'bats', 'ctest', 'jasmine', 'karma', 'qunit', 'cucumber-js',
  'web-test-runner', 'ts-mocha', 'uvu',
])

const PACKAGE_MANAGER_VALUE_OPTIONS = new Set([
  '--filter', '--filter-prod', '-F', '--dir', '-C', '--prefix', '--registry',
  '--cwd', '--workspace', '--store-dir', '--cache-dir', '--global-dir',
  '--virtual-store-dir',
])

const RUNNER_VALUE_OPTIONS = new Set([
  '-p', '--package', '--registry', '--node-arg', '-c', '--call',
])

const GIT_VALUE_OPTIONS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path',
  '--super-prefix', '--config-env',
])

const DENO_VALUE_OPTIONS = new Set([
  '-c', '--config', '--import-map', '--env-file', '--lock', '--ext', '--cwd',
  '--location', '--vendor', '--reload', '--node-modules-dir',
])

const GO_VALUE_OPTIONS = new Set([
  '-C', '-o', '-mod', '-modfile', '-tags', '-exec', '-p', '-gcflags', '-ldflags',
])

const CARGO_VALUE_OPTIONS = new Set([
  '--manifest-path', '--target', '--features', '-F', '--package', '-p', '--profile',
  '--config', '--target-dir', '-Z',
])

const DOTNET_VALUE_OPTIONS = new Set([
  '--configuration', '-c', '--framework', '-f', '--runtime', '-r', '--output',
  '-o', '--project', '--property',
])

const GRADLE_VALUE_OPTIONS = new Set([
  '-p', '--project-dir', '-b', '--build-file', '-x', '--exclude-task',
  '--settings-file', '--gradle-user-home', '-g',
])

const MAVEN_VALUE_OPTIONS = new Set([
  '-f', '--file', '-P', '--activate-profiles', '-s', '--settings',
  '-gs', '--global-settings', '-T', '--threads', '-pl', '--projects',
])

const PYTHON_VALUE_OPTIONS = new Set([
  '-m', '-c', '-W', '-X', '--check-hash-based-pycs',
])

/** Remove options (and their attached/separate values), preserving operands. */
function positionalAfterOptions(args: WordToken[], valueOptions: ReadonlySet<string>): WordToken[] {
  const out: WordToken[] = []
  let optionsDone = false
  let i = 0
  while (i < args.length) {
    const token = args[i]!
    const value = token.value
    if (!optionsDone) {
      if (value === '--') {
        optionsDone = true
        i++
        continue
      }
      if (value.startsWith('-') && value !== '-') {
        const eq = value.indexOf('=')
        const name = eq === -1 ? value : value.slice(0, eq)
        if (valueOptions.has(name) && eq === -1) i += 2
        else i++
        continue
      }
    }
    out.push(token)
    i++
  }
  return out
}

function firstPositional(args: WordToken[], valueOptions: ReadonlySet<string> = new Set()): WordToken | undefined {
  return positionalAfterOptions(args, valueOptions)[0]
}

function classifyScriptName(name: string): BashCommandFamily {
  const lower = name.toLowerCase()
  if (/^(?:test|tests|test[:\-_]|e2e|integration|coverage)(?:$|[:\-_])/.test(lower)) return 'test'
  if (/(?:^|[:\-_])(?:test|tests|e2e|integration)(?:$|[:\-_])/.test(lower)) return 'test'
  if (/^(?:build|compile|bundle|typecheck|type-check|lint|check|prepare|package|release|dist)(?:$|[:\-_])/.test(lower)) return 'build'
  if (/^(?:format:check|validate)(?:$|[:\-_])/.test(lower)) return 'build'
  return 'generic'
}

function classifyBySubcommand(
  args: WordToken[],
  valueOptions: ReadonlySet<string>,
  testWords: ReadonlySet<string>,
  buildWords: ReadonlySet<string>,
): BashCommandFamily {
  const sub = firstPositional(args, valueOptions)?.value.toLowerCase()
  if (sub === undefined) return 'generic'
  if (testWords.has(sub)) return 'test'
  if (buildWords.has(sub)) return 'build'
  return 'generic'
}

function classifyRunner(args: WordToken[]): BashCommandFamily {
  const positional = positionalAfterOptions(args, RUNNER_VALUE_OPTIONS)
  if (positional.length === 0) return 'generic'
  const target = normalizeCommand(positional)
  return target === null ? 'generic' : classifySimpleCommand(target)
}

function classifyPackageManager(name: string, args: WordToken[]): BashCommandFamily {
  const positional = positionalAfterOptions(args, PACKAGE_MANAGER_VALUE_OPTIONS)
  const sub = positional[0]?.value.toLowerCase()
  if (sub === undefined) return 'generic'
  if (sub === 'test' || sub === 't') return 'test'
  if (sub === 'build' && name === 'bun') return 'build'
  if (sub === 'run' || sub === 'run-script' || sub === 'task') {
    const script = positional[1]?.value
    return script === undefined ? 'generic' : classifyScriptName(script)
  }
  if (sub === 'exec' || sub === 'x' || sub === 'dlx') {
    const rest = positional.slice(1)
    if (rest.length === 0) return 'generic'
    const target = normalizeCommand(rest)
    return target === null ? 'generic' : classifySimpleCommand(target)
  }
  const scriptFamily = classifyScriptName(sub)
  if (scriptFamily !== 'generic') return scriptFamily
  return 'generic'
}

function classifyGit(args: WordToken[]): BashCommandFamily {
  const positional = positionalAfterOptions(args, GIT_VALUE_OPTIONS)
  const sub = positional[0]?.value.toLowerCase()
  if (sub === undefined) return 'git'
  if (sub === 'grep') return 'grep'
  if (sub === 'show') return 'git-show'
  if (sub === 'diff' || sub === 'format-patch') return 'git-diff'
  if (sub === 'log' && args.some((arg) => arg.value === '-p' || arg.value === '--patch')) return 'git-diff'
  return 'git'
}

function classifyPython(args: WordToken[]): BashCommandFamily {
  for (let i = 0; i < args.length; i++) {
    const value = args[i]!.value
    if (value === '-m' || value === '--module') {
      const module = args[i + 1]?.value.toLowerCase()
      if (module === 'pytest' || module === 'unittest' || module === 'nose' || module === 'tox' || module === 'nox') return 'test'
      if (module === 'build') return 'build'
    }
  }
  const positional = positionalAfterOptions(args, PYTHON_VALUE_OPTIONS)
  if (positional[0]?.value.toLowerCase() === 'setup.py') {
    const sub = positional[1]?.value.toLowerCase()
    if (sub === 'test') return 'test'
    if (sub === 'build' || sub === 'bdist_wheel' || sub === 'sdist') return 'build'
  }
  return 'generic'
}

function classifyDeno(args: WordToken[]): BashCommandFamily {
  const positional = positionalAfterOptions(args, DENO_VALUE_OPTIONS)
  const sub = positional[0]?.value.toLowerCase()
  if (sub === 'test') return 'test'
  if (sub === 'task') {
    const script = positional[1]?.value
    return script === undefined ? 'generic' : classifyScriptName(script)
  }
  if (sub === 'compile' || sub === 'bundle' || sub === 'build') return 'build'
  return 'generic'
}

function classifyTargetTool(args: WordToken[]): BashCommandFamily {
  const words = positionalAfterOptions(args, new Set()).map((word) => word.value.toLowerCase())
  if (words.includes('test')) return 'test'
  if (words.includes('build') || words.includes('compile')) return 'build'
  return 'generic'
}

function classifyContainer(args: WordToken[]): BashCommandFamily {
  const positional = positionalAfterOptions(args, new Set())
  const words = positional.map((word) => word.value.toLowerCase())
  if (words[0] === 'build') return 'build'
  if ((words[0] === 'compose' || words[0] === 'buildx') && words.includes('build')) return 'build'
  return 'generic'
}

function classifySimpleCommand(command: SimpleCommand): BashCommandFamily {
  const { name, args } = command
  if (FILE_READ_COMMANDS.has(name)) return 'file-read'
  if (GREP_COMMANDS.has(name)) return 'grep'
  if (name === 'git') return classifyGit(args)
  if (DIFF_COMMANDS.has(name)) return 'diff'
  if (TEST_COMMANDS.has(name)) return 'test'
  if (name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun') {
    return classifyPackageManager(name, args)
  }
  if (name === 'npx' || name === 'pnpx' || name === 'bunx') return classifyRunner(args)
  if (name === 'node' || name === 'tsx') {
    return args.some((arg) => arg.value === '--test' || arg.value === '--test-only') ? 'test' : 'generic'
  }
  if (name === 'deno') return classifyDeno(args)
  if (name === 'python' || name === 'python3' || name === 'py') return classifyPython(args)
  if (name === 'go') {
    return classifyBySubcommand(args, GO_VALUE_OPTIONS, new Set(['test']), new Set(['build', 'install', 'vet']))
  }
  if (name === 'cargo') {
    return classifyBySubcommand(args, CARGO_VALUE_OPTIONS, new Set(['test']), new Set(['build', 'check']))
  }
  if (name === 'dotnet') {
    return classifyBySubcommand(args, DOTNET_VALUE_OPTIONS, new Set(['test']), new Set(['build', 'publish', 'pack']))
  }
  if (name === 'make' || name === 'gmake' || name === 'just') {
    const words = positionalAfterOptions(args, new Set()).map((word) => word.value.toLowerCase())
    if (words.some((word) => /^tests?$/.test(word) || word.startsWith('test-'))) return 'test'
    return name === 'make' || name === 'gmake' ? 'build' : 'generic'
  }
  if (name === 'gradle' || name === 'gradlew') {
    return classifyBySubcommand(
      args,
      GRADLE_VALUE_OPTIONS,
      new Set(['test', 'check', 'integrationtest']),
      new Set(['build', 'assemble', 'compilejava', 'classes', 'install']),
    )
  }
  if (name === 'mvn' || name === 'mvnw') {
    return classifyBySubcommand(
      args,
      MAVEN_VALUE_OPTIONS,
      new Set(['test', 'verify', 'integration-test']),
      new Set(['package', 'install', 'compile', 'deploy']),
    )
  }
  if (name === 'cmake') return args.some((arg) => arg.value === '--build') ? 'build' : 'generic'
  if (name === 'docker' || name === 'podman') return classifyContainer(args)
  if (name === 'vite' || name === 'next' || name === 'nuxt' || name === 'ng' || name === 'astro' || name === 'svelte-kit') {
    return classifyTargetTool(args)
  }
  if (name === 'turbo' || name === 'nx') return classifyTargetTool(args)
  if (name === 'playwright') {
    return classifyBySubcommand(args, new Set(), new Set(['test']), new Set())
  }
  if (name === 'cypress') {
    return classifyBySubcommand(args, new Set(), new Set(['run']), new Set())
  }
  if (name === 'zig') {
    return classifyBySubcommand(args, new Set(), new Set(['test']), new Set(['build']))
  }
  if (name === 'mix') {
    return classifyBySubcommand(args, new Set(), new Set(['test']), new Set(['compile', 'deps.get']))
  }
  if (name === 'sbt') {
    const words = positionalAfterOptions(args, new Set()).map((word) => word.value.toLowerCase())
    if (words.includes('test')) return 'test'
    if (words.includes('compile') || words.includes('package')) return 'build'
    return 'generic'
  }
  if (name === 'tsc' || name === 'webpack' || name === 'rollup' || name === 'esbuild' ||
      name === 'swc' || name === 'tsup' || name === 'parcel' || name === 'rustc' ||
      name === 'ninja' || name === 'msbuild' || name === 'xcodebuild' || name === 'bazel' ||
      name === 'buck' || name === 'react-scripts' || name === 'vue-cli-service') {
    return name === 'bazel'
      ? classifyBySubcommand(args, new Set(), new Set(['test']), new Set(['build']))
      : 'build'
  }
  return 'generic'
}

// ── public parsing API ───────────────────────────────────────────────────

/**
 * Parse a command into its family and, for a simple single-file read, the
 * path plus line range. The whole command must be one simple command for
 * `read` to be populated.
 */
export function parseBashCommand(command: string): ParsedBashCommand {
  const source = command.trim()
  const tokens = tokenizeShell(source)
  const groups = commandGroups(tokens)
  let family: BashCommandFamily = 'generic'
  let priority = FAMILY_PRIORITY.generic
  for (const words of groups) {
    const simple = normalizeCommand(words)
    if (simple === null) continue
    const candidate = classifySimpleCommand(simple)
    const candidatePriority = FAMILY_PRIORITY[candidate]
    if (candidatePriority > priority) {
      family = candidate
      priority = candidatePriority
    }
  }
  const parsed: ParsedBashCommand = { command, family }
  if (tokens.length > 0 && !tokens.some((token) => token.kind === 'operator')) {
    const simple = normalizeCommand(tokens as WordToken[])
    if (simple !== null) {
      const read = parseReadCommand(simple)
      if (read !== null) parsed.read = read
    }
  }
  return parsed
}

/**
 * Recognize a simple single-file read command and return its path and range.
 * Returns `null` for pipelines, chains, redirections, expansions, and
 * unrecognized option forms.
 */
export function parseSimpleFileRead(command: string): BashReadInfo | null {
  const tokens = tokenizeShell(command.trim())
  if (tokens.length === 0 || tokens.some((token) => token.kind === 'operator')) return null
  const simple = normalizeCommand(tokens as WordToken[])
  return simple === null ? null : parseReadCommand(simple)
}

/** Classify a command into one of the governor families. */
export function classifyBashCommand(command: string): BashCommandFamily {
  return parseBashCommand(command).family
}
