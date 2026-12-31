import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useThemeStore } from '@/store/themeStore'
import { setSystemBarStyle } from '../../platform/playerDisplay'
import { readGlassEnvironment, resolveGlass } from './glass'
import { watchKeyboard } from './keyboard'
import { lookVariables, wallpaperOf } from './look'
import { LookPage } from './LookPage'
import { Snacks } from './snack'
import { Wallpaper } from './Wallpaper'

/** 新界面的最外层：主题属性、壁纸、“外观与背景”页和底部提示。房间里也用它，未改版的页面沿用新配色。 */
export function MiuixAppearance({ children, global = false, room = false }: { children: ReactNode; global?: boolean; room?: boolean }) {
  const theme = useThemeStore()
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const [open, setOpen] = useState(false)
  const environment = useMemo(readGlassEnvironment, [])
  const dark = theme.mode === 'auto' ? systemDark : theme.isDark
  const glass = resolveGlass(theme.glassEffect, theme.reducedMotion, environment)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener('mobile-appearance-open', show)
    return () => window.removeEventListener('mobile-appearance-open', show)
  }, [])
  useEffect(watchKeyboard, [])
  useEffect(() => { if (global) void setSystemBarStyle(dark).catch(() => {}) }, [global, dark])

  const { attributes, styles } = lookVariables(theme, dark, glass)
  const write = () => {
    const root = document.documentElement
    for (const [key, value] of Object.entries(attributes)) root.setAttribute(key, value)
    for (const [key, value] of Object.entries(styles)) root.style.setProperty(key, value)
  }
  // 子组件挂载时会测量尺寸，主题必须先写好，否则文字会从默认深色主题渐变过来
  const written = useRef(false)
  if (!written.current) { written.current = true; write() }
  useLayoutEffect(write, [JSON.stringify(attributes), JSON.stringify(styles)])
  useLayoutEffect(() => () => {
    const root = document.documentElement
    for (const key of Object.keys(attributes)) root.removeAttribute(key)
    for (const key of Object.keys(styles)) root.style.removeProperty(key)
  }, [])

  return <div className={room ? 'app-shell app-shell-room' : 'mx-root mx-screen'} data-appearance={dark ? 'dark' : 'light'} data-reduced-motion={theme.reducedMotion}>
    <Wallpaper />
    {children}
    <LookPage open={open} onClose={() => setOpen(false)} />
    <Snacks low={room || open} />
  </div>
}
