import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  main,
  resolveToken,
  tightenTokenFileMode,
  createDaemonRecord,
  serializeDaemonRecord,
  parseDaemonPidFile,
  daemonRecordMatches,
  commandLineMatchesDaemon,
} from '../bin/wolf.mjs'
import { WolfBrain } from '../src/brain.ts'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir, hostname } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'

let dir = ''
let out = ''
let err = ''
const io = {
  out: (s) => { out += `${s}\n` },
  err: (s) => { err += `${s}\n` },
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Spawn a node process that just sleeps; tests kill only their own children. */
async function spawnSleeper(extraArgs: string[] = []): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...extraArgs], { stdio: 'ignore' })
  await once(child, 'spawn')
  assert.ok(child.pid !== undefined, 'child has a pid')
  return { child, pid: child.pid }
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

async function killChild(child: ChildProcess): Promise<void> {
  if (hasExited(child)) return
  try {
    child.kill('SIGKILL')
  } catch {
    // already gone
  }
  await promiseWithTimeout(once(child, 'exit'), 3000)
}

/** Resolve `true` if the promise settles before the timeout, else `false`. */
async function promiseWithTimeout(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return await Promise.race([
    promise.then(() => true, () => false),
    delay(ms).then(() => false),
  ])
}

async function writeDaemonPid(project: string, content: string): Promise<string> {
  const pidPath = join(project, '.dshwolf/daemon.pid')
  await mkdir(join(project, '.dshwolf'), { recursive: true })
  await writeFile(pidPath, content, 'utf8')
  return pidPath
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openwolf-cli-'))
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src/app.ts'), 'export function app() { return 1 }\n')
  await writeFile(join(dir, 'README.md'), '# cli fixture\n')
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('dshwolf init creates the brain', async () => {
  out = ''
  const code = await main(['init', dir], io)
  assert.equal(code, 0)
  assert.match(out, /brain initialized/)
  await assert.rejects(() => readFile(join(dir, '.dshwolf/config.json'), 'utf8').then(() => Promise.reject(new Error('missing'))), /missing/)
})

test('dshwolf init --agent deepseek-harness initializes brain AND wires the default profile', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-init-agent-'))
  await mkdir(join(profiles, 'web'), { recursive: true })
  await writeFile(join(profiles, 'web/package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    out = ''
    // --no-install keeps the test hermetic (no pnpm run, no network).
    assert.equal(await main(['init', dir, '--agent', 'deepseek-harness', '--no-install'], io), 0)
    assert.match(out, /brain initialized/)
    assert.match(out, /wired into profile 'web'/)
    const doc = JSON.parse(await readFile(join(profiles, 'web/package.json'), 'utf8'))
    assert.ok(doc.dependencies['@frankrwu/dsh-openwolf'], 'dependency added to web profile')
    assert.ok(doc.dsh.profile.bundles.includes('@frankrwu/dsh-openwolf'), 'bundle registered')
    // Aliases map to the same default profile.
    for (const alias of ['dsh', 'harness']) {
      out = ''
      assert.equal(await main(['init', dir, '--agent', alias, '--no-install'], io), 0)
      assert.match(out, /wired into profile 'web'/)
    }
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf init --agent <profile> wires that profile; --agent all wires every profile', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-init-agent2-'))
  for (const name of ['web', 'headless']) {
    await mkdir(join(profiles, name), { recursive: true })
    await writeFile(join(profiles, `${name}/package.json`), JSON.stringify({
      name: `dsh-profile-${name}`, private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
    }))
  }
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    out = ''
    assert.equal(await main(['init', dir, '--agent', 'headless', '--no-install'], io), 0)
    assert.match(out, /wired into profile 'headless'/)
    const doc = JSON.parse(await readFile(join(profiles, 'headless/package.json'), 'utf8'))
    assert.ok(doc.dependencies['@frankrwu/dsh-openwolf'])
    const webDoc = JSON.parse(await readFile(join(profiles, 'web/package.json'), 'utf8'))
    assert.equal(webDoc.dependencies['@frankrwu/dsh-openwolf'], undefined, 'web untouched by headless-only init')
    // --agent all wires every profile.
    out = ''
    assert.equal(await main(['init', dir, '--agent', 'all', '--no-install'], io), 0)
    assert.match(out, /wired into profile 'web'/)
    assert.match(out, /wired into profile 'headless'/)
    const webDoc2 = JSON.parse(await readFile(join(profiles, 'web/package.json'), 'utf8'))
    assert.ok(webDoc2.dependencies['@frankrwu/dsh-openwolf'], 'web wired by --agent all')
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf init --agent <unknown> fails cleanly', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-init-agent-bad-'))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    err = ''
    assert.equal(await main(['init', dir, '--agent', 'nope', '--no-install'], io), 1)
    assert.match(err, /no profile 'nope'/)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf scan builds the index and pins state', async () => {
  out = ''
  const code = await main(['scan', dir], io)
  assert.equal(code, 0)
  assert.match(out, /scanned 2 files/)
  const state = JSON.parse(await readFile(join(dir, '.dshwolf/hooks/_scan-state.json'), 'utf8'))
  assert.equal(state.total_files, 2)
  const anatomy = await readFile(join(dir, '.dshwolf/anatomy.md'), 'utf8')
  assert.match(anatomy, /src\/app\.ts/)
})

