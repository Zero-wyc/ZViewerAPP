import type { RadiusPreset } from '@/store/themeStore'
import type { GlassLevel } from './glass'

export const DEFAULT_WALLPAPER = `${import.meta.env.BASE_URL}Nacho3.jpg`

/** 圆角设置整体缩放 miuix 原值；中档等于原值。 */
export const RADIUS_SCALE: Record<RadiusPreset, number> = { none: 0, small: .5, medium: 1, large: 1.375 }
/** 尚未改版的页面仍用这组圆角：标签 / 控件 / 卡片 / 抽屉 */
const RADIUS_LADDER: Record<RadiusPreset, [number, number, number, number]> = {
  none: [0, 0, 0, 0], small: [6, 8, 10, 16], medium: [8, 12, 16, 24], large: [12, 16, 22, 30],
}

export interface LookSettings {
  radius: RadiusPreset
  glassStrength: number
  glassBlur: number
  reducedMotion: boolean
  backgroundMode: 'image' | 'plain'
  backgroundImage: string | null
}

/** 显示哪张背景图；纯色背景返回空。老存档没有 backgroundMode 时按图片处理。 */
export function wallpaperOf(look: Pick<LookSettings, 'backgroundMode' | 'backgroundImage'>): string {
  return look.backgroundMode === 'plain' ? '' : look.backgroundImage || DEFAULT_WALLPAPER
}

/** 写到 <html> 上的属性和变量，弹层在 body 下也能读到。 */
export function lookVariables(look: LookSettings, dark: boolean, glass: GlassLevel) {
  const [chip, control, card, sheet] = RADIUS_LADDER[look.radius] ?? RADIUS_LADDER.medium
  const alpha = Math.max(.2, look.glassStrength), wallpaper = wallpaperOf(look) !== ''
  const blur = look.reducedMotion ? 0 : look.glassBlur
  return {
    attributes: {
      'data-ui': 'miuix',
      'data-mobile-appearance-theme': dark ? 'dark' : 'light',
      'data-mobile-reduced-motion': String(look.reducedMotion),
      'data-glass': glass,
      'data-wallpaper': wallpaper ? '1' : '0',
    },
    styles: {
      '--mx-rk': String(RADIUS_SCALE[look.radius] ?? 1),
      '--mx-blur': `${blur * .45}px`, // miuix-blur BlurEffect.kt 的换算系数
      '--mx-blur-popup': `${blur * 1.35}px`,
      '--mx-card-alpha': String(alpha),
      '--appearance-radius': `${card}px`,
      '--zv-r-chip': `${chip}px`,
      '--zv-r-ctl': `${control}px`,
      '--zv-r-card': `${card}px`,
      '--zv-r-sheet': `${sheet}px`,
      '--appearance-glass': `rgba(${dark ? '36,36,36' : '255,255,255'},${wallpaper ? alpha : 1})`,
      '--appearance-blur': `${Math.min(12, blur)}px`,
      '--appearance-strength': String(alpha),
    },
  }
}
