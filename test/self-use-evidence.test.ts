import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectEvidence,
  renderEvidenceBlock,
  upsertEvidenceBlock,
} from '../scripts/self-use-evidence.mjs'

test('self-use evidence reads injected and saved tokens from the token ledger', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-openwolf-evidence-'))
  try {
    await mkdir(join(root, '.dshwolf'), { recursive: true })
    await writeFile(join(root, '.dshwolf', 'token-ledger.json'), JSON.stringify({
      version: 1,
      lifetime: {
        total_sessions: 2,
        injected_tokens: 300,
        injected_by_source: { session_digest: 200, anatomy_hint: 100 },
        saved_tokens: 900,
        saved_by_source: { duplicate_read_denied: 800, bash_output_governor: 100 },
      },
      sessions: [
        { session_id: 'a', measured_tokens: 10_000, injected_tokens: 250, saved_tokens: 700 },
        { session_id: 'b', measured_tokens: 5_000, injected_tokens: 50, saved_tokens: 200 },
      ],
    }))

    const data = collectEvidence(root)
    assert.equal(data.sessionCount, 2)
    assert.equal(data.measured, 15_000)
    assert.equal(data.injected, 300)
    assert.equal(data.saved, 900)
    assert.equal(data.net, 600)
    assert.deepEqual(data.warnings, [])

    const now = new Date('2026-12-27T12:00:00Z')
    const block = renderEvidenceBlock(data, { version: 'v0.15.0', now })
    assert.match(block, /^<!-- self-use-evidence:ledger:begin -->/)
    assert.match(block, /## 当前账本快照/)
    assert.match(block, /数据源：`\.dshwolf\/token-ledger\.json`/)
    assert.match(block, /\| 会话数（lifetime\.total_sessions） \| 2 \|/)
    assert.match(block, /\| 实测 token（sessions\[\]\.measured_tokens 合计） \| 15,000 \|/)
    assert.match(block, /\| 注入 token（lifetime\.injected_tokens） \| 300（占实测 2\.00%） \|/)
    assert.match(block, /\| 节省 token（lifetime\.saved_tokens，估算净值） \| 900 \|/)
    assert.match(block, /\| 净节省（节省 − 注入） \| 600 \|/)
    assert.match(block, /\| 注入构成 \| 会话摘要 200（66\.7%）、anatomy 提示 100（33\.3%） \|/)
    assert.match(block, /\| 节省构成 \| 拒绝重复读 800（88\.9%）、bash 输出压缩 100（11\.1%） \|/)
    assert.match(block, /无数据检查警告/)
    assert.match(block, /<!-- self-use-evidence:ledger:end -->$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('collectEvidence falls back to session sums when lifetime totals are absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-openwolf-evidence-fallback-'))
  try {
    await mkdir(join(root, '.dshwolf'), { recursive: true })
    await writeFile(join(root, '.dshwolf', 'token-ledger.json'), JSON.stringify({
      version: 1,
      lifetime: { total_sessions: 1 },
      sessions: [
        {
          session_id: 'a',
          measured_tokens: 1_000,
          injected_tokens: 40,
          injected_by_source: { anatomy_hint: 40 },
          saved_tokens: 60,
          saved_by_source: { duplicate_read_denied: 60 },
        },
      ],
    }))
    const data = collectEvidence(root)
    assert.equal(data.injected, 40)
    assert.equal(data.saved, 60)
    assert.equal(data.net, 20)
    assert.equal(data.injectedSources[0]?.key, 'anatomy_hint')
    assert.equal(data.savedSources[0]?.key, 'duplicate_read_denied')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('upsertEvidenceBlock replaces the top block and preserves archived history', () => {
  const block = (label: string) =>
    `<!-- self-use-evidence:ledger:begin -->\n## ${label}\n<!-- self-use-evidence:ledger:end -->`
  const base = [
    '# 自用效果参考（Self-use evidence）',
    '',
    '## 历史快照（旧代理口径，已归档）',
    '',
    '旧内容保留在底部。',
    '',
  ].join('\n')

  const withBlock = upsertEvidenceBlock(base, block('first'))
  assert.match(withBlock, /^# 自用效果参考（Self-use evidence）\n\n<!-- self-use-evidence:ledger:begin -->/)
  assert.ok(withBlock.indexOf('first') < withBlock.indexOf('历史快照（旧代理口径'))
  assert.match(withBlock, /旧内容保留在底部/)

  const replaced = upsertEvidenceBlock(withBlock, block('updated'))
  assert.equal(replaced.match(/self-use-evidence:ledger:begin/g)?.length, 1)
  assert.match(replaced, /updated/)
  assert.doesNotMatch(replaced, /first/)
  assert.match(replaced, /旧内容保留在底部/)
})

test('missing ledger fails with a useful error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-openwolf-evidence-missing-'))
  try {
    assert.throws(() => collectEvidence(root), /token ledger not found/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