test('dshwolf scan --check is fresh, then detects drift after edits', async () => {
  out = ''
  let code = await main(['scan', '--check', dir], io)
  assert.equal(code, 0)
  assert.match(out, /INDEX FRESH/)
  await writeFile(join(dir, 'src/app.ts'), 'export function app() { return 2 }\n// changed\n')
  out = ''
  err = ''
  code = await main(['scan', '--check', dir], io)
  assert.equal(code, 1, 'drift exits 1 (CI-friendly)')
  assert.match(err, /index drifted/)
  assert.match(err, /src\/app\.ts/)
})

test('dshwolf status and report are healthy', async () => {
  out = ''
  assert.equal(await main(['status', dir], io), 0)
  assert.match(out, /digestBudget=1500/)
  out = ''
  assert.equal(await main(['report', dir], io), 0)
  assert.match(out, /token ledger: 0 sessions/)
})

test('unknown command prints usage and exits 2', async () => {
  out = ''
  err = ''
  assert.equal(await main(['frobnicate'], io), 2)
  assert.match(err, /usage:/)
})

test('--help / -h / bare invocation print grouped usage and exit 0', async () => {
  for (const args of [['--help'], ['-h'], []]) {
    out = ''
    err = ''
    assert.equal(await main(args, io), 0)
    assert.match(out, /usage: dshwolf <command>/)
    assert.match(out, /Brain lifecycle/)
    assert.match(out, /Memory & bugs/)
    assert.match(out, /Scheduling & serving/)
    assert.match(out, /Registry & backups/)
    assert.match(out, /Harness wiring/)
    assert.match(out, /--version/)
  }
})

test('--version prints the package version and exits 0', async () => {
  out = ''
  assert.equal(await main(['--version'], io), 0)
  assert.match(out, /dshwolf \d+\.\d+\.\d+ \(@frankrwu\/dsh-openwolf\)/)
})

test('subcommand help: cron/daemon/bug/harness --help and bare invocation', async () => {
  const cases: Array<[string[], RegExp]> = [
    [['cron', '--help'], /usage: dshwolf cron <add\|list\|run\|remove/],
    [['cron', '-h'], /usage: dshwolf cron/],
    [['cron'], /usage: dshwolf cron/],
    [['daemon', '--help'], /usage: dshwolf daemon <start\|stop/],
    [['daemon'], /usage: dshwolf daemon/],
    [['bug', '--help'], /usage: dshwolf bug search/],
    [['bug'], /usage: dshwolf bug search/],
    [['harness', '--help'], /usage: dshwolf harness <status\|add>/],
    [['harness', '-h'], /usage: dshwolf harness/],
  ]
  for (const [args, re] of cases) {
    out = ''
    err = ''
    assert.equal(await main(args, io), 0, `${args.join(' ')} exits 0`)
    assert.match(out, re, `${args.join(' ')} shows subcommand usage`)
  }
})

test('top-level help points at subcommand help', async () => {
  out = ''
  assert.equal(await main(['--help'], io), 0)
  assert.match(out, /dshwolf <command> --help/)
})

