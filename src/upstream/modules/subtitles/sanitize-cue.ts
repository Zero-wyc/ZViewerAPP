/**
 * 字幕 cue 文本的白名单净化（渲染边界用）。
 *
 * cue 文本来自房主广播的字幕轨道或本地解析的字幕文件，SRT/VTT 允许内嵌 HTML，
 * 而渲染层用 innerHTML 显示样式标签——不净化时 `<img onerror>` 一类内容会在
 * 观众端执行脚本，进而调用原生桥（包括候选服务器的凭据接口）。
 *
 * 只保留解析器会产出的格式：`<b>/<i>/<u>/<s>/<br>`、`<span style="color:…">`，
 * 以及常见字幕里的 `<font color="…">`（转成 span）。其余标签整段丢弃（保留其中文字），
 * 文本里的 `<`、`>`、`"` 和不成实体的 `&` 一律转义。纯字符串处理，不依赖 DOM。
 */

const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|rgba?\(\s*[\d.\s,%]+\))$/i
const ENTITY = /&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/iy

function allowedTag(raw: string): string | null {
  const tag = raw.trim()
  const simple = /^(\/?)(b|i|u|s)$/i.exec(tag)
  if (simple) return `<${simple[1]}${simple[2].toLowerCase()}>`
  if (/^br\s*\/?$/i.test(tag)) return '<br>'
  if (/^\/(?:span|font)$/i.test(tag)) return '</span>'
  const span = /^span\s+style\s*=\s*"\s*color\s*:\s*([^";<>]+?)\s*;?\s*"$/i.exec(tag)
  if (span && COLOR.test(span[1])) return `<span style="color:${span[1]}">`
  const font = /^font\s+color\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'|([^\s"'<>]+))$/i.exec(tag)
  const fontColor = font ? (font[1] ?? font[2] ?? font[3] ?? '').trim() : ''
  if (font && COLOR.test(fontColor)) return `<span style="color:${fontColor}">`
  return null
}

/** `<` 后紧跟字母或 `/字母` 才按标签处理；`1 < 2` 这类比较符按普通文字转义。 */
const TAG_START = /<\/?[a-z]/iy

export function sanitizeCueHtml(html: unknown): string {
  // 广播来的轨道可能带缺失或非字符串的 text：单条坏 cue 不能让渲染抛错
  if (typeof html !== 'string') return ''
  let out = ''
  let i = 0
  // 后面已确认没有 `>` 时不再重复向后搜索，避免多个未闭合 `<` 退化成平方级扫描
  let noMoreClose = false
  while (i < html.length) {
    const ch = html[i]
    if (ch === '<') {
      let end = -1
      if (!noMoreClose) {
        TAG_START.lastIndex = i
        if (TAG_START.test(html)) {
          end = html.indexOf('>', i + 1)
          if (end === -1) noMoreClose = true
        }
      }
      if (end === -1) {
        out += '&lt;'
        i += 1
        continue
      }
      out += allowedTag(html.slice(i + 1, end)) ?? ''
      i = end + 1
      continue
    }
    if (ch === '>') out += '&gt;'
    else if (ch === '"') out += '&quot;'
    else if (ch === '&') {
      ENTITY.lastIndex = i
      const entity = ENTITY.exec(html)
      if (entity) {
        out += entity[0]
        i += entity[0].length
        continue
      }
      out += '&amp;'
    } else out += ch
    i += 1
  }
  return out
}
