import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertHarmonyReleaseAbi, assertHarmonyHapAbi } from './harmony-abi.mjs'

test('release ABI check accepts only the arm64 source library', async () => {
  await assertHarmonyReleaseAbi(new URL('../', import.meta.url))
})

test('release ABI check fails when an x86_64 library is added', async t => {
  const root = await mkdtemp(join(tmpdir(), 'zviewer-abi-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'ZV-HarmonyOS/entry/libs/arm64-v8a'), { recursive: true })
  await mkdir(join(root, 'ZV-HarmonyOS/entry/libs/x86_64'), { recursive: true })
  await writeFile(join(root, 'ZV-HarmonyOS/entry/libs/arm64-v8a/libzvmesh.so'), 'arm64')
  await writeFile(join(root, 'ZV-HarmonyOS/entry/libs/x86_64/libzvmesh.so'), 'x86_64')
  await assert.rejects(assertHarmonyReleaseAbi(new URL('./', `file://${root.replaceAll('\\', '/')}/`)), /x86_64/)
})

test('HAP ABI check rejects x86_64 and requires arm64', async () => {
  const fake = { entries: [{ filename: 'libs/arm64-v8a/libzvmesh.so' }] }
  await assert.doesNotReject(assertHarmonyHapAbi(fake))
  await assert.rejects(assertHarmonyHapAbi({ entries: [{ filename: 'libs/x86_64/libzvmesh.so' }] }), /arm64/)
})
