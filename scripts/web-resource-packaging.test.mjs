import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'
import { packWeb } from '../ZV-HarmonyOS/scripts/pack-web.mjs'
import { copyWebAssets } from '../ZV-HarmonyOS/scripts/web-assets.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'zviewer-web-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'assets'))
  const originals = { 'index.html': Buffer.from('<html>offline</html>'), 'assets/player.js': Buffer.from('const player = 1;\n'.repeat(2000)), 'assets/font.woff2': Buffer.from([0, 255, 1, 4]) }
  for (const [name, data] of Object.entries(originals)) await writeFile(join(root, name), data)
  const entries = await packWeb(root)
  const reads = new Map()
  const manifest = await readFile(join(root, 'resources.json'))
  const context = createContext({ Map, ArrayBuffer, Uint8Array, Number, JSON, Error, Promise })
  const module = new SourceTextModule(stripTypeScriptTypes(await readFile(new URL('../ZV-HarmonyOS/entry/src/main/ets/services/LocalWebResources.ets', import.meta.url), 'utf8')), { context })
  const imports = {
    '@ohos.resourceManager': {},
    '@ohos.util': { TextDecoder: class { decodeToString(data) { return new TextDecoder().decode(data) } } },
    '@ohos.zlib': { ReturnStatus: { OK: 0 }, async createZip() { return { async uncompress(dest, source) { const data = inflateSync(new Uint8Array(source)); new Uint8Array(dest).set(data); return { status: 0, destLen: data.length } } } } },
  }
  await module.link(name => new SyntheticModule(['default'], function () { this.setExport('default', imports[name]) }, { context }))
  await module.evaluate()
  let intercept = async () => {}
  const reader = new module.namespace.LocalWebResources({ getRawFileContentSync() { return manifest }, async getRawFileContent(path) { reads.set(path, (reads.get(path) ?? 0) + 1); await intercept(); return readFile(join(root, path.slice(4))) } })
  return { root, originals, entries, reader, reads, setIntercept(fn) { intercept = fn } }
}

test('packaging preserves every byte and original URL for compressed and plain resources', async t => {
  const f = await fixture(t)
  assert(f.entries.some(e => e.compressed))
  assert(f.entries.some(e => !e.compressed))
  for (const [path, data] of Object.entries(f.originals)) assert.deepEqual(Buffer.from(await f.reader.read(path)), data)
})

test('concurrent requests share decompression and cache; clearing reloads packaged data', async t => {
  const f = await fixture(t)
  await Promise.all(Array.from({ length: 12 }, () => f.reader.read('assets/player.js')))
  assert.equal(f.reads.get('web/assets/player.js.zlib'), 1)
  f.reader.clear()
  assert.deepEqual(Buffer.from(await f.reader.read('assets/player.js')), f.originals['assets/player.js'])
  assert.equal(f.reads.get('web/assets/player.js.zlib'), 2)
})

test('invalid URLs never escape the package manifest', async t => {
  const f = await fixture(t)
  for (const path of ['../private', '/index.html', 'assets/player.js.zlib', 'unknown.js']) await assert.rejects(f.reader.read(path))
  assert.equal(f.reads.size, 0)
})

test('damaged data fails closed and does not poison retries or unrelated resources', async t => {
  const f = await fixture(t)
  const path = join(f.root, 'assets/player.js.zlib'), original = await readFile(path)
  await writeFile(path, 'corrupt')
  await assert.rejects(f.reader.read('assets/player.js'))
  await writeFile(path, original)
  assert.deepEqual(Buffer.from(await f.reader.read('assets/player.js')), f.originals['assets/player.js'])
  assert.deepEqual(Buffer.from(await f.reader.read('index.html')), f.originals['index.html'])
})

test('disposing during a read rejects stale completion and allows a fresh load', async t => {
  const f = await fixture(t)
  let release, started
  const entered = new Promise(resolve => { started = resolve })
  f.setIntercept(() => { started(); return new Promise(resolve => { release = resolve }) })
  const pending = f.reader.read('assets/player.js')
  await entered
  f.reader.clear()
  release()
  await assert.rejects(pending, /disposed/)
  f.setIntercept(async () => {})
  assert.deepEqual(Buffer.from(await f.reader.read('assets/player.js')), f.originals['assets/player.js'])
})

test('bounded cache evicts old data and reads it again when needed', async t => {
  const f = await fixture(t)
  f.reader.limit = 40000
  await f.reader.read('assets/player.js')
  f.reader.limit = 100
  await f.reader.read('index.html')
  await f.reader.read('assets/player.js')
  assert.equal(f.reads.get('web/assets/player.js.zlib'), 2)
})

// 华为协议只允许分发未修改的字体：哈希与官方文件一致，不裁剪、不转格式。
const HARMONYOS_SANS_SHA256 = '8978e05044e7089ad6a9de38c505c8148305607983487435a916d2610700a7ca'
const fontUrl = name => new URL(`../public/fonts/${name}`, import.meta.url)

test('the bundled HarmonyOS Sans file is unmodified, licensed and declared for both clients', async () => {
  const font = await readFile(fontUrl('HarmonyOS_Sans_SC.ttf'))
  assert.equal(createHash('sha256').update(font).digest('hex'), HARMONYOS_SANS_SHA256)
  assert.match(await readFile(fontUrl('LICENSE-HarmonyOS-Sans.txt'), 'utf8'), /HarmonyOS Sans Fonts License Agreement/)
  const css = await readFile(fontUrl('harmonyos-sans.css'), 'utf8')
  assert.match(css, /url\("\.\/HarmonyOS_Sans_SC\.ttf"\)/)
  assert.match(css, /unicode-range: U\+0-2021, U\+2023-10FFFF/, 'password bullets use the system font')
  assert.match(await readFile(new URL('../index.html', import.meta.url), 'utf8'), /<link rel="stylesheet" href="\/fonts\/harmonyos-sans\.css" \/>/)
})

