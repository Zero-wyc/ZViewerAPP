/**
 * 用多方向 text-shadow 在字形外侧描边。
 *
 * -webkit-text-stroke 以字形轮廓为中线，会盖住一半笔画，小字号看起来像被裁掉；
 * paint-order 对 HTML 文字从 Chromium 123 起才生效，最低支持的 WebView 109 用不了。
 */
export function outlineShadow(width: number, color: string): string {
  if (!(width > 0)) return ''
  const steps = width > 1 ? 16 : 8
  return Array.from({ length: steps }, (_, i) => {
    const angle = (i / steps) * Math.PI * 2
    return `${(Math.cos(angle) * width).toFixed(2)}px ${(Math.sin(angle) * width).toFixed(2)}px 0 ${color}`
  }).join(', ')
}
