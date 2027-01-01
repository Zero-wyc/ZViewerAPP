import { access, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

function rootPath(root) {
  return fileURLToPath(root)
}

export async function assertHarmonyReleaseAbi(root) {
  const base = rootPath(root)
  const libs = join(base, 'ZV-HarmonyOS', 'entry', 'libs')
  const arm = join(libs, 'arm64-v8a', 'libzvmesh.so')
  await access(arm)
  const entries = await readdir(libs, { withFileTypes: true }).catch(() => [])
  if (entries.some(entry => entry.isDirectory() && entry.name === 'x86_64')) {
    throw new Error('Harmony release source contains forbidden x86_64 native libraries')
  }
  return arm
}

export async function assertHarmonyHapAbi(zipLike) {
  const names = (zipLike.entries || []).map(entry => entry.filename || entry.name || '')
  if (!names.some(name => name === 'libs/arm64-v8a/libzvmesh.so')) {
    throw new Error('Harmony HAP is missing libs/arm64-v8a/libzvmesh.so')
  }
  if (names.some(name => name.includes('libs/x86_64/'))) {
    throw new Error('Harmony HAP contains forbidden x86_64 native libraries')
  }
}
