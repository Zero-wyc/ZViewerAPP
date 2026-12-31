import type { CSSProperties } from 'react'
import { useThemeStore } from '@/store/themeStore'
import { wallpaperOf } from './look'

/** 背景图：模糊 → 主题底色 → 黑白遮罩。纯色背景时不渲染。 */
export function Wallpaper() {
  const theme = useThemeStore()
  const image = wallpaperOf(theme)
  if (!image) return null
  return <div className="mx-wall" aria-hidden="true" style={{
    '--wp-blur': `${theme.reducedMotion ? 0 : theme.backgroundBlur}px`,
    '--wp-x': `${theme.backgroundPositionX / 2}%`, '--wp-y': `${theme.backgroundPositionY / 2}%`,
    '--wp-s': theme.backgroundScale, '--wp-r': `${theme.backgroundRotate}deg`,
    '--wp-w': theme.backgroundWhiteOverlay, '--wp-k': theme.backgroundBlackOverlay,
  } as CSSProperties}>
    <i style={{ backgroundImage: `url("${image}")`, opacity: theme.backgroundOpacity }} /><b /><u /><s />
  </div>
}
