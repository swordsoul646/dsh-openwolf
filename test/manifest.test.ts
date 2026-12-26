import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('bundle locale metadata provides a display title and ships in the package', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('locale'), 'locale files are published')
  assert.equal(pkg.exports?.['./locale/*.json'], './locale/*.json')
  for (const lang of ['zh', 'en']) {
    const meta = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))
    assert.equal(typeof meta.meta?.title, 'string')
    assert.ok(meta.meta.title.trim() !== '' && meta.meta.title !== pkg.name, 'a display title replaces the package name')
    assert.equal(typeof meta.meta?.description, 'string')
  }
})
