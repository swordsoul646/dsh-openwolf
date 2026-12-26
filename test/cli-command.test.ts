import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context, Service } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import * as openwolf from '../src/index.ts'
import {
  WOLF_CLI_COMMAND_NAME,
  splitWolfCliArgs,
  isLongRunningWolfCliCommand,
  clampWolfCliOutput,
  executeWolfCliCommand,
  registerWolfCliCommand,
  runWolfCli,
  type WolfCliCommandsService,
  type WolfCliInvocation,
} from '../src/cli-command.ts'

let dir = ''

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openwolf-cli-command-'))
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src/app.ts'), 'export function app() { return 1 }\n')
  await writeFile(join(dir, 'README.md'), '# cli-command fixture\n')
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

const alwaysEnabled = () => true

test('splitWolfCliArgs splits words, quotes, and literal backslashes', () => {
  assert.deepEqual(splitWolfCliArgs(''), [])
  assert.deepEqual(splitWolfCliArgs('   \t '), [])
  assert.deepEqual(splitWolfCliArgs('  status  '), ['status'])
  assert.deepEqual(splitWolfCliArgs('find "image pipeline" --limit=5'), ['find', 'image pipeline', '--limit=5'])
  assert.deepEqual(splitWolfCliArgs("cron add nightly '0 * * * *' scan"), ['cron', 'add', 'nightly', '0 * * * *', 'scan'])
  assert.deepEqual(splitWolfCliArgs('a "" b'), ['a', '', 'b'])
  assert.deepEqual(splitWolfCliArgs('map --dir=C:\\Users\\me\\proj'), ['map', '--dir=C:\\Users\\me\\proj'])
  assert.deepEqual(splitWolfCliArgs("find 'unterminated"), ['find', 'unterminated'])
})

test('long-running commands are recognized', () => {
  assert.equal(isLongRunningWolfCliCommand(['dashboard']), true)
  assert.equal(isLongRunningWolfCliCommand(['dashboard', '--port=3310']), true)
  assert.equal(isLongRunningWolfCliCommand(['serve']), true)
  assert.equal(isLongRunningWolfCliCommand(['daemon', 'start']), false)
  assert.equal(isLongRunningWolfCliCommand(['status']), false)
  assert.equal(isLongRunningWolfCliCommand([]), false)
})

test('clampWolfCliOutput keeps short text and caps long text', () => {
  assert.equal(clampWolfCliOutput('short', 100), 'short')
  const long = 'x'.repeat(1000)
  const capped = clampWolfCliOutput(long, 200)
  assert.ok(capped.length <= 200)
  assert.ok(capped.includes('output truncated'))
})

