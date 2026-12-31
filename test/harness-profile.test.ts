import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  analyzePatch,
  cleanProfile,
  diagnoseProfile,
  repairProfileDir,
  removeRanges,
} from '../src/harness-profile.ts'

const OWN = '@frankrwu/dsh-openwolf'

const DUPLICATE_INSERT = [
  "# header",
  "- insert:",
  "    - id: openwolf",
  "      name: '@frankrwu/dsh-openwolf'",
  "- id: openwolf",
  "  config:",
  "    interceptReads: false",
  "- id: other",
  "  config:",
  "    tag: !!js \"(() => 1)()\"",
  "",
].join('\n')

test('analyzePatch finds a stale insert row and removeRanges deletes only that block', () => {
  const analysis = analyzePatch(DUPLICATE_INSERT, { ownPackage: OWN, bundleInsertsRow: true })
  assert.equal(analysis.problem, undefined)
  assert.equal(analysis.staleInserts.length, 1)
  assert.deepEqual(
    { line: analysis.staleInserts[0]!.line, endLine: analysis.staleInserts[0]!.endLine, wholeItem: analysis.staleInserts[0]!.wholeItem },
    { line: 2, endLine: 4, wholeItem: true },
  )
  const cleaned = removeRanges(DUPLICATE_INSERT, analysis.removals)
  assert.ok(cleaned.includes('# header'), 'comment preserved')
  assert.ok(cleaned.includes('- id: openwolf'), 'config override preserved')
  assert.ok(cleaned.includes('interceptReads: false'), 'config value preserved')
  assert.ok(cleaned.includes('!!js "(() => 1)()"'), 'expression preserved')
  assert.equal(cleaned.includes('    - id: openwolf'), false, 'insert row removed')
  assert.equal(analyzePatch(cleaned, { ownPackage: OWN, bundleInsertsRow: true }).staleInserts.length, 0)
})

test('analyzePatch removes only the stale row from a shared insert list', () => {
  const text = [
    '- insert:',
    "    - id: openwolf",
    "      name: '@frankrwu/dsh-openwolf'",
    '    - id: other',
    '      name: other',
    '',
  ].join('\n')
  const analysis = analyzePatch(text, { ownPackage: OWN, bundleInsertsRow: true })
  assert.equal(analysis.staleInserts.length, 1)
  assert.equal(analysis.staleInserts[0]!.wholeItem, false)
  const cleaned = removeRanges(text, analysis.removals)
  assert.equal(cleaned, '- insert:\n    - id: other\n      name: other\n')
})

test('analyzePatch leaves profile inserts alone until the bundle layer is confirmed', () => {
  const analysis = analyzePatch(DUPLICATE_INSERT, { ownPackage: OWN, bundleInsertsRow: false })
  assert.equal(analysis.staleInserts.length, 0)
  assert.equal(analysis.removals.length, 0)
})

test('analyzePatch reports upstream rows without scheduling their removal', () => {
  const text = '- insert:\n    - id: openwolf\n      name: dsh-openwolf\n'
  const analysis = analyzePatch(text, { ownPackage: OWN, bundleInsertsRow: true })
  assert.equal(analysis.staleInserts.length, 0)
  assert.deepEqual(analysis.upstreamRows, [2])
})

test('analyzePatch refuses flow-style rows instead of corrupting them', () => {
  const text = `- insert: [{ id: openwolf, name: '${OWN}' }, { id: other, name: other }]\n`
  const analysis = analyzePatch(text, { ownPackage: OWN, bundleInsertsRow: true })
  assert.match(analysis.problem ?? '', /manual removal/)
  assert.equal(analysis.staleInserts.length, 0)
})

