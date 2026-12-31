import type { GlassEffect } from '@/store/themeStore'

/** 实际生效的玻璃档位：lens 折射，blur 模糊，solid 纯色 */
export type GlassLevel = 'lens' | 'blur' | 'solid'

export interface GlassEnvironment {
  /** Chromium 主版本号，识别不出时为 0 */
  chromium: number
  backdropFilter: boolean
  reducedTransparency: boolean
}

/** 折射用 backdrop-filter: url()，只在较新的 Chromium 上可靠；安卓 WebView 109 用模糊档。 */
export const LENS_MIN_CHROMIUM = 120

export function readGlassEnvironment(): GlassEnvironment {
  const match = navigator.userAgent.match(/Chrom(?:e|ium)\/(\d+)/)
  return {
    chromium: match ? Number(match[1]) : 0,
    backdropFilter: CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'),
    reducedTransparency: window.matchMedia('(prefers-reduced-transparency: reduce)').matches,
  }
}

export function resolveGlass(effect: GlassEffect, reducedMotion: boolean, environment: GlassEnvironment): GlassLevel {
  if (reducedMotion || !environment.backdropFilter) return 'solid'
  if (effect === 'auto') {
    if (environment.reducedTransparency) return 'solid'
    return environment.chromium >= LENS_MIN_CHROMIUM ? 'lens' : 'blur'
  }
  return effect === 'lens' && environment.chromium < LENS_MIN_CHROMIUM ? 'blur' : effect
}

/** 当前页有视频时，弹层一律用纯色档，不对视频做实时模糊。由弹层底座统一判断。 */
export function isOverVideo(root: ParentNode = document): boolean {
  return Boolean(root.querySelector('[data-room-mode="watch-together"], [data-room-mode="screen-share"]'))
}

/* 折射位移图：按 miuix GlassShader.kt 的法线公式生成（Apache-2.0，改写）。
   参数取 CommonMediumRegular：ior 3、edge 20px、thickness 26.7px、pow 4。同尺寸只算一次。 */
const lensCache = new Map<string, string>()

function lensHost(): SVGElement {
  let host = document.getElementById('mx-lens-defs') as unknown as SVGElement | null
  if (!host) {
    host = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    host.id = 'mx-lens-defs'
    host.setAttribute('aria-hidden', 'true')
    host.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden')
    document.body.append(host)
  }
  return host
}

export function lensFilter(w: number, h: number, r: number): string {
  const key = `${w}x${h}x${Math.round(r)}`
  const cached = lensCache.get(key)
  if (cached) return cached
  const edge = Math.min(20, h / 2), thickness = 80 / 3, power = 4, ior = 3, max = 24
  const smooth5 = (t: number) => { const u = .5 + .5 * t; return 2 * u * u * u * (u * (u * 6 - 15) + 10) - 1 }
  const sdf = (x: number, y: number) => {
    const qx = Math.abs(x - w / 2) - w / 2 + r, qy = Math.abs(y - h / 2) - h / 2 + r
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r
  }
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const context = canvas.getContext('2d')
  if (!context) return 'none'
  const image = context.createImageData(w, h), data = image.data
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + .5, py = y + .5, depth = Math.min(1, -Math.min(0, sdf(px, py)) / edge), i = (y * w + x) * 4
    let dx = 0, dy = 0
    if (depth < .85) {
      const t = Math.sqrt(Math.max(depth, 1e-4)), curve = smooth5(t), shaped = 1 - (1 - curve) ** power, u = .5 + .5 * t
      const slope = power * Math.max(1 - curve, 0) ** (power - 1) * 15 * u * u * (u - 1) ** 2 / t
      const gx = sdf(px + .5, py) - sdf(px - .5, py), gy = sdf(px, py + .5) - sdf(px, py - .5)
      const length = Math.hypot(gx * slope, gy * slope, 1), nz = 1 / length, eta = 1 / ior
      const k = eta * nz - Math.sqrt(1 - eta * eta * (1 - nz * nz))
      const depthPx = (thickness - edge) * 2 + (thickness * 2 - (thickness - edge) * 2) * shaped
      dx = Math.max(-max, Math.min(max, k * gx * slope / length * depthPx))
      dy = Math.max(-max, Math.min(max, k * gy * slope / length * depthPx))
    }
    data[i] = 127.5 + dx / max * 127.5
    data[i + 1] = 127.5 + dy / max * 127.5
    data[i + 2] = 128
    data[i + 3] = 255
  }
  context.putImageData(image, 0, 0)
  const id = `mx-lens-${key}`
  lensHost().insertAdjacentHTML('beforeend', `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="3.2" result="b"/><feImage href="${canvas.toDataURL()}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="m"/><feDisplacementMap in="b" in2="m" scale="${max * 2}" xChannelSelector="R" yChannelSelector="G" result="d"/><feColorMatrix in="d" type="saturate" values="1.35"/></filter>`)
  const value = `url(#${id})`
  lensCache.set(key, value)
  return value
}

/** 折射档下按元素实际尺寸写入 --mx-lens；尺寸或档位变化时更新。 */
export function mountLens(element: HTMLElement): () => void {
  const update = () => {
    if (document.documentElement.dataset.glass !== 'lens') return
    const w = Math.round(element.offsetWidth), h = Math.round(element.offsetHeight)
    if (w <= 8 || h <= 8) return
    const radius = Math.min(h / 2, parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0)
    element.style.setProperty('--mx-lens', lensFilter(w, h, radius))
  }
  const size = new ResizeObserver(update), level = new MutationObserver(update)
  size.observe(element)
  level.observe(document.documentElement, { attributes: true, attributeFilter: ['data-glass'] })
  update()
  return () => { size.disconnect(); level.disconnect() }
}