test('cron add/list/run/remove round-trip', async () => {
  out = ''
  assert.equal(await main(['cron', 'add', 'nightly', '30 2 * * *', 'scan', dir], io), 0)
  assert.match(out, /added cron task/)
  out = ''
  assert.equal(await main(['cron', 'list', dir], io), 0)
  const listed = out
  assert.match(listed, /nightly/)
  const id = listed.match(/task-[a-z0-9]+/)?.[0] ?? ''
  assert.ok(id.length > 0, 'task id extracted')
  out = ''
  assert.equal(await main(['cron', 'run', id, dir], io), 0)
  assert.match(out, /ok/)
  out = ''
  assert.equal(await main(['cron', 'list', dir], io), 0)
  assert.match(out, /last .*ok/)
  assert.equal(await main(['cron', 'remove', id, dir], io), 0)
  out = ''
  assert.equal(await main(['cron', 'list', dir], io), 0)
  assert.match(out, /no cron tasks/)
})

test('cron add rejects invalid expressions', async () => {
  err = ''
  assert.equal(await main(['cron', 'add', 'bad', '99 99 * * *', 'scan', dir], io), 2)
  assert.match(err, /invalid cron/)
})

test('cron enable/disable toggles a task without removing it', async () => {
  out = ''
  assert.equal(await main(['cron', 'add', 'toggled', '@daily', 'scan', dir], io), 0)
  out = ''
  assert.equal(await main(['cron', 'list', dir], io), 0)
  const id = out.match(/task-[a-z0-9]+/)?.[0] ?? ''
  assert.ok(id.length > 0)
  assert.equal(await main(['cron', 'disable', id, dir], io), 0)
  out = ''
  assert.equal(await main(['cron', 'list', dir], io), 0)
  assert.match(out, /disabled/)
  assert.equal(await main(['cron', 'enable', id, dir], io), 0)
  out = ''
  assert.equal(await main(['cron', 'list', dir], io), 0)
  assert.match(out, /enabled/)
  assert.equal(await main(['cron', 'remove', id, dir], io), 0)
})

test('usage report groups recorded usage by agent', async () => {
  await main(['init', dir], io)
  const brain = new WolfBrain(dir, '.dshwolf')
  await brain.recordSessionUsage('usage-a', 'model-a', 120)
  await brain.recordSessionUsage('usage-b', 'model-b', 80)
  out = ''
  assert.equal(await main(['usage', 'report', `--dir=${dir}`], io), 0)
  assert.match(out, /usage report/)
  assert.match(out, /model-a/)
  assert.match(out, /model-b/)
  out = ''
  assert.equal(await main(['usage', 'report', '--json', `--dir=${dir}`], io), 0)
  assert.match(out, /measuredTokens/)
})

