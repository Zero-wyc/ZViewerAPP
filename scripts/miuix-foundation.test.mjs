import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { parse } from '@babel/parser'
import { transformSync } from 'rolldown/experimental'
import * as zustand from 'zustand'
import * as middleware from 'zustand/middleware'

const root = fileURLToPath(new URL('../src/', import.meta.url))
/** 加载真实源码；real 之外的 import 用替身。 */
async function load(path, { globals = {}, mocks = {}, real = [] } = {}) {
  const context = createContext({ console, URL, setTimeout, clearTimeout, ...globals })
  const loaded = new Map()
  const visit = async file => {
    if (loaded.has(file)) return loaded.get(file)
    const source = await readFile(file, 'utf8')
    const module = new SourceTextModule(transformSync(file, source, { lang: 'tsx', target: 'es2022', jsx: { runtime: 'automatic' } }).code, {
      context, identifier: file, initializeImportMeta: meta => { meta.env = { BASE_URL: './' } },
    })
    loaded.set(file, module)
    const names = new Map()
    for (const item of parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program.body) {
      if (item.type === 'ImportDeclaration') names.set(item.source.value, [...(names.get(item.source.value) ?? []), ...item.specifiers.map(entry => entry.imported?.name ?? 'default')])
    }
    module.deps = new Map()
    for (const [specifier, list] of names) {
      const base = specifier.startsWith('@/') ? resolve(root, 'upstream', specifier.slice(2)) : resolve(dirname(file), specifier)
      const target = [base + '.ts', base + '.tsx'].find(existsSync)
      const external = { zustand, 'zustand/middleware': middleware }[specifier]
      module.deps.set(specifier, target && real.some(entry => target.replaceAll('\\', '/').endsWith(entry)) ? await visit(target)
        : new SyntheticModule([...new Set(list)], function () { for (const name of new Set(list)) this.setExport(name, mocks[name] ?? external?.[name] ?? (() => {})) }, { context }))
    }
    return module
  }
  const entry = await visit(resolve(root, path))
  await entry.link((specifier, from) => from.deps.get(specifier) ?? new SyntheticModule([], () => {}, { context }))
  await entry.evaluate()
  return entry.namespace
}

function storage(initial) {
  const map = new Map(Object.entries(initial))
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) }
}
async function withTheme(saved, run) {
  const local = storage(saved ? { 'zcontrol-theme-storage': JSON.stringify({ state: saved, version: 0 }) } : {})
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  // zustand 在宿主环境里读取 window.localStorage
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: local, matchMedia: () => ({ matches: false }) } })
  try {
    const open = () => load('upstream/store/themeStore.ts', { globals: { window: globalThis.window, localStorage: local }, mocks: { DEFAULT_SEED: '#3482ff' } })
    const look = await load('mobile/miuix/look.ts')
    await run({ open: async () => (await open()).useThemeStore.getState(), look, local })
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  }
}
const OLD_SAVE = { isDark: true, mode: 'dark', radius: 'large', glassStrength: .4, glassBlur: 8, backgroundBlur: 5 }

test('old saves keep their wallpaper and every saved value after the new fields are added', async () => {
  for (const [backgroundImage, expected] of [[null, './Nacho3.jpg'], ['https://example.com/a.jpg', 'https://example.com/a.jpg']]) {
    await withTheme({ ...OLD_SAVE, backgroundImage }, async ({ open, look }) => {
      const theme = await open()
      assert.equal(look.wallpaperOf(theme), expected)
      for (const [key, value] of Object.entries(OLD_SAVE)) assert.equal(theme[key], value, key)
      assert.equal(theme.glassEffect, 'auto')
    })
  }
})

test('a plain background survives a restart and keeps the picture for switching back', async () => {
  await withTheme({ ...OLD_SAVE, backgroundImage: 'https://example.com/a.jpg' }, async ({ open, look }) => {
    ;(await open()).setBackgroundMode('plain')
    const restarted = await open()
    assert.equal(look.wallpaperOf(restarted), '')
    assert.equal(restarted.backgroundImage, 'https://example.com/a.jpg')
    assert.equal(restarted.backgroundBlur, 5)
    restarted.setBackgroundImage(null)
    assert.equal(look.wallpaperOf(await open()), './Nacho3.jpg', 'restoring the default leaves plain mode')
  })
})

test('the glass level is saved', async () => {
  await withTheme(null, async ({ open }) => {
    ;(await open()).setGlassEffect('blur')
    assert.equal((await open()).glassEffect, 'blur')
  })
})