async function makeProfile(profilesDir: string, name: string, options: { upstream?: boolean } = {}) {
  const dir = join(profilesDir, name)
  await mkdir(join(dir, 'node_modules', '@frankrwu', 'dsh-openwolf'), { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: `dsh-profile-${name}`,
    private: true,
    dependencies: {
      '@frankrwu/dsh-openwolf': '0.11.1',
      ...(options.upstream === true ? { 'dsh-openwolf': '0.10.2' } : {}),
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@frankrwu/dsh-openwolf',
          ...(options.upstream === true ? ['dsh-openwolf'] : []),
        ],
      },
    },
  }))
  await writeFile(join(dir, 'node_modules', '@frankrwu', 'dsh-openwolf', 'package.json'), JSON.stringify({
    name: '@frankrwu/dsh-openwolf',
    version: '0.11.1',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  await writeFile(
    join(dir, 'node_modules', '@frankrwu', 'dsh-openwolf', 'cordis.patch.yml'),
    '- insert:\n    - id: openwolf\n      name: "@frankrwu/dsh-openwolf"\n',
  )
  await writeFile(join(dir, 'cordis.patch.yml'), DUPLICATE_INSERT)
  return dir
}

test('diagnoseProfile flags the duplicate insert only when the bundle actually inserts the row', async () => {
  const profilesDir = await mkdtemp(join(tmpdir(), 'openwolf-diagnose-'))
  try {
    const dir = await makeProfile(profilesDir, 'web')
    const diagnosis = await diagnoseProfile(profilesDir, 'web', OWN)
    assert.ok(diagnosis)
    assert.equal(diagnosis.wired, true)
    assert.equal(diagnosis.staleInserts.length, 1)
    assert.equal(diagnosis.mutualExclusion, false)

    // A package declaration without a bundle patch row cannot make the
    // profile insert stale; keep it.
    await writeFile(join(dir, 'node_modules', '@frankrwu', 'dsh-openwolf', 'cordis.patch.yml'), '[]\n')
    const notConfirmed = await diagnoseProfile(profilesDir, 'web', OWN)
    assert.equal(notConfirmed?.staleInserts.length, 0)
  } finally {
    await rm(profilesDir, { recursive: true, force: true })
  }
})

test('cleanProfile previews without touching the file and --write backs up then removes', async () => {
  const profilesDir = await mkdtemp(join(tmpdir(), 'openwolf-clean-'))
  try {
    const dir = await makeProfile(profilesDir, 'web')
    const patchPath = join(dir, 'cordis.patch.yml')
    const preview = await cleanProfile(profilesDir, 'web', { ownPackage: OWN })
    assert.equal(preview?.removed, 1)
    assert.equal(preview?.written, false)
    assert.equal(await readFile(patchPath, 'utf8'), DUPLICATE_INSERT)

    const cleaned = await cleanProfile(profilesDir, 'web', { ownPackage: OWN, write: true })
    assert.equal(cleaned?.written, true)
    assert.ok(cleaned?.backupPath !== undefined)
    assert.equal(await readFile(cleaned.backupPath, 'utf8'), DUPLICATE_INSERT)
    const text = await readFile(patchPath, 'utf8')
    assert.equal(text.includes('    - id: openwolf'), false)
    assert.ok(text.includes('- id: openwolf'))
    const files = await readdir(dir)
    assert.ok(files.some((file) => file.startsWith('cordis.patch.yml.bak-')))
    assert.equal((await diagnoseProfile(profilesDir, 'web', OWN))?.staleInserts.length, 0)
  } finally {
    await rm(profilesDir, { recursive: true, force: true })
  }
})

test('diagnoseProfile flags the upstream dsh-openwolf conflict', async () => {
  const profilesDir = await mkdtemp(join(tmpdir(), 'openwolf-conflict-'))
  try {
    await makeProfile(profilesDir, 'both', { upstream: true })
    const diagnosis = await diagnoseProfile(profilesDir, 'both', OWN)
    assert.equal(diagnosis?.mutualExclusion, true)
    assert.equal(diagnosis?.upstreamWired, true)
  } finally {
    await rm(profilesDir, { recursive: true, force: true })
  }
})

test('repairProfileDir removes only the stale own insert and backs up the patch', async () => {
  const profilesDir = await mkdtemp(join(tmpdir(), 'openwolf-repair-'))
  try {
    const dir = await makeProfile(profilesDir, 'web')
    const patchPath = join(dir, 'cordis.patch.yml')
    const result = await repairProfileDir(dir, OWN)
    assert.equal(result.repaired, true)
    assert.equal(result.removed, 1)
    assert.ok(result.backupPath !== undefined)
    assert.equal(await readFile(result.backupPath, 'utf8'), DUPLICATE_INSERT)
    const text = await readFile(patchPath, 'utf8')
    assert.equal(text.includes('    - id: openwolf'), false)
    assert.ok(text.includes('- id: openwolf'), 'config override survives')
    assert.equal((await diagnoseProfile(profilesDir, 'web', OWN))?.staleInserts.length, 0)

    const again = await repairProfileDir(dir, OWN)
    assert.equal(again.repaired, false)
    assert.equal(again.removed, 0)
  } finally {
    await rm(profilesDir, { recursive: true, force: true })
  }
})
