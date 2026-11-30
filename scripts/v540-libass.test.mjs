import assert from 'node:assert/strict'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { resolveSubtitleRenderer } from '../src/upstream/lib/subtitle-renderer-support.ts'

const root = new URL('../', import.meta.url)
const text = path => readFile(new URL(path, root), 'utf8')
const FONT = 'public/fonts/NotoSansSC-Regular.subset.woff2'
/** 与上游 check-subtitle-assets.mjs 相同的体积预算。 */
const FONT_BUDGET = 2.6 * 1024 * 1024

async function renderMode(storage) {
  const context = createContext({ window: { localStorage: storage }, WebAssembly, Worker: function Worker() {}, OffscreenCanvas: function OffscreenCanvas() {} })
  const support = new SourceTextModule(stripTypeScriptTypes(await text('src/upstream/lib/subtitle-renderer-support.ts')), { context })
  const hook = new SourceTextModule(stripTypeScriptTypes(await text('src/upstream/hooks/useSubtitleRenderMode.ts')), { context })
  const react = new SyntheticModule(['useCallback', 'useState'], function () {
    this.setExport('useCallback', fn => fn)
    this.setExport('useState', initial => [typeof initial === 'function' ? initial() : initial, () => {}])
  }, { context })
  await hook.link(specifier => specifier === 'react' ? react : support)
  await hook.evaluate()
  return hook.namespace
}

test('ASS/SSA 定型脚本默认走 libass，其余情况回退兼容层', () => {
  const base = { preference: 'libass', supported: true, bitmap: false, hasSource: true, sourceComplete: true }
  assert.equal(resolveSubtitleRenderer(base), 'libass')
  assert.equal(resolveSubtitleRenderer({ ...base, preference: 'compat' }), 'compat')
  assert.equal(resolveSubtitleRenderer({ ...base, supported: false }), 'compat')
  assert.equal(resolveSubtitleRenderer({ ...base, bitmap: true }), 'compat')
  assert.equal(resolveSubtitleRenderer({ ...base, hasSource: false }), 'compat')
  assert.equal(resolveSubtitleRenderer({ ...base, sourceComplete: false }), 'compat')
})

test('渲染器偏好只存本机：默认 libass，兼容模式可记忆，存储异常时回退默认', async () => {
  const store = new Map()
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
  const mode = await renderMode(storage)
  assert.equal(mode.readSubtitleRendererPreference(), 'libass')
  const hook = mode.useSubtitleRenderMode()
  assert.equal(hook.supported, true)
  assert.equal(hook.libassActive, true)
  hook.setPreference('compat')
  assert.equal(store.get(mode.SUBTITLE_RENDERER_STORAGE_KEY), 'compat')
  assert.equal(mode.readSubtitleRendererPreference(), 'compat')
  store.set(mode.SUBTITLE_RENDERER_STORAGE_KEY, 'unknown')
  assert.equal(mode.readSubtitleRendererPreference(), 'libass')
  const broken = await renderMode({ getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } })
  assert.equal(broken.readSubtitleRendererPreference(), 'libass')
  assert.doesNotThrow(() => broken.useSubtitleRenderMode().setPreference('compat'))
})

