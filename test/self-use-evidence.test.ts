import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectEvidence,
  renderSnapshot,
  renderSummaryRow,
  upsertSnapshot,
  upsertSummaryRow,
} from '../scripts/self-use-evidence.mjs'

test('self-use evidence snapshot reports ledger, index and read stats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-openwolf-evidence-'))
  try {
    await mkdir(join(root, '.dshwolf', 'hooks', 'sessions'), { recursive: true })
    await writeFile(join(root, '.dshwolf', 'token-ledger.json'), JSON.stringify({
      version: 1,
      lifetime: {
        total_sessions: 2,
        injected_tokens: 300,
        injected_by_source: { session_digest: 200, anatomy_hint: 100 },
      },
      sessions: [
        { session_id: 'a', measured_tokens: 10_000, injected_tokens: 250 },
        { session_id: 'b', measured_tokens: 5_000, injected_tokens: 50 },
      ],
    }))
    await writeFile(join(root, '.dshwolf', 'anatomy-index.json'), JSON.stringify({
      version: 1,
      totalFiles: 2,
      totalLines: 30,
      files: [
        { path: 'a.ts', lines: 10, tokens: 1_000 },
        { path: 'b.ts', lines: 20, tokens: 500 },
      ],
    }))
    await writeFile(join(root, '.dshwolf', 'hooks', 'sessions', 's1.json'), JSON.stringify({
      session_id: 'a',
      files_read: {
        'a.ts': { count: 2, ranged: 1, tokens: 1_000, full: true },
        'b.ts': { count: 1, ranged: 1, tokens: 500, full: false },
      },
    }))
    await writeFile(join(root, '.dshwolf', 'hooks', 'sessions', 's2.json'), JSON.stringify({
      session_id: 'b',
      files_read: {
        'a.ts': { count: 1, ranged: 0, tokens: 1_000, full: true },
      },
    }))

    const data = collectEvidence(root)
    assert.equal(data.sessionCount, 2)
    assert.equal(data.measured, 15_000)
    assert.equal(data.injected, 300)
    assert.equal(data.hookedSessions, 2)
    assert.equal(data.totalReads, 4)
    assert.equal(data.rangedReads, 2)
    assert.equal(data.fullReads, 2)
    assert.equal(data.touchedFiles, 2)
    assert.equal(data.touchedTokens, 1_500)
    assert.equal(data.indexFileCount, 2)
    assert.equal(data.indexLineCount, 30)
    assert.equal(data.indexTokens, 1_500)
    assert.equal(data.upperBound, 2_700)
    assert.deepEqual(data.warnings, [])

    const now = new Date('2026-12-27T12:00:00Z')
    const block = renderSnapshot(data, { version: 'v0.15.0', now })
    assert.match(block, /## v0\.15\.0 — /)
    assert.match(block, /\| 会话数（lifetime\.total_sessions） \| 2 \|/)
    assert.match(block, /\| 实测 token（harness token meter） \| 15,000 \|/)
    assert.match(block, /\| dsh-openwolf 注入 token \| 300（占实测 2\.00%） \|/)
    assert.match(block, /\| 每会话平均 \| 实测约 7\.5k；注入约 150 \|/)
    assert.match(block, /\| 索引覆盖 \| 2 个文件 \/ 30 行 \/ 全文约 1,500 token \|/)
    assert.match(block, /\| 注入构成 \| 会话摘要 200（66\.7%）、anatomy 提示 100（33\.3%） \|/)
    assert.match(block, /\*\*2 次切片读（ranged），2 次全文读\*\*/)
    assert.match(block, /触及 2 个不同文件；若全部按整文件读取，成本为 \*\*1,500 token\*\*/)
    assert.match(block, /理论整仓上限（仅量级参考）：2 × \(1,500 − 150\) ≈ 2\.7k token/)
    assert.match(block, /无数据检查警告/)
    assert.match(block, /<!-- self-use-evidence:end v0\.15\.0 -->/)

    const summaryRow = renderSummaryRow(data, { version: 'v0.15.0', now })
    assert.match(summaryRow, /^\| \d{4}-\d{2}-\d{2} \| v0\.15\.0 \| 2 \| 15,000 \| 300 \| 1,500 \| 1,500 \/ 300 \|$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('snapshot upsert replaces the same version and prepends a new one', () => {
  const block = (label: string, text: string) =>
    `<!-- self-use-evidence:begin ${label} -->\n## ${label}\n${text}\n<!-- self-use-evidence:end ${label} -->`
  const base = '# 自用效果参考\n\n## 快照历史\n\n'

  const withV1 = upsertSnapshot(base, block('v1', 'old'), 'v1')
  assert.match(withV1, /## 快照历史\n\n<!-- self-use-evidence:begin v1 -->/)

  const withV2 = upsertSnapshot(withV1, block('v2', 'new'), 'v2')
  assert.ok(withV2.indexOf('begin v2') < withV2.indexOf('begin v1'))

  const replaced = upsertSnapshot(withV2, block('v1', 'updated'), 'v1')
  assert.equal(replaced.match(/begin v1/g)?.length, 1)
  assert.match(replaced, /updated/)
  assert.doesNotMatch(replaced, /old/)
})

test('summary upsert prepends a new version and replaces the same one', () => {
  const doc = [
    '# 自用效果参考',
    '',
    '<!-- self-use-evidence:summary:begin -->',
    '| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 覆盖 token | 节省/注入 token |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    '| 2026-12-25 | v0.12.2 | 23 | 3,928,417 | 19,069 | 206,649 | 84,507 / 19,069 |',
    '<!-- self-use-evidence:summary:end -->',
    '',
    '## 快照历史',
    '',
  ].join('\n')
  const newRow = '| 2026-12-27 | v0.15.0 | 2 | 15,000 | 300 | 1,500 | 1,500 / 300 |'

  const withNew = upsertSummaryRow(doc, newRow, 'v0.15.0')
  assert.ok(withNew.indexOf('v0.15.0') < withNew.indexOf('v0.12.2'))

  const replaced = upsertSummaryRow(
    withNew,
    '| 2026-12-27 | v0.12.2 | 24 | 1 | 2 | 3 | 4 / 2 |',
    'v0.12.2',
  )
  assert.equal(replaced.match(/v0\.12\.2/g)?.length, 1)
  assert.match(replaced, /\| 24 \| 1 \| 2 \| 3 \| 4 \/ 2 \|/)
  assert.match(replaced, /v0\.15\.0/)
})

test('missing ledger fails with a useful error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-openwolf-evidence-missing-'))
  try {
    assert.throws(() => collectEvidence(root), /token ledger not found/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
