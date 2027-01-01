import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const read = relative => readFile(resolve(root, relative), 'utf8')
const stripComments = source => source.replace(/\/\*[\s\S]*?\*\//g, '')

test('the client has one bundled interface font with no device-font fallback', async () => {
  const font = await read('src/font.css')
  assert.match(font, /--zv-font-family:\s*["']HarmonyOS Sans SC["'];/)
  assert.match(font, /:where\(html, body, #root\)\s*\{[\s\S]*font-family:\s*var\(--zv-font-family\)/)

  for (const file of ['src/styles.css', 'src/upstream/index.css', 'src/mobile/miuix/tokens.css']) {
    const source = stripComments(await read(file))
    assert.doesNotMatch(source, /font-family\s*:[^;]*(?:system-ui|-apple-system|BlinkMacSystemFont|Segoe UI|Roboto|sans-serif)/i, file)
  }

  for (const file of ['src/upstream/store/danmakuStore.ts', 'src/upstream/modules/room/watch-together/danmakuEngine.ts']) {
    const source = stripComments(await read(file))
    assert.doesNotMatch(source, /fontFamily\s*:\s*['"][^'\"]*(?:system-ui|-apple-system|PingFang|Microsoft YaHei|Noto Sans|sans-serif)/i, file)
  }

  const startup = stripComments(await read('index.html'))
  assert.doesNotMatch(startup, /#startup[^}]*font:[^;]*(?:system-ui|sans-serif)/i)
  assert.match(startup, /#startup[^}]*font-family:\s*["']HarmonyOS Sans SC["']/i)
})

test('every icon is a filled Material Symbols path in one viewBox', async () => {
  const icons = await read('src/mobile/miuix/icons.ts')
  const lucide = await read('src/mobile/miuix/lucide.tsx')
  const policy = await read('src/mobile/miuix/icon-policy.css')
  assert.match(icons, /export const ICON_VIEWBOX\s*=\s*["']0 -960 960 960["']/)
  assert.match(lucide, /viewBox=\{ICON_VIEWBOX\}/)
  assert.match(policy, /\.mx-ic\)\s*\{[\s\S]*fill:\s*currentColor/)
  // 官方 500 字重的路径带小数坐标；手画的近似图形（整数坐标）会又扁又粗
  for (const [name, path] of [...icons.matchAll(/^  (\w+): '([^']+)'/gm), ...lucide.matchAll(/icon\('(\w+)', '([^']+)'/g)].map(match => match.slice(1))) {
    assert.ok(path.length > 60 || /^(add|Plus|remove|Minus|check|stop)/.test(name), `${name} looks hand-drawn`)
    assert.match(path, /\d\.\d/, `${name} is not an official weight-500 outline`)
  }
})

test('lucide-react resolves to the Miuix icon set and covers every imported name', async () => {
  assert.match(await read('vite.config.ts'), /'lucide-react': new URL\('\.\/src\/mobile\/miuix\/lucide\.tsx'/)
  assert.match(await read('tsconfig.app.json'), /"lucide-react": \["\.\/src\/mobile\/miuix\/lucide\.tsx"\]/)
  assert.doesNotMatch(await read('package.json'), /lucide-react/)
})

test('the danmaku buttons use text in the bundled font or a vector, never a device glyph', async () => {
  assert.doesNotMatch(await read('src/mobile/miuix/icon-policy.css'), /rm-dmk/)
  assert.match(await read('src/mobile/miuix/room/ChatPanel.tsx'), /rm-dmk.*>弹<\/button>/)
  assert.match(await read('src/upstream/modules/music/components/PlayerControlIcons.tsx'), /'danmaku_f' : 'danmaku_off_f'/)
  assert.match(await read('tailwind.config.js'), /mono: \['var\(--zv-font-family\)'\]/)
})

test('screen-share diagnostics also uses the shared interface font', async () => {
  const source = stripComments(await read('src/mobile/screen-share-diagnostics.css'))
  assert.doesNotMatch(source, /font-family:\s*monospace/)
  assert.match(source, /font-family:\s*var\(--zv-font-family-mono\)/)
})
