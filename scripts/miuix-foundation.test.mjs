import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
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

/* ---------- 上游共用件：外观换成 miuix，对外用法不变 ---------- */
const uiRoot = resolve(root, 'upstream/components/ui')
/** 打包真实组件并在服务端渲染；下拉、分段和提示换成记录参数的替身。 */
async function loadUi() {
  const { rolldown } = await import('rolldown')
  const stubs = {
    '/miuix/layers': `export const Popup = props => { globalThis.__ui.popups.push(props); return null }; export const useOverlay = () => {}; export const useLayerSolid = () => ''`,
    '/miuix/snack': `export const snackReady = () => globalThis.__ui.ready; export const snack = (...args) => globalThis.__ui.snacks.push(args)`,
  }
  const entry = ['Button', 'Input', 'InputNumber', 'Switch', 'Slider', 'Select', 'Dropdown', 'SegmentedToggle', 'Tag', 'Spinner'].map(name => `export { ${name} } from ${JSON.stringify(resolve(uiRoot, name))}`)
    .concat(`export { message } from ${JSON.stringify(resolve(uiRoot, 'message'))}`, `export { createElement } from 'react'`, `export { renderToStaticMarkup } from 'react-dom/server'`).join('\n')
  const bundle = await rolldown({
    input: 'virtual:ui', platform: 'node', external: [/^react(-dom)?(\/|$)/], logLevel: 'silent',
    transform: { define: { 'process.env.NODE_ENV': '"production"' }, jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': resolve(root, 'upstream') } },
    plugins: [{
      name: 'ui-stubs',
      resolveId: id => id === 'virtual:ui' ? id : Object.keys(stubs).find(key => id.endsWith(key)) ?? null,
      load: id => id === 'virtual:ui' ? entry : stubs[id] ?? null,
    }],
  })
  const { output } = await bundle.generate({ format: 'cjs', codeSplitting: false })
  globalThis.__ui = { popups: [], snacks: [], ready: true }
  const module = { exports: {} }
  new Function('module', 'exports', 'require', output[0].code)(module, module.exports, createRequire(import.meta.url))
  return module.exports
}

test('shared controls keep their public contract after the restyle', async t => {
  const ui = await loadUi()
  t.after(() => { delete globalThis.__ui })
  const { createElement: h, renderToStaticMarkup: html } = ui
  const find = (node, match) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const item of node) { const found = find(item, match); if (found) return found } return }
    return match(node) ? node : find(node.props?.children, match)
  }

  let event
  const box = find(ui.Switch({ checked: false, label: '直连', onChange: value => { event = value } }), node => node.type === 'input')
  assert.equal(box.props.type, 'checkbox')
  box.props.onChange({ target: { checked: true } })
  assert.equal(event.target.checked, true, 'Switch still passes the native event')
  assert.match(html(h(ui.Switch, { checked: true, disabled: true, onChange() {} })), /<input(?=[^>]*disabled)(?=[^>]*checked)/)

  let numbers = []
  const number = ui.InputNumber.render({ min: 1, max: 65535, onChange: value => numbers.push(value) }, null)
  const change = find(number, node => node.type === 'input').props.onChange
  for (const value of ['70000', '0', '', '80']) change({ target: { value } })
  assert.deepEqual(numbers, [65535, 1, undefined, 80])

  assert.match(html(h(ui.Slider, { value: 500, min: 0, max: 100, valueFormatter: value => value + '%' })), /100%.*--p:1.*value="100"/)
  assert.match(html(h(ui.Slider, { value: 5, min: 5, max: 5 })), /--p:0/, 'an empty range does not produce NaN')

  const styled = html(h(ui.Button, { variant: 'primary', style: { backgroundColor: 'red' }, loading: true }, '保存'))
  assert.match(styled, /background-color:red/, 'a caller style still wins')
  assert.match(styled, /disabled=""/); assert.match(styled, /mx-spin/)
  assert.match(html(h(ui.Input, { label: '名称', error: '必填' })), /aria-invalid="true".*必填/)
  assert.match(html(h(ui.Tag, { color: 'cyan', style: { backgroundColor: 'blue' } }, '标签')), /background-color:blue/)
  assert.match(html(h(ui.Spinner, { size: 36, tip: '加载中' })), /--sp:36px.*加载中/)

  const picked = []
  const options = [{ value: 1, label: '第一集' }, { value: 2, label: '第二集', disabled: true }]
  const select = html(h(ui.Select, { options, value: '1', 'aria-label': '分集', onChange: value => picked.push(value) }))
  assert.match(select, /aria-label="分集"[^>]*>.*第一集/, 'a string value matches a numeric option')
  assert.match(html(h(ui.Select, { options, placeholder: '请选择类型' })), /请选择类型/)
  html(h(ui.Dropdown, { options, value: 1 }))
  html(h(ui.Select, { options, value: 1, menuWidth: 'content' }))
  const [menu, , dropdown, wide] = globalThis.__ui.popups
  menu.items[0].onSelect()
  assert.deepEqual(picked, ['1'], 'values are reported as strings')
  assert.equal(menu.items[0].checked, true)
  assert.equal(dropdown.items[1].disabled, true)
  assert.deepEqual([menu.fit, wide.fit], ['field', 'content'])

  const segments = []
  const toggle = find(ui.SegmentedToggle({ options: [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }], value: 'a', onChange: value => segments.push(value) }), node => node.props?.options)
  toggle.props.onChange('a'); toggle.props.onChange('b')
  assert.deepEqual(segments, ['b'], 'the active segment does not fire again')

  const actions = [{ label: '添加', onClick() {} }]
  ui.message.error('失败'); ui.message.warning('静音', { duration: 9000 }); ui.message.confirm('仍要添加吗？', actions)
  assert.deepEqual(globalThis.__ui.snacks, [['失败', { tone: 'error' }], ['静音', { tone: 'warning', duration: 9000 }], ['仍要添加吗？', { tone: 'info', duration: 8000, actions }]])
})

