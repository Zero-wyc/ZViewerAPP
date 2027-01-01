import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 界面字体随包分发，不能依赖系统字体：用户换过系统字体后，同名字体也会跟着变。 */
export const UI_FONT_FILES = ['fonts/HarmonyOS_Sans_SC.ttf', 'fonts/harmonyos-sans.css']

/** 把 Vite 产物复制成鸿蒙网页资源，并注入桥接脚本。 */
export async function copyWebAssets(distRoot, webRoot, bootstrap) {
  const html = await readFile(join(distRoot, 'index.html'), 'utf8')
  if (!html.includes('</head>')) throw new Error('Vite output has no </head>')
  for (const file of UI_FONT_FILES) {
    await readFile(join(distRoot, file)) // 改名后立即报错，而不是悄悄退回手机字体
    if (!html.includes(`./${file}"`)) throw new Error(`index.html must link ${file} with a relative URL`)
  }

  // Vite --base=./ covers generated modules, CSS and dynamic imports. Public
  // assets referenced by the HTML still need local relative URLs.
  const localHtml = html
    .replaceAll('="/favicon.jpg"', '="./favicon.jpg"')
    .replace('</head>', () => `<script>${bootstrap}</script></head>`)
  await cp(distRoot, webRoot, { recursive: true })
  await writeFile(join(webRoot, 'index.html'), localHtml)
}
