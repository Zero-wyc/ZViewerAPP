import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { usePortalHost } from '@/lib/portal-host'
import { topPanel, watchPanels } from './openPanels'
import { placeSnacks } from './placement'
import { currentSnacks, dismiss, watchSnacks } from './snackStore'
import { Icon } from './ui'

export { snack, snackReady } from './snackStore'
export type { SnackOptions, SnackTone } from './snackStore'

const ICON = { success: ['check_circle_f', 'mx-st-ok'], warning: ['error_f', 'mx-st-warn'], error: ['error_f', 'mx-st-bad'] } as const

/** 不受进出场动画影响的位置 */
function layoutTop(element: HTMLElement): number {
  let top = 0
  for (let node: HTMLElement | null = element; node; node = node.offsetParent as HTMLElement | null) top += node.offsetTop
  return top
}

/** 提示要避开的底部内容（聊天输入条、迷你播放条）。由页面写在容器的 data-snack-avoid 上，值是选择器；没显示时不避让。 */
function avoidedHeight(): number {
  let height = 0
  for (const area of document.querySelectorAll<HTMLElement>('[data-snack-avoid]')) {
    const target = area.querySelector<HTMLElement>(area.dataset.snackAvoid!)
    if (target?.offsetHeight) height = Math.max(height, window.innerHeight - target.getBoundingClientRect().top)
  }
  return height
}

/** 提示的容器，全局只在 MiuixAppearance 里放一个。low：当前页没有底栏，贴近屏幕底边。
    有弹窗或底部弹层时改到上方，不盖住底部按钮，也不挡标题栏；接近满屏的弹层则排在底部按钮上方。 */
export function Snacks({ low = false }: { low?: boolean }) {
  const list = useSyncExternalStore(watchSnacks, currentSnacks)
  const host = usePortalHost()
  const panel = useSyncExternalStore(watchPanels, topPanel)
  const box = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ side?: 'top'; style?: CSSProperties }>({})
  const showing = list.length > 0
  useLayoutEffect(() => {
    if (!showing) return
    const update = () => {
      const node = box.current
      if (!node) return
      let next: typeof place = {}
      if (panel?.isConnected && panel.matches('[data-tall]')) {
        // 接近满屏的弹层，标题下面就是搜索框和当前位置，提示放到底部按钮上方
        const foot = panel.querySelector<HTMLElement>('.md-foot')
        next = foot ? { style: { bottom: foot.offsetHeight + 8 } } : { style: { bottom: 'calc(var(--safe-bottom) + 12px)' } }
      } else if (panel?.isConnected) {
        const header = panel.querySelector<HTMLElement>('.mx-sheet-head, .zv-modal-header, h2') ?? panel
        const y = placeSnacks(layoutTop(panel), layoutTop(header) + header.offsetHeight, node.offsetHeight, parseFloat(getComputedStyle(node).scrollPaddingTop) || 0)
        next = { side: 'top', style: { top: y, bottom: 'auto' } }
      } else {
        const height = avoidedHeight()
        if (height) next = { style: { bottom: height + 12 } }
      }
      setPlace(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    update()
    const timer = window.setInterval(update, 150) // 显示的几秒里，标签、键盘和弹窗高度都可能变
    return () => window.clearInterval(timer)
  }, [showing, list, panel])
  return createPortal(<div ref={box} className="mx-root mx-snacks" style={place.style} data-low={low ? '1' : undefined} data-top={place.side ? '1' : undefined} role="status" aria-live="polite">
    {list.map(entry => <div key={entry.id} className="mx-snack" role={entry.tone === 'error' || entry.tone === 'warning' ? 'alert' : undefined} data-tone={entry.tone}
      data-live={entry.actions.length || entry.closable ? '1' : undefined} data-out={entry.leaving ? '1' : undefined}>
      {entry.tone !== 'info' && <Icon name={ICON[entry.tone][0]} className={ICON[entry.tone][1]} />}
      <span>{entry.text}</span>
      {entry.actions.map((action, index) => <button key={action.label} type="button" data-plain={index ? '' : undefined} onClick={() => { if (dismiss(entry.id)) action.onClick() }}>{action.label}</button>)}
      {entry.closable && <button type="button" className="mx-snack-close" aria-label="关闭提示" onClick={() => dismiss(entry.id)}><Icon name="close" /></button>}
    </div>)}
  </div>, host ?? document.body)
}
