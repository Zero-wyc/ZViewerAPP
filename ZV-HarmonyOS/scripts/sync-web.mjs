import { chmod, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packWeb } from './pack-web.mjs'
import { copyWebAssets } from './web-assets.mjs'

const hostRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const clientRoot = resolve(hostRoot, '..')
const distRoot = join(clientRoot, 'dist')
const webRoot = join(hostRoot, 'entry', 'src', 'main', 'resources', 'rawfile', 'web')
if (!webRoot.startsWith(hostRoot + sep)) throw new Error('Invalid web output path')

const bootstrap = await readFile(join(hostRoot, 'scripts', 'bridge-bootstrap.js'), 'utf8')

await rm(webRoot, { recursive: true, force: true })
await mkdir(webRoot, { recursive: true })
await copyWebAssets(distRoot, webRoot, bootstrap)
// Some checked-in license files are read-only. Restool re-creates its copy of
// rawfile resources on each build and cannot remove a read-only previous copy.
async function makeWritable(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name)
    if (item.isDirectory()) await makeWritable(path)
    else if (item.isFile()) await chmod(path, 0o666)
  }
}
await makeWritable(webRoot)
const entries = await packWeb(webRoot)
console.log(`Packed ${entries.filter(entry => entry.compressed).length}/${entries.length} web resources`)
console.log(`Synced ${distRoot} to ${webRoot}`)
