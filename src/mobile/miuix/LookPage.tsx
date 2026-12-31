import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RADIUS_PRESETS, useThemeStore, type GlassEffect, type RadiusPreset, type ThemeColorMode } from '@/store/themeStore'
import { readGlassEnvironment, resolveGlass } from './glass'
import { Dialog, useOverlay } from './layers'
import { wallpaperOf } from './look'
import { snack } from './snack'
import { Wallpaper } from './Wallpaper'
import { Card, Page, PickRow, Row, SliderRow, SmallTitle, SwitchRow, type PickOption } from './ui'

const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const THEME_OPTIONS: PickOption<ThemeColorMode>[] = [{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'auto', label: '跟随系统' }]
const GLASS_LABELS: Record<GlassEffect, string> = { auto: '自动', lens: '折射', blur: '模糊', solid: '纯色' }
const GLASS_OPTIONS: PickOption<GlassEffect>[] = [
  { value: 'auto', label: GLASS_LABELS.auto, sub: '按设备自动选择' }, { value: 'lens', label: GLASS_LABELS.lens, sub: '边缘有折射，较耗电' },
  { value: 'blur', label: GLASS_LABELS.blur, sub: '只做模糊' }, { value: 'solid', label: GLASS_LABELS.solid, sub: '不透明，最省电' },
]
const percent = (value: number) => Math.round(value * 100)

/** “外观与背景”：大厅和房间里都以整页形式打开，自带壁纸，不透出下面的内容。 */
export function LookPage({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mounted, setMounted] = useState(open)
  const root = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (open) { setMounted(true); return }
    const timer = window.setTimeout(() => setMounted(false), 500)
    return () => window.clearTimeout(timer)
  }, [open])
  useOverlay(open, onClose, root)
  if (!mounted && !open) return null
  return createPortal(<section ref={root} tabIndex={-1} data-page="" className="mx-root mx-page" data-anim={open ? 'in' : 'out'} role="dialog" aria-modal="true" aria-label="外观与背景">
    <Wallpaper />
    <Page title="外观与背景" back={onClose}><LookSettings /></Page>
  </section>, document.body)
}

function LookSettings() {
  const theme = useThemeStore()
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkError, setLinkError] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  const image = wallpaperOf(theme)
  const environment = readGlassEnvironment()
  const actual = resolveGlass(theme.glassEffect, theme.reducedMotion, environment)
  const pick = (file?: File) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { snack('请选择图片文件'); return }
    if (file.size > MAX_IMAGE_BYTES) { snack('图片不能超过 2 MB'); return }
    const reader = new FileReader()
    reader.onload = () => {
      try { theme.setBackgroundImage(String(reader.result)) } catch { snack('保存图片失败，请选择更小的图片') }
    }
    reader.onerror = () => snack('读取图片失败')
    reader.readAsDataURL(file)
  }
  return <>
    <SmallTitle>显示</SmallTitle>
    <Card>
      <PickRow title="主题模式" value={theme.mode} options={THEME_OPTIONS} onPick={theme.setMode} />
      <PickRow<RadiusPreset> title="圆角" value={theme.radius} options={RADIUS_PRESETS} onPick={theme.setRadius} />
      <SwitchRow title="精简动画" sub="关闭动画、背景模糊和玻璃模糊" checked={theme.reducedMotion} onChange={event => theme.setReducedMotion(event.target.checked)} />
    </Card>
    <SmallTitle>玻璃</SmallTitle>
    <Card>
      <PickRow title="玻璃效果" sub={`用于底栏和弹层${theme.glassEffect === actual ? '' : `，当前为${GLASS_LABELS[actual]}`}`} value={theme.glassEffect} options={GLASS_OPTIONS} onPick={theme.setGlassEffect} />
      <SliderRow title="玻璃模糊" value={theme.glassBlur} min={0} max={40} unit=" px" disabled={actual === 'solid'} onChange={theme.setGlassBlur} />
      <SliderRow title="卡片不透明度" value={percent(theme.glassStrength)} min={20} max={100} unit="%" disabled={!image || theme.reducedMotion} onChange={value => theme.setGlassStrength(value / 100)} />
    </Card>
    <SmallTitle>背景图</SmallTitle>
    <Card>
      {image && <span className="mx-wp-prev" style={{ backgroundImage: `url("${image}")` }} role="img" aria-label="当前背景图" />}
      <Row title="从相册选择" sub="不超过 2 MB" arrow onClick={() => upload.current?.click()} />
      <Row title="使用图片链接" arrow onClick={() => { setLinkError(''); setLinkOpen(true) }} />
      {!image && theme.backgroundImage && <Row title="使用原来的图片" onClick={() => theme.setBackgroundMode('image')} />}
      {image && <Row title="使用纯色背景" onClick={() => theme.setBackgroundMode('plain')} />}
      {(!image || theme.backgroundImage) && <Row title="恢复默认背景" primary onClick={() => { theme.setBackgroundImage(null); snack('已恢复默认背景') }} />}
    </Card>
    {image && <>
      <SmallTitle>背景调整</SmallTitle>
      <Card>
        <SliderRow title="背景模糊" value={theme.backgroundBlur} min={0} max={20} unit=" px" disabled={theme.reducedMotion} onChange={theme.setBackgroundBlur} />
        <SliderRow title="白色遮罩" value={percent(theme.backgroundWhiteOverlay)} min={0} max={100} unit="%" onChange={value => theme.setBackgroundWhiteOverlay(value / 100)} />
        <SliderRow title="黑色遮罩" value={percent(theme.backgroundBlackOverlay)} min={0} max={100} unit="%" onChange={value => theme.setBackgroundBlackOverlay(value / 100)} />
        <SliderRow title="水平位置" value={theme.backgroundPositionX} min={-100} max={100} unit="%" onChange={theme.setBackgroundPositionX} />
        <SliderRow title="垂直位置" value={theme.backgroundPositionY} min={-100} max={100} unit="%" onChange={theme.setBackgroundPositionY} />
        <SliderRow title="缩放" value={percent(theme.backgroundScale)} min={50} max={200} unit="%" onChange={value => theme.setBackgroundScale(value / 100)} />
        <SliderRow title="旋转" value={theme.backgroundRotate} min={0} max={360} unit="°" onChange={theme.setBackgroundRotate} />
      </Card>
    </>}
    <input ref={upload} type="file" accept="image/*" hidden onChange={event => { pick(event.target.files?.[0]); event.target.value = '' }} />
    <Dialog open={linkOpen} title="图片链接" ok="应用" error={linkError} onClose={() => setLinkOpen(false)}
      field={{ label: '图片链接', type: 'url', placeholder: 'https://example.com/a.jpg', value: theme.backgroundImage?.startsWith('data:') ? '' : theme.backgroundImage ?? '' }}
      onOk={value => {
        if (!/^https?:\/\//i.test(value.trim())) { setLinkError('请输入 http 或 https 图片链接'); return false }
        theme.setBackgroundImage(value.trim())
      }} />
  </>
}
