import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeMemoryWrite, memoryWriteGate } from '../src/memory-policy.ts'

test('auto mode allows every memory write', () => {
  assert.deepEqual(memoryWriteGate('auto', 'wolf_learn', { section: 'Preferences', entry: 'use tabs' }), { kind: 'allow' })
  assert.deepEqual(memoryWriteGate('auto', 'wolf_bug', { error: 'boom', fix: 'fixed' }), { kind: 'allow' })
})

test('manual mode denies model writes but allows searches and unrelated tools', () => {
  const learn = memoryWriteGate('manual', 'wolf_learn', { section: 'Preferences', entry: 'use tabs' })
  assert.equal(learn.kind, 'deny')
  assert.match(learn.kind === 'deny' ? learn.reason : '', /memoryWriteMode=manual/)
  assert.match(learn.kind === 'deny' ? learn.reason : '', /wolf-cli memory add/)

  const bug = memoryWriteGate('manual', 'wolf_bug', { error: 'boom', fix: 'fixed' })
  assert.equal(bug.kind, 'deny')

  // A wolf_bug call without `error` is a search, not a write.
  assert.deepEqual(memoryWriteGate('manual', 'wolf_bug', { search: 'boom' }), { kind: 'allow' })
  assert.deepEqual(memoryWriteGate('manual', 'wolf_learn', { entry: '' }), { kind: 'allow' })
  assert.deepEqual(memoryWriteGate('manual', 'read', { file_path: 'a.ts' }), { kind: 'allow' })
})

test('approve mode asks with a localized display reason', () => {
  const gate = memoryWriteGate('approve', 'wolf_learn', { section: 'Conventions', entry: 'use tabs' })
  assert.equal(gate.kind, 'ask')
  if (gate.kind !== 'ask') return
  assert.match(gate.reason, /current scope: cerebrum\.md §Conventions: use tabs/)
  assert.match(gate.displayReason.en, /Record in project memory\?/)
  assert.match(gate.displayReason.zh, /写入项目记忆？/)
  assert.match(gate.displayReason.en, /use tabs/)

  const bug = memoryWriteGate('approve', 'wolf_bug', { error: 'boom', fix: 'fixed' })
  assert.equal(bug.kind, 'ask')
  assert.match(bug.kind === 'ask' ? bug.reason : '', /current scope: buglog\.json: boom → fixed/)

  const workspaceBug = memoryWriteGate('approve', 'wolf_bug', { error: 'boom', fix: 'fixed', target: 'workspace' })
  assert.equal(workspaceBug.kind, 'ask')
  assert.match(
    workspaceBug.kind === 'ask' ? workspaceBug.reason : '',
    /workspace total memory: buglog\.json: boom → fixed/,
  )
})

test('describeMemoryWrite clips long details and ignores non-writes', () => {
  const detail = describeMemoryWrite('wolf_learn', { section: 'Preferences', entry: 'x'.repeat(400) })
  assert.ok(detail !== null)
  assert.ok(detail.length < 300)
  assert.equal(describeMemoryWrite('wolf_learn', { entry: '' }), null)
  assert.equal(describeMemoryWrite('wolf_bug', { search: 'x' }), null)
  assert.equal(describeMemoryWrite('wolf_status', { body: 'x' }), null)
  assert.match(
    describeMemoryWrite('wolf_learn', { entry: 'x', target: 'workspace' }) ?? '',
    /^workspace total memory: cerebrum\.md/,
  )
})
