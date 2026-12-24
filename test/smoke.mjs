import { readFileSync } from 'node:fs'

const pkg = await import('../lib/index.js')
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
console.log('name:', pkg.name)
console.log('inject:', JSON.stringify(pkg.inject))
console.log('apply:', typeof pkg.apply)
console.log('Config:', typeof pkg.Config)

const c = pkg.Config({ maxFiles: 99 })
console.log('validated maxFiles:', c.maxFiles)
console.log('defaults:', c.maxMapBytes, c.watch, c.sortBy, JSON.stringify(c.ignore))

// Keep the smoke test dependency-free: inspect the bundle patch row directly
// instead of loading a YAML parser from a machine-specific path.
const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const row = patch.match(/- id:\s*openwolf\s*\n\s*name:\s*['"]?([^'"\s]+)['"]?/)
console.log('patch row name:', row?.[1] ?? '(not found)')
if (row?.[1] !== packageJson.name) {
  console.error(`FAILED: cordis.patch.yml row name ${row?.[1] ?? '(missing)'} does not match ${packageJson.name}`)
  process.exit(1)
}