test('观看页经 SubtitleLayer 分派字幕，设置面板提供兼容模式开关', async () => {
  const core = await text('src/upstream/modules/room/watch-together/WatchTogetherCore.tsx')
  assert.match(core, /import \{ SubtitleLayer \} from '@\/components\/VideoPlayer\/SubtitleLayer'/)
  assert.doesNotMatch(core, /<SubtitleOverlay\b/)
  for (const prop of ['track={activeSubtitleTrack}', 'trackKey={subtitleTrackKey}', 'rendererPreference={subtitleRenderMode.preference}',
    'subtitleRendererPreference={subtitleRenderMode.preference}', 'subtitleLibassSupported={subtitleRenderMode.supported}']) {
    assert.ok(core.includes(prop), prop)
  }
  const layer = await text('src/upstream/components/VideoPlayer/SubtitleLayer.tsx')
  assert.match(layer, /\{!libassReady \? \(\s*<SubtitleOverlay/)
  const panel = await text('src/upstream/components/VideoPlayer/SettingsPanel.tsx')
  assert.ok(panel.includes('兼容模式（HTML 渲染）'))
  assert.ok(panel.includes("e.target.checked ? 'compat' : 'libass'"))
  assert.ok(panel.includes('当前环境不支持 libass，已回退到兼容模式'))
  // 客户端兼容层保留 cue HTML 白名单净化。
  assert.match(await text('src/upstream/components/VideoPlayer/SubtitleOverlay.tsx'), /sanitizeCueHtml\(cue\.text\)/)
})

test('libass 层保留上游的字体、降级与重绘约束', async () => {
  const source = await text('src/upstream/components/VideoPlayer/LibassSubtitleLayer.tsx')
  for (const needle of ["'/fonts/NotoSansSC-Regular.subset.woff2'", "'/fonts/SourceHanSansCN-Bold.woff2'", 'queryFonts: false',
    'INIT_TIMEOUT_MS = 15000', 'maxRenderHeight: 1080', 'manualRender', 'raiseCanvasUnderLayers', "fail('font')"]) {
    assert.ok(source.includes(needle), needle)
  }
  assert.ok(existsSync(new URL('public/fonts/SourceHanSansCN-Bold.woff2', root)))
})

test('字幕字体、许可与 jassub 版本随包齐全', async () => {
  const font = new URL(FONT, root)
  assert.ok(existsSync(font), FONT)
  assert.ok(statSync(font).size <= FONT_BUDGET)
  assert.match(await text('public/fonts/OFL-NotoSansSC.txt'), /SIL OPEN FONT LICENSE/i)
  assert.match(await text('public/licenses/JASSUB-MIT.txt'), /JASSUB contributors/)
  const notices = await text('THIRD-PARTY-NOTICES.md')
  assert.ok(notices.includes('LGPL-2.1-or-later') && notices.includes('OFL'))
  const lock = JSON.parse(await text('package-lock.json'))
  assert.equal(lock.packages['node_modules/jassub'].version, '2.5.38')
})

test('构建产物包含两份 jassub wasm 与字幕字体', { skip: !existsSync(new URL('dist/assets', root)) && 'dist 不存在' }, () => {
  const assets = readdirSync(new URL('dist/assets', root))
  const wasm = assets.filter(name => /^jassub-worker.*\.wasm$/.test(name))
  assert.ok(wasm.some(name => name.includes('modern')), 'modern wasm')
  assert.ok(wasm.some(name => !name.includes('modern')), 'legacy wasm')
  assert.ok(existsSync(new URL('dist/fonts/NotoSansSC-Regular.subset.woff2', root)))
})

test('移动端 jassub worker 只放行 Canvas2D 渲染器（WebGL 在旧 WebView 上输出空白）', async () => {
  const { forceCanvas2dRenderer } = await import('../src/upstream/components/VideoPlayer/jassub-renderer-policy.ts')
  const calls = []
  const proto = { getContext(type, options) { calls.push([type, options]); return { type } } }
  forceCanvas2dRenderer(proto)
  forceCanvas2dRenderer(proto) // 重复调用不叠加包装
  for (const type of ['webgl2', 'webgl', 'experimental-webgl']) assert.equal(proto.getContext(type, {}), null)
  assert.deepEqual(proto.getContext('2d', { alpha: true }), { type: '2d' })
  assert.deepEqual(calls, [['2d', { alpha: true }]])
  const entry = await text('src/upstream/components/VideoPlayer/jassub-canvas2d-worker.ts')
  assert.match(entry, /^import 'jassub\/dist\/worker\/worker\.js'$/m)
  assert.match(entry, /forceCanvas2dRenderer\(OffscreenCanvas\.prototype\)/)
  const layer = await text('src/upstream/components/VideoPlayer/LibassSubtitleLayer.tsx')
  assert.match(layer, /import workerUrl from '\.\/jassub-canvas2d-worker\.ts\?worker&url'/)
  assert.doesNotMatch(layer, /jassub\/dist\/worker\/worker\.js\?worker/)
})

test('鸿蒙本地资源只给文本类型声明字符集，wasm 保持纯 application/wasm', async () => {
  const host = await text('ZV-HarmonyOS/entry/src/main/ets/pages/Index.ets')
  assert.match(host, /if \(path\.endsWith\('\.wasm'\)\) return 'application\/wasm';/)
  assert.match(host, /if \(isTextResource\(rawPath\)\) response\.setResponseEncoding\('utf-8'\);/)
  assert.doesNotMatch(host, /^\s*response\.setResponseEncoding\('utf-8'\);/m)
  const fn = host.match(/function isTextResource\(path: string\): boolean \{([\s\S]*?)\n\}/)[1]
  for (const ext of ['.html', '.js', '.css', '.json', '.svg']) assert.ok(fn.includes(`'${ext}'`), ext)
  for (const ext of ['.wasm', '.woff2', '.png']) assert.ok(!fn.includes(`'${ext}'`), ext)
})
