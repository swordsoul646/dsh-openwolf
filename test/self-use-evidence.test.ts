import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectEvidence,
  renderSummaryRow,
  upsertSummaryRow,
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
    const row = renderSummaryRow(data, { version: 'v0.15.0', now })
    assert.match(row, /^\| 2026-12-27 \| v0\.15\.0 \| 2 \| 15,000 \| 300 \| 900 \| 900 \/ 300 \|$/)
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

test('summary upsert prepends a new version, replaces the same one, and keeps archived history', () => {
  const doc = [
    '# 自用效果参考（Self-use evidence）',
    '',
    '## 节省表',
    '',
    '<!-- self-use-evidence:summary:begin -->',
    '| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 节省 token | 节省/注入 token |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    '| 2026-12-25 | v0.12.2 | 23 | 3,928,417 | 19,069 | — | — |',
    '<!-- self-use-evidence:summary:end -->',
    '',
    '## 历史快照（旧代理口径，已归档）',
    '',
    '旧内容保留在底部。',
    '',
  ].join('\n')
  const newRow = '| 2026-12-29 | v0.15.0 | 1 | 264,203 | 0 | 0 | — |'

  const withNew = upsertSummaryRow(doc, newRow, 'v0.15.0')
  assert.ok(withNew.indexOf('v0.15.0') < withNew.indexOf('v0.12.2'))
  assert.match(withNew, /旧内容保留在底部/)

  const replaced = upsertSummaryRow(
    withNew,
    '| 2026-12-30 | v0.15.0 | 2 | 300,000 | 100 | 900 | 900 / 100 |',
    'v0.15.0',
  )
  assert.equal(replaced.match(/v0\.15\.0/g)?.length, 1)
  assert.match(replaced, /\| 2 \| 300,000 \| 100 \| 900 \| 900 \/ 100 \|/)
  assert.match(replaced, /旧内容保留在底部/)
})

test('summary upsert fills an empty header-only table', () => {
  const doc = [
    '# 自用效果参考（Self-use evidence）',
    '',
    '## 节省表',
    '',
    '<!-- self-use-evidence:summary:begin -->',
    '| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 节省 token | 节省/注入 token |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    '<!-- self-use-evidence:summary:end -->',
    '',
  ].join('\n')
  const out = upsertSummaryRow(doc, '| 2026-12-29 | v0.15.0 | 1 | 10 | 2 | 3 | 3 / 2 |', 'v0.15.0')
  assert.equal(out.match(/检查日期/g)?.length, 1)
  assert.match(out, /\| 2026-12-29 \| v0\.15\.0 \| 1 \| 10 \| 2 \| 3 \| 3 \/ 2 \|/)
})

test('missing ledger fails with a useful error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-openwolf-evidence-missing-'))
  try {
    assert.throws(() => collectEvidence(root), /token ledger not found/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
