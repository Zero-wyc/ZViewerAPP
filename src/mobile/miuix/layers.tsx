import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { consumeOverlayBack, registerOverlayBack } from '@/components/ui/overlayBack'
import { lockBodyScroll } from '@/components/ui/bodyScrollLock'
import { isOverVideo } from './glass'
import { ICONS } from './icons'

const EXIT_MS = 420

/** 弹层底座：进出场、返回键、Esc、滚动锁定、焦点归还，以及压在视频上时统一降为纯色。 */
export function Layer({ open, onClose, children }: { open: boolean; onClose: () => void; children: (solid: string) => ReactNode }) {
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  const [solid, setSolid] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    if (open) { setSolid(isOverVideo() ? ' is-solid' : ''); setMounted(true); return }
    setShown(false)
    const timer = window.setTimeout(() => setMounted(false), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open])
  useLayoutEffect(() => {
    if (!open || !mounted) return
    void root.current?.offsetWidth // 先按关闭状态排版一次，再进场
    setShown(true)
  }, [open, mounted])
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
    const focus = root.current?.querySelector<HTMLElement>('[data-autofocus]') ?? root.current?.querySelector<HTMLElement>('[role]')
    focus?.focus({ preventScroll: true })
    return () => {
      remove()
      unlock()
      document.removeEventListener('keydown', onKeyDown, true)
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [open])
  if (!mounted && !open) return null
  return createPortal(<div ref={root} className="mx-root mx-layer" data-open={shown ? '1' : undefined} style={open ? undefined : { pointerEvents: 'none' }}>{children(solid)}</div>, document.body)
}

export interface PopupItem { key: string; title: string; sub?: string; checked?: boolean; danger?: boolean; disabled?: boolean; onSelect: () => void }

/** 下拉菜单：锚定在行右侧的“当前值”上，空间不够时向上开。 */
export function Popup({ open, anchor, items, onClose }: { open: boolean; anchor: RefObject<HTMLElement | null>; items: PopupItem[]; onClose: () => void }) {
  const place = (panel: HTMLDivElement | null) => {
    const from = anchor.current?.getBoundingClientRect()
    if (!panel || !from || panel.dataset.placed) return
    panel.dataset.placed = '1'
    const width = window.innerWidth, height = window.innerHeight, w = panel.offsetWidth, h = panel.offsetHeight, top = 40, margin = 12
    const left = from.left + from.width / 2 <= width / 2
    const x = Math.max(margin, Math.min(width - w - margin, left ? from.left : from.right - w))
    const below = height - 20 - from.top, up = h > below && from.bottom - top > below
    const y = Math.max(top, Math.min(height - h - 20, up ? from.bottom - h : from.top))
    panel.style.left = `${x}px`
    panel.style.top = `${y}px`
    panel.style.transformOrigin = `${left ? 0 : 100}% ${up ? 100 : 0}%`
  }
  return <Layer open={open} onClose={onClose}>{solid => <>
    <div className="mx-popup-close" onClick={onClose} />
    <div ref={place} className={`mx-glass is-popup mx-popup${solid}`} role="menu" tabIndex={-1}><div className="mx-popup-in">
      {items.map(item => <button key={item.key} type="button" className="mx-item" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        data-danger={item.danger ? '' : undefined} disabled={item.disabled} onClick={() => { onClose(); item.onSelect() }}>
        <span>{item.title}{item.sub && <small>{item.sub}</small>}</span>
        {item.checked && <svg className="mx-ic" viewBox="0 -960 960 960" aria-hidden="true"><path d={ICONS.check} /></svg>}
      </button>)}
    </div></div>
  </>}</Layer>
}

/** 底部弹层：下拉超过 150 或速度超过 800/秒关闭，不够就弹回。 */
export function Sheet({ open, title, onClose, foot, children }: { open: boolean; title: string; onClose: () => void; foot?: ReactNode; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null)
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
  return <Layer open={open} onClose={onClose}>{solid => <>
    <div className="mx-dimmer" onClick={onClose} />
    <section ref={panel} className={`mx-glass is-popup mx-sheet${solid}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <div className="mx-handle" {...grab} />
      <header className="mx-sheet-head" {...grab}>
        <button type="button" className="mx-iconbtn" aria-label="关闭" onClick={onClose}><svg className="mx-ic" viewBox="0 -960 960 960" aria-hidden="true"><path d={ICONS.close} /></svg></button>
        <h2 className="mx-ell">{title}</h2>
      </header>
      <div className="mx-sheet-body">{children}</div>{foot}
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
