import { useEffect, useState, type ReactNode } from 'react'
import { Sheet } from '../../../mobile/miuix/layers'

interface SettingsDialogProps {
  title: string
  /** 当前页，变化后滚回顶部 */
  page: string
  onBack?: () => void
  onClose: () => void
  children: ReactNode
}

/** 弹层顶边贴着视频下沿，调弹幕和字幕时能看到效果；全屏时占下方七成。 */
function sheetHeight(stage: Element | null): string {
  const height = window.innerHeight
  const fullscreen = !!document.fullscreenElement || stage?.classList.contains('zart-web-fullscreen')
  const bottom = stage?.getBoundingClientRect().bottom ?? height * 0.3
  const top = fullscreen ? height * 0.3 : Math.min(Math.max(bottom, height * 0.2), height * 0.55)
  return `${Math.round(height - top)}px`
}

/** 播放设置的弹层。横屏时由样式改成右侧面板。收起动画放完才通知外面卸载。 */
export function SettingsDialog({ title, page, onBack, onClose, children }: SettingsDialogProps) {
  const [open, setOpen] = useState(true)
  const [height, setHeight] = useState(() => sheetHeight(document.querySelector('.mobile-room .zart-stage')))
  useEffect(() => {
    const stage = document.querySelector('.mobile-room .zart-stage')
    const update = () => setHeight(sheetHeight(stage))
    const observer = new ResizeObserver(update)
    if (stage) observer.observe(stage)
    window.addEventListener('resize', update)
    document.addEventListener('fullscreenchange', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      document.removeEventListener('fullscreenchange', update)
    }
  }, [])
  useEffect(() => {
    if (open) return
    const timer = setTimeout(onClose, 420)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在收起时计时一次
  }, [open])
  return <Sheet open={open} title={title} page={page} height={height} className="rm-side" onBack={onBack} onClose={() => setOpen(false)}>{children}</Sheet>
}
