import { useEffect, useLayoutEffect, useRef } from 'react'
import { mountLens } from './glass'
import type { IconName } from './icons'
import { Icon } from './ui'

export interface NavItem<T extends string> { value: T; label: string; icon: IconName }

interface Spring { x: number; v: number; to: number; damping: number; speed: number }
const spring = (x: number): Spring => ({ x, v: 0, to: x, damping: 1, speed: 40 })
function aim(target: Spring, to: number, damping: number, response: number) {
  target.to = to
  target.damping = damping
  target.speed = 2 * Math.PI / response
}
function step(target: Spring, dt: number): boolean {
  const h = dt / 4
  for (let i = 0; i < 4; i++) {
    target.v += (-2 * target.damping * target.speed * target.v - target.speed * target.speed * (target.x - target.to)) * h
    target.x += target.v * h
  }
  return Math.abs(target.x - target.to) > .1 || Math.abs(target.v) > 2
}

/** 指示块左右两边各一根弹簧，移动时被拉长；按住可以拖动。参数来自 miuix GlassMotion.kt。 */
function mountIndicator(nav: HTMLElement, onSelect: (index: number) => void) {
  const indicator = nav.querySelector<HTMLElement>('.mx-nav-ind')!
  const buttons = [...nav.querySelectorAll<HTMLElement>('button')]
  let current = 0, frame = 0, last = 0, dragged = false
  let left = spring(0), right = spring(0)
  let drag: { x: number; id: number; active: boolean } | null = null
  const span = (index: number) => [buttons[index].offsetLeft - 5, buttons[index].offsetLeft + buttons[index].offsetWidth + 5]
  const put = () => {
    indicator.style.transform = `translateX(${left.x}px)`
    indicator.style.width = `${Math.max(20, right.x - left.x)}px`
  }
  const run = (time: number) => {
    const dt = Math.min(.032, last ? (time - last) / 1000 : .016)
    last = time
    const a = step(left, dt), b = step(right, dt)
    if (a || b) frame = requestAnimationFrame(run)
    else { frame = 0; last = 0; left.x = left.to; right.x = right.to }
    put()
  }
  const kick = () => { if (!frame) { last = 0; frame = requestAnimationFrame(run) } }
  const place = () => {
    const [l, r] = span(current)
    left = spring(l)
    right = spring(r)
    put()
  }
  const select = (index: number, animate: boolean) => {
    const forward = index > current, [l, r] = span(index)
    current = index
    if (!animate || document.documentElement.dataset.mobileReducedMotion === 'true') { place(); return }
    if (forward) { aim(right, r, .7, .4); aim(left, l, .75, .5) } else { aim(left, l, .7, .4); aim(right, r, .75, .5) }
    kick()
  }
  const nearest = (x: number) => buttons.reduce((best, button, index) => {
    const distance = (item: HTMLElement) => Math.abs(item.offsetLeft + item.offsetWidth / 2 - x)
    return distance(button) < distance(buttons[best]) ? index : best
  }, 0)
  const down = (event: PointerEvent) => {
    drag = { x: event.clientX, id: event.pointerId, active: false }
    if ((event.target as Element).closest('button') === buttons[current]) nav.dataset.press = '1'
  }
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    if (!drag.active && Math.abs(event.clientX - drag.x) > 6) {
      drag.active = true
      nav.dataset.press = '1'
      try { nav.setPointerCapture(event.pointerId) } catch { /* 指针已经结束 */ }
    }
    if (!drag.active) return
    const half = (buttons[0].offsetWidth + 10) / 2
    const x = Math.max(3 + half, Math.min(nav.offsetWidth - 3 - half, event.clientX - nav.getBoundingClientRect().left))
    aim(left, x - half, 1, .15)
    aim(right, x + half, 1, .15)
    kick()
  }
  const up = (event: PointerEvent) => {
    const state = drag
    if (!state || event.pointerId !== state.id) return
    drag = null
    delete nav.dataset.press
    if (!state.active) return
    dragged = true
    window.setTimeout(() => { dragged = false }, 50)
    const index = event.type === 'pointercancel' ? current : nearest(event.clientX - nav.getBoundingClientRect().left)
    if (index === current) select(current, true)
    else onSelect(index)
  }
  const click = (event: MouseEvent) => { if (dragged) { event.preventDefault(); event.stopPropagation() } }
  nav.addEventListener('pointerdown', down)
  nav.addEventListener('pointermove', move)
  nav.addEventListener('pointerup', up)
  nav.addEventListener('pointercancel', up)
  nav.addEventListener('click', click, true)
  const size = new ResizeObserver(() => { if (!frame && !drag) place() })
  size.observe(nav)
  return {
    select,
    dispose() {
      cancelAnimationFrame(frame)
      size.disconnect()
      nav.removeEventListener('pointerdown', down)
      nav.removeEventListener('pointermove', move)
      nav.removeEventListener('pointerup', up)
      nav.removeEventListener('pointercancel', up)
      nav.removeEventListener('click', click, true)
    },
  }
}

export function NavBar<T extends string>({ items, value, onChange }: { items: NavItem<T>[]; value: T; onChange: (value: T) => void }) {
  const nav = useRef<HTMLElement>(null)
  const control = useRef<ReturnType<typeof mountIndicator> | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  const index = Math.max(0, items.findIndex(item => item.value === value))
  useLayoutEffect(() => {
    if (!nav.current) return
    const mounted = mountIndicator(nav.current, next => change.current(items[next].value))
    control.current = mounted
    return () => { control.current = null; mounted.dispose() }
  }, [])
  const first = useRef(true)
  useLayoutEffect(() => {
    control.current?.select(index, !first.current)
    first.current = false
  }, [index])
  useEffect(() => nav.current ? mountLens(nav.current) : undefined, [])
  return <nav ref={nav} className="mx-glass mx-nav" data-lens="" aria-label="主导航">
    <span className="mx-nav-ind" aria-hidden="true" />
    {items.map(item => <button key={item.value} type="button" data-tab={item.value} aria-current={item.value === value ? 'page' : undefined} onClick={() => onChange(item.value)}>
      <Icon name={item.icon} /><span>{item.label}</span>
    </button>)}
  </nav>
}

/** 底栏右侧的圆形按钮。hidden 时仍占位，底栏不移动。 */
export function NavAction({ icon, label, dim, hidden, onClick }: { icon: IconName; label: string; dim?: boolean; hidden?: boolean; onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => button.current ? mountLens(button.current) : undefined, [])
  return <button ref={button} type="button" className="mx-glass mx-navact" data-lens="" aria-label={label} aria-disabled={dim || undefined}
    style={hidden ? { visibility: 'hidden' } : undefined} onClick={onClick}><Icon name={icon} /></button>
}
