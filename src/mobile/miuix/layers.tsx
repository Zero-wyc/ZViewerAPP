import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { consumeOverlayBack, registerOverlayBack } from '@/components/ui/overlayBack'
import { lockBodyScroll } from '@/components/ui/bodyScrollLock'
import { usePortalHost } from '@/lib/portal-host'
import { isOverVideo } from './glass'
import { ICONS } from './icons'
import { addPanel } from './openPanels'
import { placePopup } from './placement'

const EXIT_MS = 420
const POPUP_MARGIN = 12, POPUP_MAX_HEIGHT = 416, POPUP_MIN_WIDTH = 200, POPUP_MAX_WIDTH = 288, POPUP_CONTENT_WIDTH = 420

/** 打开期间接管返回键和 Esc、锁住底层滚动、移入焦点；关闭后全部归还。叠了几层时只关最上面一层。 */
export function useOverlay(open: boolean, onClose: () => void, root: RefObject<HTMLElement | null>) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement as HTMLElement | null
    const remove = registerOverlayBack(() => close.current())
    const unlock = lockBodyScroll()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopImmediatePropagation()
      consumeOverlayBack()
    }
    document.addEventListener('keydown', onKeyDown, true)
    const node = root.current
    const removePanel = addPanel(node?.matches('[role]') ? node : node?.querySelector<HTMLElement>('[role]') ?? null)
    if (node?.contains(document.activeElement)) return release // 内容里的输入框已经自动获得焦点
    const focus = node?.querySelector<HTMLElement>('[data-autofocus]') ?? (node?.matches('[role]') ? node : node?.querySelector<HTMLElement>('[role]'))
    focus?.focus({ preventScroll: true })
    return release
    function release() {
      remove()
      removePanel()
      unlock()
      document.removeEventListener('keydown', onKeyDown, true)
      if (opener?.isConnected && !root.current?.contains(opener)) opener.focus({ preventScroll: true })
    }
  }, [open])
}

/** 弹层的材质：压在视频上时用纯色档。下拉、底部弹层、对话框和上游的 Modal 都从这里取，各自不再判断。 */
export function useLayerSolid(open: boolean): string {
  const [solid, setSolid] = useState('')
  useLayoutEffect(() => {
    if (!open) return
    const update = () => setSolid(isOverVideo() ? ' is-solid' : '')
    update()
    // 弹层开着时也可能切换房间模式（房间抽屉里就能切），要跟着变
    const mode = new MutationObserver(update)
    mode.observe(document.body, { attributes: true, attributeFilter: ['data-room-mode'], subtree: true })
    return () => mode.disconnect()
  }, [open])
  return solid
}

/** 弹层底座：进出场、返回键、Esc、滚动锁定、焦点归还，以及压在视频上时统一降为纯色。
    退场时保留关闭前的内容，文字和高度不会在收起途中变化。 */
