import assert from 'node:assert/strict'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { resolveSubtitleRenderer } from '../src/upstream/lib/subtitle-renderer-support.ts'

const root = new URL('../', import.meta.url)
const text = path => readFile(new URL(path, root), 'utf8')
const FONT = 'public/fonts/NotoSansSC-Regular.woff2'
const FONT_BUDGET = 7 * 1024 * 1024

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
  assert.match(layer, /onLibassFontChange\?\.\(libassReady \? family : undefined\)/)
  assert.match(core, /onLibassFontChange=\{setSubtitleLibassFont\}/)
  assert.match(core, /subtitleLibassFont=\{subtitleLibassFont\}/)
  const panel = await text('src/upstream/components/VideoPlayer/SettingsPanel.tsx')
  assert.ok(panel.includes('兼容模式（HTML 渲染）'))
  assert.ok(panel.includes("e.target.checked ? 'compat' : 'libass'"))
  assert.ok(panel.includes('当前环境不支持 libass，已回退到兼容模式'))
  // libass 生效时只锁字号/描边/阴影，字体可选（与服务端 v5.4.1 一致）
  assert.equal(panel.match(/disabled=\{subtitleLibassActive\}/g)?.length, 3)
  assert.match(panel, /const showFontPanel = fontPanelOpen\n/)
  assert.match(panel, /所选字体不可用，当前使用/)
  assert.match(panel, /所选字体不可用，已恢复轨道字体设置/)
  // 客户端兼容层保留 cue HTML 白名单净化。
  assert.match(await text('src/upstream/components/VideoPlayer/SubtitleOverlay.tsx'), /sanitizeCueHtml\(cue\.text\)/)
})