test('memory archive moves old rows and keeps a restore pointer', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-memory-archive-'))
  try {
    const brain = new WolfBrain(project, '.dshwolf')
    await brain.ensure()
    const rows = Array.from({ length: 25 }, (_, i) => `| 2020-01-01 00:${String(i).padStart(2, '0')} | edit | \`f${i}.ts\` | ok | 1 |`)
    await writeFile(
      join(project, '.dshwolf/memory.md'),
      `# Memory\n\n| Time | Action | File(s) | Outcome | ~Tokens |\n|------|--------|---------|---------|--------|\n${rows.join('\n')}\n`,
      'utf8',
    )
    out = ''
    assert.equal(await main(['memory', 'archive', '--days=1', project], io), 0)
    assert.match(out, /archived 5 memory row/)
    const live = await readFile(join(project, '.dshwolf/memory.md'), 'utf8')
    assert.equal(live.split('\n').filter((l) => l.startsWith('| 2020-01-01')).length, 20)
    assert.match(live, /archived 5 older memory row\(s\) to \.dshwolf\/archive\/memory-/)
    const archiveDir = join(project, '.dshwolf/archive')
    const { readdir } = await import('node:fs/promises')
    const files = await readdir(archiveDir)
    assert.equal(files.length, 1)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('find and map read the durable index', async () => {
  await main(['init', dir], io)
  assert.equal(await main(['scan', dir], io), 0)
  out = ''
  assert.equal(await main(['find', 'app', `--dir=${dir}`], io), 0)
  assert.match(out, /src\/app\.ts/)
  out = ''
  assert.equal(await main(['find', '--file', 'src/app.ts', `--dir=${dir}`], io), 0)
  assert.match(out, /src\/app\.ts \(ts\)/)
  assert.match(out, /app/)
  out = ''
  assert.equal(await main(['map', `--dir=${dir}`, '--budget=200'], io), 0)
  assert.match(out, /src\/app\.ts/)
})

test('bug search finds logged bugs', async () => {
  const brain = new WolfBrain(dir, '.dshwolf')
  await brain.ensure()
  await brain.logBug('TypeError: boom', 'added guard')
  out = ''
  assert.equal(await main(['bug', 'search', 'boom', `--dir=${dir}`], io), 0)
  assert.match(out, /boom/)
})

test('register/update/backups/restore round-trip with a test registry', async () => {
  const reg = join(dir, '..', `reg-${Date.now()}.json`)
  const oldEnv = process.env.DSH_WOLF_REGISTRY
  process.env.DSH_WOLF_REGISTRY = reg
  try {
    out = ''
    assert.equal(await main(['register', dir], io), 0)
    out = ''
    assert.equal(await main(['update'], io), 0)
    assert.match(out, /scan .*files/)
    out = ''
    assert.equal(await main(['backups', dir], io), 0)
    const tag = out.trim().split('\n')[0] ?? ''
    assert.ok(tag.length > 0, 'backup tag listed')
    out = ''
    assert.equal(await main(['restore', tag, dir], io), 0)
    assert.match(out, /restored from/)
    assert.equal(await main(['unregister', dir], io), 0)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_REGISTRY
    else process.env.DSH_WOLF_REGISTRY = oldEnv
    await rm(reg, { force: true })
  }
})

test('init creates OPENWOLF.md protocol', async () => {
  const protocol = await readFile(join(dir, '.dshwolf/OPENWOLF.md'), 'utf8')
  assert.match(protocol, /Operating Protocol/)
  assert.match(protocol, /wolf_bug/)
})

test('resolveToken: --token wins over a token file', async () => {
  const f = join(dir, 'token-win.txt')
  await writeFile(f, 'file-token', 'utf8')
  const r = await resolveToken(['--token=explicit', `--token-file=${f}`])
  assert.equal(r.token, 'explicit')
  assert.equal(r.tokenFile, undefined)
})

test('resolveToken: reads an existing token file', async () => {
  const f = join(dir, 'token-read.txt')
  await writeFile(f, 'persisted-token', 'utf8')
  const r = await resolveToken([`--token-file=${f}`])
  assert.equal(r.token, 'persisted-token')
  assert.equal(r.tokenFile, f)
})

test('resolveToken: creates a token file when missing and reuses it later', async () => {
  const f = join(dir, 'token-create.txt')
  const r1 = await resolveToken([`--token-file=${f}`])
  assert.ok(r1.token.length >= 20, 'generated a hex token')
  assert.equal(r1.tokenFile, f)
  const onDisk = (await readFile(f, 'utf8')).trim()
  assert.equal(onDisk, r1.token)
  const r2 = await resolveToken([`--token-file=${f}`])
  assert.equal(r2.token, r1.token, 'second call reuses the persisted token')
})

test('resolveToken: regenerates an empty token file', async () => {
  const f = join(dir, 'token-empty.txt')
  await writeFile(f, '   \n', 'utf8')
  const r = await resolveToken([`--token-file=${f}`])
  assert.ok(r.token.length >= 20)
  assert.equal((await readFile(f, 'utf8')).trim(), r.token)
  const st = await stat(f)
  assert.ok(st.size > 0)
})

test('resolveToken: ephemeral random token with no flags', async () => {
  const a = await resolveToken([])
  const b = await resolveToken([])
  assert.ok(a.token.length >= 20)
  assert.notEqual(a.token, b.token)
  assert.equal(a.tokenFile, undefined)
})

test('dshwolf harness status lists profiles and wiring', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-profiles-'))
  await mkdir(join(profiles, 'web'), { recursive: true })
  await mkdir(join(profiles, 'headless'), { recursive: true })
  await writeFile(join(profiles, 'web/package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@frankrwu/dsh-openwolf': '0.8.5' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@frankrwu/dsh-openwolf'] } },
  }))
  await writeFile(join(profiles, 'headless/package.json'), JSON.stringify({
    name: 'dsh-profile-headless', private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    out = ''
    assert.equal(await main(['harness', 'status'], io), 0)
    assert.match(out, /✔ web/)
    assert.match(out, /· headless.*not wired/)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf harness add wires the plugin into a profile', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-profiles-add-'))
  await mkdir(join(profiles, 'cli'), { recursive: true })
  await writeFile(join(profiles, 'cli/package.json'), JSON.stringify({
    name: 'dsh-profile-cli', private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    // --no-install keeps the test hermetic (no pnpm run, no network).
    out = ''
    assert.equal(await main(['harness', 'add', 'cli', '--no-install'], io), 0)
    assert.match(out, /✓ @frankrwu\/dsh-openwolf@/)
    assert.match(out, /run pnpm install/)
    const doc = JSON.parse(await readFile(join(profiles, 'cli/package.json'), 'utf8'))
    assert.ok(doc.dependencies['@frankrwu/dsh-openwolf'], 'dependency added')
    assert.ok(doc.dsh.profile.bundles.includes('@frankrwu/dsh-openwolf'), 'bundle registered')
    assert.ok(!doc.dsh.profile.bundles.includes('@frankrwu/dsh-openwolf') === false, 'no duplicate bundle')
    // Idempotent: a second add does not duplicate the bundle entry.
    out = ''
    assert.equal(await main(['harness', 'add', 'cli', '--no-install'], io), 0)
    const doc2 = JSON.parse(await readFile(join(profiles, 'cli/package.json'), 'utf8'))
    assert.equal(doc2.dsh.profile.bundles.filter((b) => b === '@frankrwu/dsh-openwolf').length, 1)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf harness add rejects an unknown profile', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-profiles-bad-'))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    err = ''
    assert.equal(await main(['harness', 'add', 'nope'], io), 1)
    assert.match(err, /no profile 'nope'/)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('resolveToken: reading an existing token file tightens its mode to 0600', { skip: process.platform === 'win32' }, async () => {
  const f = join(dir, 'token-tighten.txt')
  await writeFile(f, 'existing-token', 'utf8')
  await chmod(f, 0o644)
  const r = await resolveToken([`--token-file=${f}`])
  assert.equal(r.token, 'existing-token')
  assert.equal(r.tokenFile, f)
  assert.equal((await stat(f)).mode & 0o777, 0o600)
})

test('resolveToken: a newly written token file is private (0600)', { skip: process.platform === 'win32' }, async () => {
  const f = join(dir, 'token-private.txt')
  const r = await resolveToken([`--token-file=${f}`])
  assert.ok(r.token.length >= 20)
  assert.equal((await stat(f)).mode & 0o777, 0o600)
})

test('tightenTokenFileMode requests 0600 and never throws when chmod fails', async () => {
  const calls: Array<[string, number]> = []
  const ok = await tightenTokenFileMode('/tmp/token-file', async (file: string, mode: number) => {
    calls.push([file, mode])
  })
  assert.equal(ok, true)
  assert.deepEqual(calls, [['/tmp/token-file', 0o600]])
  const failed = await tightenTokenFileMode('/tmp/token-file', async () => {
    throw new Error('EPERM: chmod not supported')
  })
  assert.equal(failed, false, 'a failing chmod is reported but not thrown')
})

test('resolveToken: reading an existing token file requests a 0600 chmod and keeps the token', async () => {
  const f = join(dir, 'token-seam-read.txt')
  await writeFile(f, 'persisted-token', 'utf8')
  const calls: Array<[string, number]> = []
  const r = await resolveToken([`--token-file=${f}`], {
    chmodImpl: async (file: string, mode: number) => {
      calls.push([file, mode])
    },
  })
  assert.equal(r.token, 'persisted-token')
  assert.equal(r.tokenFile, f)
  assert.deepEqual(calls, [[f, 0o600]])
})

test('resolveToken: a newly generated token file also requests a 0600 chmod', async () => {
  const f = join(dir, 'token-seam-new.txt')
  const calls: Array<[string, number]> = []
  const r = await resolveToken([`--token-file=${f}`], {
    chmodImpl: async (file: string, mode: number) => {
      calls.push([file, mode])
    },
  })
  assert.ok(r.token.length >= 20)
  assert.equal((await readFile(f, 'utf8')).trim(), r.token)
  assert.deepEqual(calls, [[f, 0o600]])
})

test('daemon pid file parser accepts records and legacy PIDs, rejects malformed content', () => {
  const legacy = parseDaemonPidFile(' 4321 \n')
  assert.equal(legacy.kind, 'legacy')
  assert.equal(legacy.pid, 4321)

  const root = join(tmpdir(), 'openwolf-parse-root')
  const record = createDaemonRecord(9876, root, 'test-host')
  assert.equal(record.version, 1)
  assert.equal(record.pid, 9876)
  assert.equal(record.host, 'test-host')
  assert.equal(record.root, root)
  const parsed = parseDaemonPidFile(serializeDaemonRecord(record))
  assert.equal(parsed.kind, 'record')
  if (parsed.kind === 'record') {
    assert.equal(parsed.pid, 9876)
    assert.equal(parsed.record.host, 'test-host')
    assert.equal(parsed.record.root, root)
  }

  const malformed = [
    '',
    '   \n',
    'not-a-pid',
    '0',
    '-5',
    '1.5',
    '[]',
    '{}',
    '{"pid":1}',
    '{"pid":1,"host":"h"}',
    '{"pid":1,"host":"","root":"/x"}',
    '{"pid":1,"host":"h","root":""}',
    '{"pid":"1","host":"h","root":"/x"}',
  ]
  for (const content of malformed) {
    assert.equal(parseDaemonPidFile(content).kind, 'invalid', `rejects ${JSON.stringify(content)}`)
  }
})

test('daemon record identity requires the same host and the same resolved project root', () => {
  const root = join(tmpdir(), 'openwolf-record-root')
  const record = createDaemonRecord(123, root, 'test-host')
  assert.deepEqual(daemonRecordMatches(record, root, 'test-host'), { ok: true, sameHost: true, sameRoot: true })
  assert.equal(daemonRecordMatches(record, join(root, 'nested'), 'test-host').sameRoot, false)
  assert.equal(daemonRecordMatches(record, root, 'test-host').ok, true)
  assert.equal(daemonRecordMatches(record, root, 'other-host').sameHost, false)
  assert.equal(daemonRecordMatches(record, root, 'TEST-HOST').sameHost, true)
})

test('legacy daemon command lines must name wolf.mjs, a daemon subcommand, and this exact project root', () => {
  const root = join(tmpdir(), 'openwolf-legacy-match')
  assert.equal(commandLineMatchesDaemon(`node /pkg/bin/wolf.mjs serve ${root} --port=3310`, root), true)
  assert.equal(commandLineMatchesDaemon(`node /pkg/bin/wolf.mjs dashboard ${root} --port=3310`, root), true)
  assert.equal(commandLineMatchesDaemon(`node "C:\\pkg\\wolf.mjs" serve "${root}" --port=3310`, root), true)
  // Nested/prefix roots and unrelated command lines must not be mistaken for ours.
  assert.equal(commandLineMatchesDaemon(`node /pkg/bin/wolf.mjs serve ${root}2`, root), false)
  assert.equal(commandLineMatchesDaemon(`node /pkg/bin/wolf.mjs serve /elsewhere --token=${root}`, root), false)
  assert.equal(commandLineMatchesDaemon(`node -e "setInterval(()=>{},1000)" ${root}`, root), false)
  assert.equal(commandLineMatchesDaemon('', root), false)
})

test('daemon stop signals the PID when the record matches host and project root', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-ok-'))
  const { child, pid } = await spawnSleeper()
  const exited = once(child, 'exit')
  try {
    const record = createDaemonRecord(pid, project, hostname())
    assert.equal(record.root, project)
    const pidPath = await writeDaemonPid(project, serializeDaemonRecord(record))
    out = ''
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 0)
    assert.match(out, /daemon stopped/)
    assert.equal(await promiseWithTimeout(exited, 3000), true, 'the verified daemon child exited')
    await assert.rejects(() => stat(pidPath), 'daemon.pid is removed after a successful stop')
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon stop refuses a record for another project root and does not signal', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-root-'))
  const other = await mkdtemp(join(tmpdir(), 'openwolf-daemon-other-'))
  const { child, pid } = await spawnSleeper()
  try {
    const pidPath = await writeDaemonPid(project, serializeDaemonRecord(createDaemonRecord(pid, other, hostname())))
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 1)
    assert.match(err, /another project root/)
    await delay(150)
    assert.equal(hasExited(child), false, 'the live process was not signalled')
    assert.ok((await stat(pidPath)).isFile(), 'the mismatched record is left for its real owner')
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})

test('daemon stop refuses a record written on another host and does not signal', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-host-'))
  const { child, pid } = await spawnSleeper()
  try {
    const pidPath = await writeDaemonPid(project, serializeDaemonRecord(createDaemonRecord(pid, project, 'openwolf-test-other-host.invalid')))
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 1)
    assert.match(err, /written on host/)
    await delay(150)
    assert.equal(hasExited(child), false, 'the live process was not signalled')
    assert.ok((await stat(pidPath)).isFile())
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon stop refuses malformed pid files and leaves them in place', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-bad-'))
  try {
    for (const content of ['', 'garbage\n', '{"pid":1}\n', '{"pid":1,"host":"h"}\n', '{"pid":"1","host":"h","root":"/x"}\n']) {
      const pidPath = await writeDaemonPid(project, content)
      err = ''
      const code = await main(['daemon', 'stop', project], io)
      assert.equal(code, 1, `refuses ${JSON.stringify(content)}`)
      assert.match(err, /refusing to stop: unreadable daemon pid record/)
      assert.ok((await stat(pidPath)).isFile(), 'the unreadable record is not deleted')
    }
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon stop reports a dead matching PID and removes only its own stale record', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-dead-'))
  const { child, pid } = await spawnSleeper()
  const exited = once(child, 'exit')
  try {
    child.kill('SIGKILL')
    await promiseWithTimeout(exited, 3000)
    const pidPath = await writeDaemonPid(project, serializeDaemonRecord(createDaemonRecord(pid, project, hostname())))
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 1)
    assert.match(err, /no daemon running \(stale pid \d+; removed/)
    await assert.rejects(() => stat(pidPath), 'our own stale record is cleaned up')
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon stop refuses a legacy bare PID that cannot be verified and keeps the process alive', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-legacy-'))
  const { child, pid } = await spawnSleeper()
  try {
    const pidPath = await writeDaemonPid(project, `${pid}\n`)
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 1)
    assert.match(err, /legacy pid file/)
    await delay(150)
    assert.equal(hasExited(child), false, 'an unverifiable legacy PID is not signalled')
    assert.ok((await stat(pidPath)).isFile(), 'the legacy record is not deleted')
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon stop reports a dead legacy bare PID instead of killing anything', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-legacy-dead-'))
  const { child, pid } = await spawnSleeper()
  const exited = once(child, 'exit')
  try {
    child.kill('SIGKILL')
    await promiseWithTimeout(exited, 3000)
    const pidPath = await writeDaemonPid(project, `${pid}\n`)
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 1)
    assert.match(err, /no daemon running \(stale pid/)
    assert.ok((await stat(pidPath)).isFile(), 'an unverifiable legacy record is left alone')
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon stop accepts a legacy bare PID whose command line is this project daemon', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-legacy-ok-'))
  // The extra argv makes the child look like `node ... wolf.mjs serve <project>`
  // without starting a second dashboard server.
  const { child, pid } = await spawnSleeper(['wolf.mjs', 'serve', project])
  const exited = once(child, 'exit')
  try {
    await writeDaemonPid(project, `${pid}\n`)
    out = ''
    err = ''
    const code = await main(['daemon', 'stop', project], io)
    assert.equal(code, 0)
    assert.match(out, /daemon stopped/)
    assert.equal(await promiseWithTimeout(exited, 3000), true, 'the verified legacy daemon exited')
  } finally {
    await killChild(child)
    await rm(project, { recursive: true, force: true })
  }
})

test('daemon status reports a matching live record and rejects another project root', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-daemon-status-'))
  try {
    const pidPath = await writeDaemonPid(project, serializeDaemonRecord(createDaemonRecord(process.pid, project, hostname())))
    out = ''
    assert.equal(await main(['daemon', 'status', project], io), 0)
    assert.match(out, /daemon running/)
    await writeDaemonPid(project, serializeDaemonRecord(createDaemonRecord(process.pid, `${project}-other`, hostname())))
    err = ''
    assert.equal(await main(['daemon', 'status', project], io), 1)
    assert.match(err, /another project root|belongs to/)
    await rm(pidPath, { force: true })
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})