export function Layer({ open, onClose, children }: { open: boolean; onClose: () => void; children: (solid: string) => ReactNode }) {
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  const solid = useLayerSolid(open)
  const host = usePortalHost() // 系统全屏时只显示全屏元素里的内容，弹层要跟着挂进去
  const root = useRef<HTMLDivElement>(null)
  const view = useRef(children)
  if (open) view.current = children
  useLayoutEffect(() => {
    if (open) { setMounted(true); return }
    setShown(false)
    const timer = window.setTimeout(() => setMounted(false), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open])
  useLayoutEffect(() => {
    if (!open || !mounted) return
    void root.current?.offsetWidth // 先按关闭状态排版一次，再进场
    setShown(true)
  }, [open, mounted])
  useOverlay(open, onClose, root)
  if (!mounted && !open) return null
  return createPortal(<div ref={root} className="mx-root mx-layer" data-portal-menu="" data-open={shown ? '1' : undefined} style={open ? undefined : { pointerEvents: 'none' }}
    onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>{view.current(solid)}</div>, host ?? document.body) // 点击会沿 React 树冒泡，不能触发弹层所在那一行的点击
}

export interface PopupItem { key: string; title: string; sub?: string; checked?: boolean; danger?: boolean; disabled?: boolean; onSelect: () => void }

/** 下拉菜单：锚定在行右侧的“当前值”上，空间不够时向上开。
    fit：field 至少与锚点同宽，用于整行的选择框；content 按最长的选项加宽，用于很长的名称。 */
export function Popup({ open, anchor, items, fit, onClose }: { open: boolean; anchor: RefObject<HTMLElement | null>; items: PopupItem[]; fit?: 'field' | 'content'; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  // 每次打开都重新定位，包括退场途中再次打开；旋转屏幕或键盘收起后跟着移动
  useLayoutEffect(() => {
    if (!open) return
    const view = window.visualViewport // 有的平台键盘弹出、收起只改变可视区域，不触发窗口的 resize
    const place = () => {
      const node = panel.current, from = anchor.current?.getBoundingClientRect()
      if (!node?.parentElement || !from) return
      const safe = getComputedStyle(node.parentElement), inset = (value: string) => (parseFloat(value) || 0) + POPUP_MARGIN // .mx-layer 的内边距就是安全区
      const area = { left: inset(safe.paddingLeft), right: window.innerWidth - inset(safe.paddingRight), top: (view?.offsetTop ?? 0) + inset(safe.paddingTop), bottom: (view ? view.offsetTop + view.height : window.innerHeight) - inset(safe.paddingBottom) }
      if (fit) {
        const room = area.right - area.left, own = Math.min(room, Math.max(POPUP_MIN_WIDTH, from.width))
        node.style.minWidth = `${own}px`
        node.style.maxWidth = `${fit === 'content' ? Math.min(room, Math.max(own, POPUP_CONTENT_WIDTH)) : Math.max(own, Math.min(room, POPUP_MAX_WIDTH))}px`
      }
      node.style.maxHeight = `${Math.min(POPUP_MAX_HEIGHT, area.bottom - area.top)}px`
      const { x, y, origin } = placePopup(from, node.offsetWidth, node.offsetHeight, area)
      node.style.left = `${x}px`
      node.style.top = `${y}px`
      node.style.transformOrigin = origin
    }
    place()
    // 选项很多时直接看到当前选中的一项
    const list = panel.current?.firstElementChild as HTMLElement | null, current = list?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (list && current) list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2
    window.addEventListener('resize', place)
    view?.addEventListener('resize', place)
    view?.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('resize', place)
      view?.removeEventListener('resize', place)
      view?.removeEventListener('scroll', place)
    }
  }, [open, items.length])
  return <Layer open={open} onClose={onClose}>{solid => <>
    <div className="mx-popup-close" onClick={onClose} />
    <div ref={panel} className={`mx-glass is-popup mx-popup${solid}`} role="menu" tabIndex={-1}><div className="mx-popup-in">
      {items.map(item => <button key={item.key} type="button" className="mx-item" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        data-danger={item.danger ? '' : undefined} disabled={item.disabled} onClick={() => { onClose(); item.onSelect() }}>
        <span>{item.title}{item.sub && <small>{item.sub}</small>}</span>
        {item.checked && <svg className="mx-ic" viewBox="0 -960 960 960" aria-hidden="true"><path d={ICONS.check} /></svg>}
      </button>)}
    </div></div>
  </>}</Layer>
}

/** 底部弹层：下拉超过 150 或速度超过 800/秒关闭，不够就弹回。 */
export function Sheet({ open, title, onClose, onBack, height, page = title, className = '', top, bodyRef, onBodyScroll, foot, children }: {
  open: boolean; title: string; onClose: () => void; foot?: ReactNode; children: ReactNode
  /** 有上一级时，左边是返回，右边是关闭；返回键也先回上一级 */
  onBack?: () => void
  /** 固定高度，如播放设置要露出上面的视频 */
  height?: string
  /** 同一个弹层里换页时的标识，变化后回到顶部；默认用标题 */
  page?: string
  className?: string
  /** 标题下面、不随内容滚动的部分，如搜索框 */
  top?: ReactNode
  /** 需要记住滚动位置的页面用 */
  bodyRef?: (node: HTMLDivElement | null) => void
  onBodyScroll?: (top: number) => void
}) {
  const panel = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement | null>(null)
  const outerRef = useRef(bodyRef)
  outerRef.current = bodyRef
  // 引用不变，否则每次渲染都会重新绑定，打断正在进行的滚动
  const bindBody = useCallback((node: HTMLDivElement | null) => { body.current = node; outerRef.current?.(node) }, [])
  const shownPage = useRef(page)
  useLayoutEffect(() => {
    if (shownPage.current !== page && body.current) body.current.scrollTop = 0
    shownPage.current = page
  }, [page])
  const drag = useRef<{ id: number; startY: number; lastY: number; time: number; speed: number } | null>(null)
  const grab = {
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (event.button !== 0 || (event.target as Element).closest('button')) return
      drag.current = { id: event.pointerId, startY: event.clientY, lastY: event.clientY, time: event.timeStamp, speed: 0 }
      event.currentTarget.setPointerCapture(event.pointerId)
      if (panel.current) panel.current.dataset.drag = '1'
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      const state = drag.current
      if (!state || state.id !== event.pointerId || !panel.current) return
      const distance = event.clientY - state.startY
      state.speed = (event.clientY - state.lastY) / Math.max(1, event.timeStamp - state.time) * 1000
      state.lastY = event.clientY
      state.time = event.timeStamp
      panel.current.style.transform = `translateY(${distance < 0 ? distance * .1 : distance}px)`
    },
    onPointerUp(event: React.PointerEvent<HTMLElement>) { release(event, false) },
    onPointerCancel(event: React.PointerEvent<HTMLElement>) { release(event, true) },
  }
  const release = (event: React.PointerEvent<HTMLElement>, cancelled: boolean) => {
    const state = drag.current
    if (!state || state.id !== event.pointerId || !panel.current) return
    drag.current = null
    const distance = event.clientY - state.startY, speed = event.timeStamp - state.time > 60 ? 0 : state.speed
    delete panel.current.dataset.drag
    panel.current.style.transform = ''
    if (!cancelled && (distance > 150 || speed > 800)) onClose()
  }
  return <Layer open={open} onClose={onBack ?? onClose}>{solid => <>
    <div className="mx-dimmer" onClick={onClose} />
    <section ref={panel} className={`mx-glass is-popup mx-sheet ${className}${solid}`} style={height ? { height } : undefined} data-tall={height ? '' : undefined} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <div className="mx-handle" {...grab} />
      <header className="mx-sheet-head" {...grab}>
        {onBack && <button type="button" className="mx-iconbtn" aria-label="返回上一级" onClick={onBack}><svg className="mx-ic" viewBox="0 -960 960 960" aria-hidden="true"><path d={ICONS.arrow_back} /></svg></button>}
        <h2 className="mx-ell">{title}</h2>
        <button type="button" className="mx-iconbtn mx-sheet-close" aria-label="关闭" onClick={onClose}><svg className="mx-ic" viewBox="0 -960 960 960" aria-hidden="true"><path d={ICONS.close} /></svg></button>
      </header>
      {top}
      <div ref={bindBody} className="mx-sheet-body" onScroll={onBodyScroll && (event => { if (event.target === event.currentTarget) onBodyScroll(event.currentTarget.scrollTop) })}>{children}</div>{foot}
    </section>
  </>}</Layer>
}