async function distFixture(t, html) {
  const root = await mkdtemp(join(tmpdir(), 'zviewer-dist-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'dist', 'fonts'), { recursive: true })
  await writeFile(join(root, 'dist', 'index.html'), html)
  for (const name of ['HarmonyOS_Sans_SC.ttf', 'harmonyos-sans.css', 'NotoSansSC-Regular.woff2', 'LICENSE-HarmonyOS-Sans.txt']) await writeFile(join(root, 'dist', 'fonts', name), name)
  return { dist: join(root, 'dist'), web: join(root, 'web') }
}

test('HarmonyOS resources ship the interface font uncompressed and keep its stylesheet link', async t => {
  const f = await distFixture(t, '<html><head>\n    <link rel="preload" href="./fonts/HarmonyOS_Sans_SC.ttf" as="font" type="font/ttf" crossorigin />\n    <link rel="stylesheet" href="./fonts/harmonyos-sans.css" />\n    <link rel="icon" href="/favicon.jpg" /></head></html>')
  const font = Buffer.from('compressible '.repeat(400))
  await writeFile(join(f.dist, 'fonts', 'HarmonyOS_Sans_SC.ttf'), font)
  await copyWebAssets(f.dist, f.web, 'window.$& = 1')
  const html = await readFile(join(f.web, 'index.html'), 'utf8')
  assert.match(html, /href="\.\/fonts\/harmonyos-sans\.css"/)
  assert.match(html, /href="\.\/favicon\.jpg"/)
  assert.ok(html.includes('<script>window.$& = 1</script></head>'), 'the bridge is injected verbatim')
  const entries = await packWeb(f.web)
  assert.equal(entries.find(entry => entry.path === 'fonts/HarmonyOS_Sans_SC.ttf').compressed, false)
  assert.deepEqual(await readFile(join(f.web, 'fonts', 'HarmonyOS_Sans_SC.ttf')), font)
  const page = await readFile(new URL('../ZV-HarmonyOS/entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8')
  assert.match(page, /\$rawfile\('web\/fonts\/HarmonyOS_Sans_SC\.ttf'\)/)
  assert.match(page, /endsWith\('\.ttf'\)\) return 'font\/ttf'/)
})

test('renaming the font link fails the HarmonyOS sync instead of falling back to the device font', async t => {
  const f = await distFixture(t, '<html><head><link rel="stylesheet" href="./fonts/renamed.css" /></head></html>')
  await assert.rejects(copyWebAssets(f.dist, f.web, ''), /must link fonts\/HarmonyOS_Sans_SC\.ttf/)
})

test('Android, HarmonyOS and iOS versions and build numbers stay aligned with package.json', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const version = pkg.version
  const [major, minor, patch] = version.split('.').map(Number)
  const expectedBuild = major * 100 + minor * 10 + patch

  const gradle = await readFile(new URL('../ZV-Android/app/build.gradle', import.meta.url), 'utf8')
  assert.match(gradle, new RegExp(`versionName\\s+"${version.replaceAll('.', '\\.')}"`))
  assert.match(gradle, new RegExp(`versionCode\\s+${expectedBuild}\\b`))

  const harmony = JSON.parse(await readFile(new URL('../ZV-HarmonyOS/AppScope/app.json5', import.meta.url), 'utf8'))
  assert.equal(harmony.app.versionName, version)
  assert.equal(harmony.app.versionCode, expectedBuild)

  const pbx = await readFile(new URL('../ZV-iOS/App/App.xcodeproj/project.pbxproj', import.meta.url), 'utf8')
  const marketingVersions = [...pbx.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(m => m[1])
  const buildNumbers = [...pbx.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)].map(m => Number(m[1]))
  assert.ok(marketingVersions.length >= 2)
  assert.ok(buildNumbers.length >= 2)
  assert.ok(marketingVersions.every(v => v === version), `iOS MARKETING_VERSION mismatch: ${marketingVersions}`)
  assert.ok(buildNumbers.every(v => v === expectedBuild), `iOS CURRENT_PROJECT_VERSION mismatch: ${buildNumbers}`)

  const spm = await readFile(new URL('../ZV-iOS/App/CapApp-SPM/Package.swift', import.meta.url), 'utf8')
  assert.doesNotMatch(spm, /\.iOS\(\.v26\)/, 'CapApp-SPM uses swift-tools-version 5.9 and must declare .iOS("26.0")')
})

test('iOS start page routing does not depend on the working directory changed by Go on arm64', async () => {
  const bridgeVc = await readFile(new URL('../ZV-iOS/App/App/ZViewerBridgeViewController.swift', import.meta.url), 'utf8')
  assert.match(bridgeVc, /override func router\(\) -> Router \{\s*ZViewerRouter\(\)\s*\}/)
  const router = bridgeVc.match(/struct ZViewerRouter: Router \{[\s\S]*?\n\}/)?.[0]
  assert.ok(router, 'ZViewerRouter is missing')
  assert.doesNotMatch(router, /fileURLWithPath/, 'an empty path would resolve against the working directory')
})
