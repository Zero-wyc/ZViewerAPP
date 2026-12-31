import { cp, readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

/** 鸿蒙系统自带 HarmonyOS Sans，这两个文件只随安卓包分发。 */
export const SYSTEM_FONT_FILES = ['fonts/HarmonyOS_Sans_SC.ttf', 'fonts/harmonyos-sans.css']
const FONT_LINK = /[ \t]*<link\b[^>]*href="(?:\.?\/)?fonts\/(?:HarmonyOS_Sans_SC\.ttf|harmonyos-sans\.css)"[^>]*>\r?\n?/g

/** 把 Vite 产物复制成鸿蒙网页资源：注入桥接脚本，去掉系统已有的字体。 */
export async function copyWebAssets(distRoot, webRoot, bootstrap) {
  const html = await readFile(join(distRoot, 'index.html'), 'utf8')
  if (!html.includes('</head>')) throw new Error('Vite output has no </head>')
  if (html.match(FONT_LINK)?.length !== SYSTEM_FONT_FILES.length) throw new Error('index.html must link each system font file exactly once')
  for (const file of SYSTEM_FONT_FILES) await readFile(join(distRoot, file)) // 改名后立即报错，而不是悄悄打进包里

  // Vite --base=./ covers generated modules, CSS and dynamic imports. Public
  // assets referenced by the HTML still need local relative URLs.
  const localHtml = html
    .replace(FONT_LINK, '')
    .replaceAll('="/favicon.jpg"', '="./favicon.jpg"')
    .replace('</head>', () => `<script>${bootstrap}</script></head>`)
  await cp(distRoot, webRoot, {
    recursive: true,
    filter: source => !SYSTEM_FONT_FILES.includes(relative(distRoot, source).split(sep).join('/')),
  })
  await writeFile(join(webRoot, 'index.html'), localHtml)
}