export interface DialogProps {
  open: boolean
  title: string
  text?: string
  ok: string
  danger?: boolean
  field?: { label: string; type?: string; value?: string; placeholder?: string }
  error?: string
  /** 返回 false 时不关闭 */
  onOk: (value: string) => unknown
  onClose: () => void
}

export function Dialog({ open, title, text, ok, danger, field, error, onOk, onClose }: DialogProps) {
  const input = useRef<HTMLInputElement>(null)
  const run = () => {
    const result = onOk(input.current?.value ?? '')
    if (result !== false) onClose()
    return result
  }
  return <Layer open={open} onClose={onClose}>{solid => <>
    <div className="mx-dimmer" onClick={onClose} />
    <form className={`mx-glass is-popup mx-dialog${solid}`} role="alertdialog" aria-modal="true" aria-label={title} tabIndex={-1}
      onSubmit={event => { event.preventDefault(); void run() }}>
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {field && <div className="mx-field"><input ref={input} data-autofocus aria-label={field.label} type={field.type ?? 'text'} placeholder={field.placeholder ?? field.label} defaultValue={field.value} autoCapitalize="none" spellCheck={false} /></div>}
      {error && <p className="mx-st-bad" role="alert">{error}</p>}
      <div className="mx-actions">
        <button type="button" className="mx-btn" onClick={onClose}>取消</button>
        <button type="button" className={`mx-btn ${danger ? 'is-danger' : 'is-primary'}`} onClick={run}>{ok}</button>
      </div>
    </form>
  </>}</Layer>
}
