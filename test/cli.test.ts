import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { main } from '../bin/wolf.mjs'
import { WolfBrain } from '../src/brain.ts'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let dir = ''
let out = ''
let err = ''
const io = {
  out: (s) => { out += `${s}\n` },
  err: (s) => { err += `${s}\n` },
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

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

test('dshwolf init --agent no longer edits DSH profiles; it points at the DSH command', async () => {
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
    err = ''
    assert.equal(await main(['init', dir, '--agent', 'deepseek-harness', '--no-install'], io), 0)
    assert.match(out, /brain initialized/)
    assert.match(err, /dsh plugin --profile web add @frankrwu\/dsh-openwolf/)
    const doc = JSON.parse(await readFile(join(profiles, 'web/package.json'), 'utf8'))
    assert.equal(doc.dependencies['@frankrwu/dsh-openwolf'], undefined, 'profile is not modified')

    err = ''
    assert.equal(await main(['init', dir, '--agent', 'all', '--no-install'], io), 0)
    assert.match(err, /dsh plugin --profile <name> add @frankrwu\/dsh-openwolf/)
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
  assert.match(out, /cerebrum: ~\d+ tokens \(budget 2000\)/)
  out = ''
  assert.equal(await main(['report', dir], io), 0)
  assert.match(out, /token ledger: 0 sessions/)
})

test('dshwolf status warns when cerebrum exceeds its state budget', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-status-cerebrum-'))
  try {
    const brain = new WolfBrain(project, '.dshwolf')
    await brain.ensure()
    const cfg = await brain.readConfig()
    cfg.openwolf.context.state_budgets = { ...(cfg.openwolf.context.state_budgets ?? {}), 'cerebrum.md': 5 }
    await brain.writeConfig(cfg)
    out = ''
    assert.equal(await main(['status', project], io), 0)
    assert.match(out, /cerebrum: .*budget 5\) — over budget/)
    out = ''
    assert.equal(await main(['status', '--json', project], io), 0)
    assert.match(out, /"cerebrumOverBudget":true/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('workspace commands refuse a missing target directory instead of creating it', async () => {
  const missing = join(dir, 'no-such-project')
  for (const args of [
    ['status', missing],
    ['report', missing],
    ['scan', missing],
    ['memory', 'add', 'Conventions', 'use tabs', missing],
    ['find', 'app', `--dir=${missing}`],
    ['map', `--dir=${missing}`],
  ]) {
    out = ''
    err = ''
    const code = await main(args, io)
    assert.equal(code, 1, `${args[0]} should exit 1`)
    assert.match(err, /directory not found/)
    await assert.rejects(access(missing), `${args[0]} must not create the directory`)
  }
})

test('only init creates a missing workspace directory', async () => {
  const fresh = join(dir, 'fresh-project')
  out = ''
  err = ''
  assert.equal(await main(['init', fresh], io), 0)
  assert.match(out, /brain initialized/)
  assert.match(await readFile(join(fresh, '.dshwolf/STATUS.md'), 'utf8'), /# STATUS/)
  await rm(fresh, { recursive: true, force: true })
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
    assert.match(out, /Registry & backups/)
    assert.match(out, /Harness status/)
    assert.match(out, /--version/)
  }
})

test('--version prints the package version and exits 0', async () => {
  out = ''
  assert.equal(await main(['--version'], io), 0)
  assert.match(out, /dshwolf \d+\.\d+\.\d+ \(@frankrwu\/dsh-openwolf\)/)
})

test('subcommand help: bug/harness --help and bare invocation', async () => {
  const cases: Array<[string[], RegExp]> = [
    [['bug', '--help'], /usage: dshwolf bug search/],
    [['bug'], /usage: dshwolf bug search/],
    [['harness', '--help'], /usage: dshwolf harness status/],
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

test('memory archive --keep controls how many rows stay live', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-memory-keep-'))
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
    assert.equal(await main(['memory', 'archive', '--days=1', '--keep=5', project], io), 0)
    assert.match(out, /archived 20 memory row/)
    const live = await readFile(join(project, '.dshwolf/memory.md'), 'utf8')
    assert.equal(live.split('\n').filter((l) => l.startsWith('| 2020-01-01')).length, 5)

    err = ''
    assert.equal(await main(['memory', 'archive', '--keep=nope', project], io), 2)
    assert.match(err, /invalid --keep/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('memory add and memory bug record manually', async () => {
  const project = await mkdtemp(join(tmpdir(), 'openwolf-memory-write-'))
  try {
    out = ''
    assert.equal(await main(['memory', 'add', 'Conventions', 'use tabs', project], io), 0)
    assert.match(out, /learned → Conventions: use tabs/)
    const cerebrum = await readFile(join(project, '.dshwolf/cerebrum.md'), 'utf8')
    assert.match(cerebrum, /## Conventions/)
    assert.match(cerebrum, /- use tabs/)

    out = ''
    assert.equal(await main(['memory', 'bug', 'boom', 'fixed it', '--file=src/a.ts', project], io), 0)
    assert.match(out, /bug logged: boom → fixed it/)
    const log = JSON.parse(await readFile(join(project, '.dshwolf/buglog.json'), 'utf8'))
    assert.equal(log.bugs.length, 1)
    assert.equal(log.bugs[0].file, 'src/a.ts')

    err = ''
    assert.equal(await main(['memory', 'add', 'OnlySection'], io), 2)
    assert.match(err, /usage: dshwolf memory add/)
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

test('dshwolf harness add was removed and does not touch profiles', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-profiles-bad-'))
  await mkdir(join(profiles, 'cli'), { recursive: true })
  await writeFile(join(profiles, 'cli/package.json'), JSON.stringify({
    name: 'dsh-profile-cli', private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    err = ''
    assert.equal(await main(['harness', 'add', 'cli'], io), 2)
    assert.match(err, /removed/)
    assert.match(err, /dsh plugin --profile <name> add @frankrwu\/dsh-openwolf/)
    const doc = JSON.parse(await readFile(join(profiles, 'cli/package.json'), 'utf8'))
    assert.equal(doc.dependencies['@frankrwu/dsh-openwolf'], undefined, 'profile is not modified')
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf harness status flags stale openwolf insert and clean --write removes it', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-profiles-stale-'))
  const web = join(profiles, 'web')
  await mkdir(join(web, 'node_modules', '@frankrwu', 'dsh-openwolf'), { recursive: true })
  await writeFile(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@frankrwu/dsh-openwolf': '0.11.1' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@frankrwu/dsh-openwolf'] } },
  }))
  await writeFile(join(web, 'node_modules', '@frankrwu', 'dsh-openwolf', 'package.json'), JSON.stringify({
    name: '@frankrwu/dsh-openwolf', version: '0.11.1',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  await writeFile(
    join(web, 'node_modules', '@frankrwu', 'dsh-openwolf', 'cordis.patch.yml'),
    '- insert:\n    - id: openwolf\n      name: "@frankrwu/dsh-openwolf"\n',
  )
  const patch = [
    '# profile patch',
    '- insert:',
    '    - id: openwolf',
    "      name: '@frankrwu/dsh-openwolf'",
    '- id: openwolf',
    '  config:',
    '    interceptReads: false',
    '',
  ].join('\n')
  await writeFile(join(web, 'cordis.patch.yml'), patch)
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    out = ''
    assert.equal(await main(['harness', 'status'], io), 0)
    assert.match(out, /stale duplicate @frankrwu\/dsh-openwolf insert at cordis\.patch\.yml:2-4/)
    assert.match(out, /harness clean --write/)

    out = ''
    assert.equal(await main(['harness', 'clean'], io), 0)
    assert.match(out, /run `dshwolf harness clean web --write`/)
    assert.equal(await readFile(join(web, 'cordis.patch.yml'), 'utf8'), patch, 'preview leaves the patch untouched')

    out = ''
    assert.equal(await main(['harness', 'clean', 'web', '--write'], io), 0)
    assert.match(out, /removed 1 stale insert row/)
    const after = await readFile(join(web, 'cordis.patch.yml'), 'utf8')
    assert.equal(after.includes('    - id: openwolf'), false)
    assert.ok(after.includes('interceptReads: false'), 'config override survives')
    assert.ok((await readdir(web)).some((file) => file.startsWith('cordis.patch.yml.bak-')), 'backup exists')

    out = ''
    assert.equal(await main(['harness', 'status'], io), 0)
    assert.equal(/stale duplicate/.test(out), false)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

test('dshwolf harness status flags the upstream dsh-openwolf conflict', async () => {
  const profiles = await mkdtemp(join(tmpdir(), 'openwolf-profiles-conflict-'))
  await mkdir(join(profiles, 'both'), { recursive: true })
  await writeFile(join(profiles, 'both', 'package.json'), JSON.stringify({
    name: 'dsh-profile-both', private: true,
    dependencies: { '@frankrwu/dsh-openwolf': '0.11.1', 'dsh-openwolf': '0.10.2' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@frankrwu/dsh-openwolf', 'dsh-openwolf'] } },
  }))
  const oldEnv = process.env.DSH_WOLF_PROFILES_DIR
  process.env.DSH_WOLF_PROFILES_DIR = profiles
  try {
    out = ''
    assert.equal(await main(['harness', 'status'], io), 0)
    assert.match(out, /mutual exclusion: upstream dsh-openwolf is also present/)
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_WOLF_PROFILES_DIR
    else process.env.DSH_WOLF_PROFILES_DIR = oldEnv
    await rm(profiles, { recursive: true, force: true })
  }
})