test('every upstream dialog and menu takes back, Escape and the solid style from the shared base', async () => {
  const callers = []
  for (const name of await readdir(root, { recursive: true })) {
    if (/\.tsx?$/.test(name) && (await readFile(resolve(root, name), 'utf8')).includes('isOverVideo(')) callers.push(name.replaceAll('\\', '/'))
  }
  assert.deepEqual(callers.sort(), ['mobile/miuix/glass.ts', 'mobile/miuix/layers.tsx'], 'only the base decides')
  const read = name => readFile(resolve(uiRoot, name), 'utf8')
  const modal = await read('Modal.tsx')
  assert.match(modal, /useOverlay\(open, /)
  assert.match(modal, /mx-glass is-popup\$\{solid\}/)
  assert.match(modal, /aria-label="关闭面板"/, 'a visible close button for platforms without a back key')
  assert.doesNotMatch(modal, /registerOverlayBack|addEventListener\('keydown'/, 'one stack, one Escape handler')
  for (const name of ['Select.tsx', 'Dropdown.tsx']) assert.doesNotMatch(await read(name), /createPortal|position: fixed/, name)
  const bridge = await readFile(resolve(root, 'mobile/miuix/bridge.css'), 'utf8')
  assert.doesNotMatch(bridge.replace(/\/\*[\s\S]*?\*\//g, ''), /color-mix\(/, 'WebView 109 drops color-mix()')
  assert.match(bridge, /--zv-scrim-filter: none/)
})

test('a snack button runs once, choices are not pushed out, and dismissing twice is a no-op', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { snack, dismiss, currentSnacks } = await load('mobile/miuix/snackStore.ts', { globals: { setTimeout, clearTimeout } })
  snack('仍要添加吗？', { duration: 8000, actions: [{ label: '添加', onClick() {} }, { label: '取消', onClick() {} }] })
  snack('一'); snack('二')
  assert.deepEqual([...currentSnacks()].map(entry => entry.text), ['仍要添加吗？', '一', '二'])
  const { id } = currentSnacks()[0]
  assert.equal(dismiss(id), true)
  assert.equal(dismiss(id), false, 'a second tap during the exit does nothing')
  t.mock.timers.tick(220)
  assert.equal(dismiss(id), false)
  assert.equal(currentSnacks().length, 2)
  t.mock.timers.tick(10_000)
  t.mock.timers.tick(10_000)
  assert.equal(currentSnacks().length, 0)
})

test('snacks sit above a short dialog and below the header of a nearly full one', async () => {
  const { placeSnacks } = await load('mobile/miuix/placement.ts')
  assert.equal(placeSnacks(400, 460, 48, 36), 48)
  assert.equal(placeSnacks(60, 118, 48, 36), 126, 'the title and the close button stay reachable')
  assert.equal(placeSnacks(116, 170, 48, 36), 48, 'exactly enough room')
})

test('dialogs leave the open list as soon as they start closing; menus and full pages never enter it', async () => {
  const { addPanel, topPanel, watchPanels } = await load('mobile/miuix/openPanels.ts')
  const panel = selector => ({ matches: query => selector !== '' && query.includes(selector) })
  let changes = 0
  const stop = watchPanels(() => { changes += 1 })
  const first = panel(''), second = panel('')
  const removeFirst = addPanel(first), removeSecond = addPanel(second)
  addPanel(panel('[role="menu"]')); addPanel(panel('[data-page]')); addPanel(null)
  assert.equal(topPanel(), second)
  removeSecond(); assert.equal(topPanel(), first)
  removeFirst(); assert.equal(topPanel(), undefined)
  assert.equal(changes, 4)
  stop()
})

test('control requests move into the room notice area and fall back when it goes away', async () => {
  const { noticeHost, setNoticeHost, watchNoticeHost } = await load('mobile/miuix/room/noticeHost.ts')
  let changes = 0
  const stop = watchNoticeHost(() => { changes += 1 }), area = {}
  setNoticeHost(area); setNoticeHost(area)
  assert.equal(noticeHost(), area); assert.equal(changes, 1)
  setNoticeHost(null)
  assert.equal(noticeHost(), null, 'full screen puts requests back at the top of the screen')
  stop(); setNoticeHost(area); assert.equal(changes, 2)
})

test('the danmaku page opens the player settings only while a player is mounted', async () => {
  const { onOpenPlayerSettings, openPlayerSettings } = await load('mobile/miuix/room/playerSettings.ts')
  const opened = []
  openPlayerSettings('danmaku')
  const first = onOpenPlayerSettings(tab => opened.push('old ' + tab)), second = onOpenPlayerSettings(tab => opened.push(tab))
  first() // a remounted player must not be unregistered by the previous one
  openPlayerSettings('subtitle'); second(); openPlayerSettings('danmaku')
  assert.deepEqual(opened, ['subtitle'])
})

test('nothing is blurred while a video room is open', async () => {
  const read = path => readFile(resolve(root, path), 'utf8')
  const css = await read('mobile/miuix/room.css'), room = await read('mobile/MobileRoom.tsx')
  assert.match(css, /html\[data-over-video\] \*, html\[data-over-video\] \*::before, html\[data-over-video\] \*::after \{[^}]*backdrop-filter: none !important;/)
  assert.match(room, /root\.toggleAttribute\('data-over-video', overVideo\)/)
  for (const file of ['ViewerCliRequiredOverlay.tsx', 'WatchTogetherCore.tsx']) {
    assert.doesNotMatch(await read(`upstream/modules/room/watch-together/${file}`), /backdrop-blur/)
  }
})

test('room settings save one field at a time and the renamed switch keeps its behaviour', async () => {
  const panel = await readFile(resolve(root, 'upstream/modules/room/components/RoomInfoPanel.tsx'), 'utf8')
  // sending the unknown password together with the limit would clear it on the server
  assert.match(panel, /change: \{ password: string \} \| \{ maxViewers: number \}/)
  assert.equal(panel.match(/'update-room-settings'/g).length, 2)
  assert.doesNotMatch(panel, /自动通过申请/)
  const row = panel.slice(panel.indexOf('title="自动同意播放控制申请"'))
  assert.match(row.slice(0, row.indexOf('/>')), /checked=\{autoApproveRequests\}[\s\S]*toggleAutoApproveRequests\(\)/)
  assert.ok(panel.indexOf('<SmallTitle>播放</SmallTitle>') < panel.indexOf('自动同意播放控制申请"'))
})

test('every entry of the old portrait control bar is still reachable', async () => {
  const bar = await readFile(resolve(root, 'upstream/modules/room/watch-together/PlayerControlBar.tsx'), 'utf8')
  const menu = bar.slice(bar.indexOf('const moreItems'), bar.indexOf('  return (', bar.indexOf('const moreItems')))
  for (const handler of ['toggleMute', 'onSync', 'onReload', 'setComposerOpen', "onOpenSettings('danmaku')", "onOpenSettings('subtitle')", "'contextmenu'"]) {
    assert.ok(menu.includes(handler), `${handler} is missing from the menu`)
  }
})

test('a pasted link picks the right add flow', async () => {
  const { detectLinkSource } = await load('mobile/miuix/media/linkSource.ts')
  const cases = {
    bilibili: ['', 'BV1GJ411x7h7', 'BV1GJ411x7h7?p=3', 'av170001', 'ep123', 'https://www.bilibili.com/video/BV1GJ411x7h7', 'https://b23.tv/abc',
      '【标题】 https://b23.tv/abc', 'https://live.bilibili.com/123', 'bilibili.com/video/av1'],
    twitch: ['https://www.twitch.tv/harbor', 'twitch.tv/harbor', 'https://www.twitch.tv/videos/1001', 'harbor_live'],
    mp4: ['https://example.com/a.mp4', 'http://192.168.1.2/live.m3u8', '/api/files/a.mkv', 'example.com/a.webm?x=1', 'https://notbilibili.com.example.org/a', 'https://example.com/?next=twitch.tv.evil'],
  }
  for (const [source, inputs] of Object.entries(cases)) for (const input of inputs) assert.equal(detectLinkSource(input, true), source, input)
  // without the beta switch Twitch is not offered at all
  assert.equal(detectLinkSource('https://www.twitch.tv/harbor', false), 'mp4')
  assert.equal(detectLinkSource('harbor_live', false), 'bilibili')
})

test('file selection survives changing directories and select-all only touches the current one', async () => {
  const { toggled, toggledAll } = await load('mobile/miuix/media/selection.ts')
  const file = path => ({ name: path, path, type: 'file' })
  let selected = toggled(new Map(), file('a/1'))
  selected = toggledAll(selected, [file('b/1'), file('b/2')])
  assert.deepEqual([...selected.keys()], ['a/1', 'b/1', 'b/2'])
  selected = toggledAll(selected, [file('b/1'), file('b/2')])
  assert.deepEqual([...selected.keys()], ['a/1'])
  assert.equal(toggled(selected, file('a/1')).size, 0)
  assert.equal(selected.size, 1, 'the previous selection is not mutated')
})

test('mount management is reachable, deletes in red and never wipes a saved password', async () => {
  const read = path => readFile(resolve(root, 'upstream/modules', path), 'utf8')
  const [panel, manager, form] = await Promise.all([read('room/components/MoviePushPanel.tsx'), read('mounts/MountManager.tsx'), read('mounts/MountFormModal.tsx')])
  assert.match(panel, /<MountManager open=\{managerOpen\}/)
  assert.match(manager, /<Dialog[\s\S]*?ok="删除"\s+danger\s+onOk=\{\(\) => \{ void handleDelete\(\) \}\}/)
  for (const name of ['WebDAV', 'OpenList', 'FTP', 'Emby', 'Jellyfin']) for (const action of ['create', 'update', 'test']) assert.ok(form.includes(`await ${action}${name}Mount(`), `${action} ${name}`)
  // Emby and Jellyfin treat an explicit null as "remove the password"
  assert.equal(form.match(/\.\.\.\(password \|\| !editingMount \? \{ password: password \|\| null \} : \{\}\)/g).length, 2)
})

test('media pages are built from the shared sheet', async () => {
  const files = ['room/components/MoviePushPanel.tsx', 'room/components/BiliSearchModal.tsx', 'room/components/TwitchSearchModal.tsx', 'room/components/CrawlerSearchModal.tsx', 'room/components/AnimeSourceBrowser.tsx',
    'room/watch-together/DanmakuSearchModal.tsx', 'emby/EmbyBrowser.tsx', 'mounts/MountManager.tsx', 'mounts/MountFormModal.tsx', 'mounts/MountBrowserBase.tsx', 'server-files/ServerFilesBrowser.tsx']
  for (const file of files) {
    const source = await readFile(resolve(root, 'upstream/modules', file), 'utf8')
    assert.doesNotMatch(source, /backdrop-blur|from '@\/components\/ui\/(?:Modal|Button|Input)'|lucide-react/, file)
  }
})