test('bare /wolf-cli prints the CLI usage', async () => {
  const result = await executeWolfCliCommand({ rawInput: '', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(result.kind, 'success')
  assert.match(result.text ?? '', /usage: dshwolf/)
})

test('--version reports the CLI version', async () => {
  const result = await executeWolfCliCommand({ rawInput: ' --version', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(result.kind, 'success')
  assert.match(result.text ?? '', /^dshwolf \d+\.\d+\.\d+/)
})

test('unknown commands settle as errors with usage on stderr', async () => {
  const result = await executeWolfCliCommand({ rawInput: 'no-such-command', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /^\[stderr\] /)
  assert.match(result.text, /usage: dshwolf/)
})

test('dashboard is rejected instead of hanging the chat command', async () => {
  const result = await executeWolfCliCommand({ rawInput: 'dashboard', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /keeps running/)
  await assert.rejects(access(join(dir, '.dshwolf')))
})

test('disabled workspaces reject subcommands but still allow help/version', async () => {
  const disabled = () => false
  const blocked = await executeWolfCliCommand({ rawInput: 'status', cwd: dir, workspaceEnabled: disabled })
  assert.equal(blocked.kind, 'error')
  assert.match(blocked.text, /disabled for workspace/)
  const help = await executeWolfCliCommand({ rawInput: '--help', cwd: dir, workspaceEnabled: disabled })
  assert.equal(help.kind, 'success')
  const bare = await executeWolfCliCommand({ rawInput: '', cwd: dir, workspaceEnabled: disabled })
  assert.equal(bare.kind, 'success')
})

test('runWolfCli uses the given cwd, not the host process cwd', async () => {
  const outcome = await runWolfCli(['scan'], dir)
  assert.equal(outcome.code, 0)
  assert.match(outcome.text, /scanned/)
  const anatomy = await readFile(join(dir, '.dshwolf', 'anatomy.md'), 'utf8')
  assert.match(anatomy, /README\.md/)
})

test('scan through the command writes the brain in the session workspace', async () => {
  const result = await executeWolfCliCommand({ rawInput: 'scan', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /scanned/)
  const status = await executeWolfCliCommand({ rawInput: 'status', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(status.kind, 'success')
  assert.match(status.text, /dsh-openwolf|brain|\.dshwolf/i)
})

test('status uses the plugin cerebrum threshold when provided, else the workspace budget', async () => {
  const plain = await executeWolfCliCommand({ rawInput: 'status', cwd: dir, workspaceEnabled: alwaysEnabled })
  assert.equal(plain.kind, 'success')
  assert.match(plain.text, /cerebrum: ~\d+ tokens \(budget 2000\)/)

  const strict = await executeWolfCliCommand({
    rawInput: 'status',
    cwd: dir,
    workspaceEnabled: alwaysEnabled,
    cerebrumWarnTokens: 5,
  })
  assert.equal(strict.kind, 'success')
  assert.match(strict.text, /cerebrum: ~\d+ tokens \(budget 5\) — over budget/)

  const json = await executeWolfCliCommand({
    rawInput: 'status --json',
    cwd: dir,
    workspaceEnabled: alwaysEnabled,
    cerebrumWarnTokens: 5,
  })
  assert.equal(json.kind, 'success')
  assert.match(json.text, /"cerebrumBudget":5/)
})

test('a chat sentence parsed as a status argument does not create a directory', async () => {
  const stray = '这些都做完后走新版本发布流程'
  const result = await executeWolfCliCommand({
    rawInput: `status ${stray}`,
    cwd: dir,
    workspaceEnabled: alwaysEnabled,
  })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /directory not found/)
  await assert.rejects(access(join(dir, stray)))
})

test('registerWolfCliCommand reads the cerebrum threshold live on every invocation', async () => {
  let definition: Parameters<WolfCliCommandsService['register']>[0] | undefined
  const service: WolfCliCommandsService = {
    register(def) {
      definition = def
      return () => {}
    },
  }
  let threshold = 11
  registerWolfCliCommand(service, alwaysEnabled, () => threshold)
  assert.ok(definition !== undefined)
  const invocation: WolfCliInvocation = {
    rawInput: 'status',
    agent: { session: { header: { cwd: dir } } },
  }
  const first = await definition.handler(invocation)
  assert.equal(first.kind, 'success')
  assert.match(first.text ?? '', /cerebrum: ~\d+ tokens \(budget 11\)/)
  threshold = 22
  const second = await definition.handler(invocation)
  assert.equal(second.kind, 'success')
  assert.match(second.text ?? '', /cerebrum: ~\d+ tokens \(budget 22\)/)
})

test('registerWolfCliCommand registers wolf-cli and routes invocations to the session cwd', async () => {
  let definition: Parameters<WolfCliCommandsService['register']>[0] | undefined
  let disposed = false
  const service: WolfCliCommandsService = {
    register(def) {
      definition = def
      return () => { disposed = true }
    },
  }
  const dispose = registerWolfCliCommand(service, alwaysEnabled)
  assert.ok(definition !== undefined)
  assert.equal(definition.name, WOLF_CLI_COMMAND_NAME)
  assert.equal(WOLF_CLI_COMMAND_NAME, 'wolf-cli')
  assert.ok(definition.description.length > 0)
  assert.ok((definition.input?.hint.length ?? 0) > 0)

  const invocation: WolfCliInvocation = {
    rawInput: ' --version',
    agent: { session: { header: { cwd: dir } } },
  }
  const result = await definition.handler(invocation)
  assert.equal(result.kind, 'success')
  assert.match(result.text ?? '', /^dshwolf /)

  // A command without an agent cwd falls back to the host cwd.
  const fallback = await definition.handler({ rawInput: ' --version' })
  assert.equal(fallback.kind, 'success')

  dispose()
  assert.equal(disposed, true)
})

test('the plugin registers /wolf-cli when a host command service is composed', async () => {
  class FakeCommands extends Service {
    definition: Parameters<WolfCliCommandsService['register']>[0] | undefined
    constructor(ctx: Context) {
      super(ctx, 'commands')
    }
    register(definition: Parameters<WolfCliCommandsService['register']>[0]) {
      this.definition = definition
      return () => {}
    }
  }
  const app = new Context()
  app.plugin(SystemPrompt)
  app.plugin(ToolRuntime)
  app.plugin(openwolf, { watch: false, skillsEnabled: false, digestEnabled: false, cerebrumWarnTokens: 7 })
  app.plugin(FakeCommands)

  let commands: FakeCommands | undefined
  for (let i = 0; i < 200; i++) {
    commands = app.get('commands') as FakeCommands | undefined
    if (commands?.definition !== undefined) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(commands, 'commands service mounted')
  assert.ok(commands.definition, 'wolf-cli command registered through ctx.inject')
  assert.equal(commands.definition.name, 'wolf-cli')
  const result = await commands.definition.handler({
    rawInput: ' --version',
    agent: { session: { header: { cwd: dir } } },
  })
  assert.equal(result.kind, 'success')
  assert.match(result.text ?? '', /^dshwolf /)

  // The plugin's live cerebrum threshold reaches the CLI through the command.
  const status = await commands.definition.handler({
    rawInput: 'status',
    agent: { session: { header: { cwd: dir } } },
  })
  assert.equal(status.kind, 'success')
  assert.match(status.text ?? '', /cerebrum: ~\d+ tokens \(budget 7\)/)
})
