// Copy the hand-written browser half into lib/.
//
// It is plain classic-script JavaScript (the DSH client module loader appends
// it with <script>), so tsc must not compile or add the `export {}` module
// marker to it. Keeping it as a .js source makes the build a plain copy.
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = resolve(root, 'lib/client.js')
await mkdir(dirname(target), { recursive: true })
await copyFile(resolve(root, 'src/client.js'), target)
// Log to stderr so `npm pack --json` stdout stays parseable JSON (prepare runs this script).
console.error('copied src/client.js -> lib/client.js')
