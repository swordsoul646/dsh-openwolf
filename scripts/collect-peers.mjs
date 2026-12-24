import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const nodeModules = join(root, 'node_modules')
const pkgPath = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))

function readPackage(name) {
  const path = join(nodeModules, name, 'package.json')
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8'))
}

const needed = new Set(['@deepseek-ai/cordis'])
for (const name of Object.keys(pkg.devDependencies)) {
  if (name.startsWith('@deepseek-ai/')) needed.add(name)
}

const queue = [...needed]
while (queue.length > 0) {
  const name = queue.shift()
  const peers = readPackage(name)?.peerDependencies ?? {}
  for (const peer of Object.keys(peers)) {
    if (peer.startsWith('@deepseek-ai/') && !needed.has(peer)) {
      needed.add(peer)
      queue.push(peer)
    }
  }
}

for (const name of [...needed]) {
  if (!(name in pkg.devDependencies)) {
    const version = readPackage(name)?.version
    if (version !== undefined) pkg.devDependencies[name] = '^' + version
    else console.log('missing from node_modules:', name)
  }
}

// Keep devDeps sorted for tidiness.
pkg.devDependencies = Object.fromEntries(Object.entries(pkg.devDependencies).sort((a, b) => a[0].localeCompare(b[0])))
writeFileSync(pkgPath, JSON.stringify(pkg, null, 4) + '\n', 'utf8')
console.log('total @deepseek-ai devDeps:', Object.keys(pkg.devDependencies).filter((n) => n.startsWith('@deepseek-ai/')).length)