test('glass falls back by engine: WebView 109 blurs, unsupported or reduced settings go solid', async () => {
  const { resolveGlass } = await load('mobile/miuix/glass.ts')
  const engine = (chromium, extra = {}) => ({ chromium, backdropFilter: true, reducedTransparency: false, ...extra })
  assert.equal(resolveGlass('auto', false, engine(144)), 'lens')
  assert.equal(resolveGlass('auto', false, engine(109)), 'blur')
  assert.equal(resolveGlass('lens', false, engine(109)), 'blur', 'refraction is never forced on an old engine')
  assert.equal(resolveGlass('auto', false, engine(144, { reducedTransparency: true })), 'solid')
  assert.equal(resolveGlass('blur', false, engine(144, { backdropFilter: false })), 'solid')
  for (const effect of ['auto', 'lens', 'blur', 'solid']) assert.equal(resolveGlass(effect, true, engine(144)), 'solid', 'reduced motion')
  assert.equal(resolveGlass('solid', false, engine(144)), 'solid')
})

test('every layer over a video uses the solid style, decided once by the shared base', async () => {
  const { isOverVideo } = await load('mobile/miuix/glass.ts')
  const page = mode => ({ querySelector: selector => mode && selector.includes(`[data-room-mode="${mode}"]`) ? {} : null })
  assert.equal(isOverVideo(page('watch-together')), true)
  assert.equal(isOverVideo(page('screen-share')), true)
  assert.equal(isOverVideo(page('listen-together')), false)
  assert.equal(isOverVideo(page('')), false)
  const source = await readFile(resolve(root, 'mobile/miuix/layers.tsx'), 'utf8')
  assert.equal(source.match(/isOverVideo\(\)/g).length, 1)
  assert.equal(source.match(/className=\{`mx-glass is-popup[^`]*\$\{solid\}`/g).length, 3, 'popup, sheet and dialog all take the base decision')
  assert.match(await readFile(resolve(root, 'mobile/miuix/components.css'), 'utf8'), /\.mx-glass\.is-solid\.is-solid \{[^}]*backdrop-filter: none !important/)
})

test('the bottom bar only hides for a real keyboard, not for focus alone or a small window', async () => {
  const { isKeyboardOpen } = await load('mobile/miuix/keyboard.ts')
  assert.equal(isKeyboardOpen(480, 780, true), true)
  assert.equal(isKeyboardOpen(780, 780, true), false, 'hardware keyboard')
  assert.equal(isKeyboardOpen(480, 780, false), false, 'split screen')
  assert.equal(isKeyboardOpen(730, 780, true), false, 'address bar or navigation bar')
})

test('look variables reach the document and turn the wallpaper off for a plain background', async () => {
  const { lookVariables } = await load('mobile/miuix/look.ts')
  const look = { radius: 'medium', glassStrength: .75, glassBlur: 20, reducedMotion: false, backgroundMode: 'image', backgroundImage: null }
  const image = lookVariables(look, false, 'lens'), plain = lookVariables({ ...look, backgroundMode: 'plain' }, true, 'solid')
  assert.equal(image.attributes['data-ui'], 'miuix')
  assert.equal(image.attributes['data-wallpaper'], '1')
  assert.equal(image.styles['--mx-blur'], '9px')
  assert.equal(plain.attributes['data-wallpaper'], '0')
  assert.equal(plain.attributes['data-mobile-appearance-theme'], 'dark')
  assert.equal(plain.styles['--appearance-glass'], 'rgba(36,36,36,1)')
})

test('danmaku saved with the old default font moves to HarmonyOS Sans; a chosen font stays', async () => {
  const persisted = {}
  await load('upstream/store/danmakuStore.ts', { mocks: { create: () => value => value, persist: (state, options) => Object.assign(persisted, options), isNativeRuntime: () => true } })
  const migrate = fontFamily => persisted.migrate({ style: { advanced: { fontFamily, density: 2 } } }, 2).style.advanced
  assert.deepEqual({ ...migrate('"Microsoft YaHei", "PingFang SC", "Helvetica Neue", Arial, sans-serif') }, { fontFamily: '"HarmonyOS Sans SC", "HarmonyOS Sans", "PingFang SC", sans-serif', density: 2 })
  assert.equal(migrate('Georgia, serif').fontFamily, 'Georgia, serif')
})

test('the connection page derives all eleven states from the flow without guessing', async () => {
  const { connStateOf } = await load('mobile/miuix/connState.ts')
  const base = { loading: false, restoring: false, connectPhase: 'ready', error: '', meshAdvertised: false, meshCompleted: false, meshSupported: true }
  const mesh = { meshAdvertised: true }
  for (const [expected, facts] of [
    ['logging', { loading: true, connectPhase: 'meshing' }], ['logging', { loading: true, error: 'x' }],
    ['resume', { restoring: true, connectPhase: 'meshing', ...mesh }], ['restore', { restoring: true, connectPhase: 'idle' }],
    ['restore', { restoring: true, connectPhase: 'ready', ...mesh, meshCompleted: true }],
    ['idle', { connectPhase: 'idle' }], ['detecting', { connectPhase: 'detecting' }], ['meshing', { connectPhase: 'meshing', ...mesh }],
    ['failed', { connectPhase: 'failed', error: 'x' }], ['loginerr', { error: 'x', ...mesh, meshCompleted: true }],
    ['meshok', { ...mesh, meshCompleted: true }], ['meshok', { meshCompleted: true, meshAdvertised: false }], ['meshfail', mesh], ['ready', {}], ['ready', { ...mesh, meshSupported: false }],
  ]) assert.equal(connStateOf({ ...base, ...facts }), expected, JSON.stringify(facts))
})

test('the server page reports a finished mesh even when the advertisement was not read', async () => {
  const { meshLabel, autoLoginText } = await load('mobile/miuix/connState.ts')
  assert.equal(meshLabel({ meshCompleted: true, meshAdvertised: false }), '已连接')
  assert.equal(meshLabel({ meshCompleted: false, meshAdvertised: true }), '后台连接中')
  assert.equal(meshLabel({ meshCompleted: false, meshAdvertised: false }), '服务器未开启')
  assert.equal(autoLoginText('linxia'), '完成后用 linxia 自动登录')
  assert.equal(autoLoginText(''), '完成后自动登录', 'guests have no user name')
})

test('the keyboard flag clears on blur without flashing while moving between two fields', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = () => { const map = new Map(); return { addEventListener: (type, fn) => map.set(type, fn), removeEventListener: type => map.delete(type), emit: type => map.get(type)?.(), map } }
  const input = { matches: () => true, scrollIntoView() {} }, viewport = Object.assign(target(), { height: 780 })
  const window = Object.assign(target(), { innerWidth: 360, innerHeight: 780, visualViewport: viewport })
  const document = { documentElement: { dataset: {} }, activeElement: input }
  const { watchKeyboard, KEYBOARD_BLUR_DELAY } = await load('mobile/miuix/keyboard.ts', { globals: { window, document, requestAnimationFrame: run => run(), setTimeout, clearTimeout } })
  const open = () => document.documentElement.dataset.keyboard === '1'
  const stop = watchKeyboard()
  viewport.height = 480; viewport.emit('resize')
  assert.equal(open(), true)
  document.activeElement = null; window.emit('focusout')
  assert.equal(open(), true)
  document.activeElement = input; window.emit('focusin')
  t.mock.timers.tick(KEYBOARD_BLUR_DELAY * 2)
  assert.equal(open(), true, 'the second field keeps the bar hidden')
  document.activeElement = null; window.emit('focusout')
  t.mock.timers.tick(KEYBOARD_BLUR_DELAY)
  assert.equal(open(), false, 'the bar returns even if no resize was reported')
  stop()
  assert.equal(window.map.size + viewport.map.size, 0)
})

test('a menu opens on the value, flips up near the bottom and never leaves the safe area', async () => {
  const { placePopup } = await load('mobile/miuix/placement.ts')
  const area = { left: 12, right: 348, top: 48, bottom: 754 }
  const value = top => ({ left: 260, right: 332, top, bottom: top + 20 })
  assert.deepEqual({ ...placePopup(value(200), 200, 180, area) }, { x: 132, y: 200, origin: '100% 0%' })
  assert.deepEqual({ ...placePopup(value(700), 200, 180, area) }, { x: 132, y: 540, origin: '100% 100%' })
  const tall = placePopup(value(300), 200, 706, area)
  assert.equal(tall.y, area.top)
  const notch = { left: 56, right: 700, top: 12, bottom: 348 }
  assert.equal(placePopup({ left: 20, right: 60, top: 100, bottom: 120 }, 200, 100, notch).x, 56)
})

test('snacks have exactly one container and it outlives the lobby', async () => {
  const hosts = []
  for (const name of await readdir(resolve(root, 'mobile'), { recursive: true })) {
    if (name.endsWith('.tsx') && (await readFile(resolve(root, 'mobile', name), 'utf8')).includes('<Snacks')) hosts.push(name.replaceAll('\\', '/'))
  }
  assert.deepEqual(hosts, ['miuix/MiuixAppearance.tsx'], 'rooms unmount the lobby but keep the appearance shell')
})