test('libass 初始化时注册已校验的字体，失败时回退', async () => {
  const source = await text('src/upstream/components/VideoPlayer/LibassSubtitleLayer.tsx')
  for (const needle of ['loadLibassFonts(baseUrl, fontFamily, controller.signal)', '...fontOptions', 'queryFonts: false',
    'overrideAssFont(source, selectedFamily)', 'subContent: script', '}, [video, source, fontFamily])',
    'INIT_TIMEOUT_MS = 15000', 'maxRenderHeight: 1080', 'manualRender', 'raiseCanvasUnderLayers', "fail('font')"]) {
    assert.ok(source.includes(needle), needle)
  }
  assert.doesNotMatch(source, /\.addFonts\(/)
  assert.ok(existsSync(new URL('public/fonts/SourceHanSansCN-Bold.woff2', root)))
})

async function fontLoader(baseUrl, statuses, requested) {
  const context = createContext({
    URL,
    Uint8Array,
    window: {},
    fetch: async (url, options) => {
      assert.ok(options.signal)
      requested.push(url.href)
      assert.ok(url.href.startsWith(`${baseUrl}fonts/`))
      const index = ['NotoSansSC', 'SourceHanSansCN', 'MaokenZhuyuanTi']
        .findIndex(name => url.pathname.includes(name))
      assert.notEqual(index, -1)
      const marker = statuses[index] ?? 0
      return { ok: marker !== 0, status: 404, arrayBuffer: async () => Uint8Array.of(marker).buffer }
    },
    FontFace: class {
      constructor(family, data) { this.valid = new Uint8Array(data)[0] !== 3 }
      async load() { if (!this.valid) throw new Error('bad font') }
    },
  })
  const load = async path => new SourceTextModule(stripTypeScriptTypes(await text(path)), { context })
  const deps = {
    '@/lib/local-fonts': await load('src/upstream/lib/local-fonts.ts'),
    '@/modules/subtitles/ass-font-override': await load('src/upstream/modules/subtitles/ass-font-override.ts'),
    '@/modules/subtitles/bundled-subtitle-fonts': await load('src/upstream/modules/subtitles/bundled-subtitle-fonts.ts'),
  }
  const module = await load('src/upstream/components/VideoPlayer/libass-fonts.ts')
  await module.link(specifier => deps[specifier] ?? assert.fail(`Unexpected import ${specifier}`))
  await module.evaluate()
  return module.namespace.loadLibassFonts
}

test('字体 HTTP 和解码失败不会报告成功，保留可用字体及实际默认字体名', async () => {
  const baseUrl = 'https://local.test/client/'
  const requested = []
  const signal = new AbortController().signal
  const statuses = [1, 2]
  const loadLibassFonts = await fontLoader(baseUrl, statuses, requested)
  const primary = await loadLibassFonts(baseUrl, '', signal)
  assert.equal(requested.length, 1)
  assert.equal(primary.defaultFont, 'Noto Sans SC')
  assert.equal(primary.selectedFamily, null)
  assert.deepEqual(Array.from(primary.fonts, font => font[0]), [1])
  statuses[0] = 3
  statuses[1] = 2
  const fallback = await loadLibassFonts(baseUrl, '', signal)
  assert.equal(fallback.defaultFont, 'Source Han Sans CN')
  assert.deepEqual(Array.from(fallback.fonts, font => font[0]), [2])
  statuses[1] = 0
  assert.equal(await loadLibassFonts(baseUrl, '', signal), null)
})

test('播放器字体选择映射到 libass 可用的内置字体', async () => {
  const baseUrl = 'https://local.test/client/'
  const signal = new AbortController().signal
  const statuses = [1, 2]
  const requested = []
  const load = await fontLoader(baseUrl, statuses, requested)
  const pick = async family => {
    requested.length = 0
    const result = await load(baseUrl, family, signal)
    return { selected: result.selectedFamily, fonts: Array.from(result.fonts, font => font[0]), requested: requested.length }
  }
  // 思源黑体：额外加载随包的思源黑体，默认字体仍为 Noto
  assert.deepEqual(await pick("'Source Han Sans SC', 'Noto Sans SC', sans-serif"), { selected: 'Source Han Sans CN', fonts: [1, 2], requested: 2 })
  assert.deepEqual(await pick("'Noto Sans SC', sans-serif"), { selected: 'Noto Sans SC', fonts: [1], requested: 1 })
  // 系统字体在 WebView 里枚举不到：无衬线类回落到 Noto，衬线/等宽保持轨道字体
  assert.deepEqual(await pick("'Microsoft YaHei', sans-serif"), { selected: 'Noto Sans SC', fonts: [1], requested: 1 })
  assert.deepEqual(await pick("'SimSun', 'Songti SC', serif"), { selected: null, fonts: [1], requested: 1 })
  // 思源黑体坏了：沿着 CSS 字体栈继续回落到 Noto
  statuses[1] = 3
  assert.deepEqual(await pick("'Source Han Sans SC', 'Noto Sans SC', sans-serif"), { selected: 'Noto Sans SC', fonts: [1], requested: 2 })
  // Noto 坏了、默认字体已是思源黑体：不重复加载
  statuses[0] = 0
  statuses[1] = 2
  assert.deepEqual(await pick("'Source Han Sans SC', sans-serif"), { selected: 'Source Han Sans CN', fonts: [2], requested: 2 })
})

test('移动端可直接解析房间同步的猫啃珠圆体，字体失效时安全回退', async () => {
  const baseUrl = 'https://local.test/client/'
  const signal = new AbortController().signal
  const statuses = [1, 2, 4]
  const requested = []
  const load = await fontLoader(baseUrl, statuses, requested)

  for (const name of ['"MaokenZhuyuanTi"', "'maokenzhuyuanti'", '猫啃珠圆体']) {
    requested.length = 0
    const result = await load(baseUrl, name, signal)
    assert.equal(result.selectedFamily, 'MaokenZhuyuanTi')
    assert.equal(result.defaultFont, 'Noto Sans SC')
    assert.deepEqual(Array.from(result.fonts, font => font[0]), [1, 4])
    assert.deepEqual(requested, [
      `${baseUrl}fonts/NotoSansSC-Regular.woff2`,
      `${baseUrl}fonts/MaokenZhuyuanTi-Regular.woff2`,
    ])
  }
  statuses[2] = 3
  assert.equal((await load(baseUrl, 'MaokenZhuyuanTi', signal)).selectedFamily, null)
  assert.equal((await load(baseUrl, 'MaokenZhuyuanTi, sans-serif', signal)).selectedFamily, 'Noto Sans SC')
})

test('字体或轨道变化都会重建 libass 实例', async () => {
  const layer = await text('src/upstream/components/VideoPlayer/SubtitleLayer.tsx')
  assert.ok(layer.includes('key={JSON.stringify([trackKey, fontFamily])}'))
  assert.ok(layer.includes('fontFamily={fontFamily}'))
  assert.match(layer, /\{ video, source, trackKey, fontFamily \}/)
  const picker = await text('src/upstream/components/ui/FontPicker.tsx')
  assert.ok(picker.includes(`{ label: 'Noto Sans SC', value: "'Noto Sans SC', sans-serif" }`))
  assert.ok(picker.includes("from '@/lib/local-fonts'"))
  assert.doesNotMatch(picker, /navigator\.queryLocalFonts/)
})

test('播放器舞台保持独立视频层（对齐服务端 v5.4.1）', async () => {
  const css = await text('src/upstream/modules/art-player/art-overrides.css')
  assert.match(css, /\.zart-stage-host,\s*\.zart-stage-host\.glass-card \{[^}]*backdrop-filter: none !important;/)
  assert.match(css, /\.zart-stage video \{[^}]*border-radius: 0 !important;[^}]*filter: none !important;[^}]*transform: none !important;/)
  const layout = await text('src/upstream/modules/room/components/RoomLayout.tsx')
  assert.ok(layout.includes("'zart-stage-host relative flex"))
  assert.ok(layout.includes('"relative aspect-[4/3] w-full overflow-hidden bg-black md:aspect-video"'))
})

test('字幕字体、许可与 jassub 版本随包齐全', async () => {
  const font = new URL(FONT, root)
  assert.ok(existsSync(font), FONT)
  assert.ok(statSync(font).size <= FONT_BUDGET)
  assert.match(await text('public/fonts/OFL-NotoSansSC.txt'), /SIL OPEN FONT LICENSE/i)
  assert.ok(existsSync(new URL('public/fonts/MaokenZhuyuanTi-Regular.woff2', root)))
  assert.match(await text('public/fonts/OFL-MaokenZhuyuanTi.txt'), /SIL OPEN FONT LICENSE/i)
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
  assert.ok(existsSync(new URL('dist/fonts/NotoSansSC-Regular.woff2', root)))
  assert.ok(existsSync(new URL('dist/fonts/MaokenZhuyuanTi-Regular.woff2', root)))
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
