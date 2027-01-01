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
test('shared icon policy normalizes vector geometry and removes the danmaku text glyph', async () => {
  const icons = await read('src/mobile/miuix/icons.ts')
  const ui = await read('src/mobile/miuix/ui.tsx')
  const policy = await read('src/mobile/miuix/icon-policy.css')

  assert.match(icons, /export const ICON_VIEWBOX\s*=\s*["']0 -960 960 960["']/)
  assert.match(ui, /viewBox=\{ICON_VIEWBOX\}/)
  assert.match(policy, /svg\.lucide\)\s*\{[\s\S]*stroke-width:\s*var\(--zv-icon-stroke-width\)/)
  assert.match(policy, /\.mx-ic\)\s*\{[\s\S]*fill:\s*currentColor/)
  assert.match(policy, /\.rm-dmk\s*\{[\s\S]*font-size:\s*0/)
  assert.match(policy, /\.rm-dmk::before\s*\{[\s\S]*mask(?:-image)?:\s*url\(/)
  assert.match(policy, /overflow:\s*visible/)
})

test('screen-share diagnostics also uses the shared interface font', async () => {
  const source = stripComments(await read('src/mobile/screen-share-diagnostics.css'))
  assert.doesNotMatch(source, /font-family:\s*monospace/)
  assert.match(source, /font-family:\s*var\(--zv-font-family-mono\)/)
})
