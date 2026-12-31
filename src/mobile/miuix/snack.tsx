import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { usePortalHost } from '@/lib/portal-host'
import { Icon } from './ui'

export type SnackTone = 'info' | 'success' | 'warning' | 'error'
export interface SnackOptions { tone?: SnackTone; duration?: number; actions?: { label: string; onClick: () => void }[] }
interface SnackEntry { id: number; text: string; tone: SnackTone; closable: boolean; actions: { label: string; onClick: () => void }[]; leaving: boolean }
let entries: SnackEntry[] = []
let next = 0
const listeners = new Set<() => void>()
const set = (value: SnackEntry[]) => { entries = value; for (const listener of listeners) listener() }
const ICON = { success: ['check_circle_f', 'mx-st-ok'], warning: ['error_f', 'mx-st-warn'], error: ['error_f', 'mx-st-bad'] } as const

function dismiss(id: number) {
  set(entries.map(entry => entry.id === id ? { ...entry, leaving: true } : entry))
  setTimeout(() => set(entries.filter(entry => entry.id !== id)), 220)
}

/** 短提示，约 3 秒后消失；同时最多两条，等用户选择的提示不会被挤掉。停留较久的带关闭按钮。 */
export function snack(text: string, { tone = 'info', duration = 3000, actions = [] }: SnackOptions = {}) {
  const id = ++next, last = entries[entries.length - 1]
  set([...entries.filter(entry => entry === last || entry.actions.length), { id, text, tone, actions, closable: duration > 5000 && !actions.length, leaving: false }])
  setTimeout(() => dismiss(id), duration)
}

/** 提示容器已经挂载。上游的 message 据此决定用这里显示，还是用它自己的旧样式。 */
export const snackReady = () => listeners.size > 0

/** 提示的容器，全局只在 MiuixAppearance 里放一个。low：当前页没有底栏，贴近屏幕底边。
    有弹层打开时改到顶部，不盖住弹层底部的按钮。 */
export function Snacks({ low = false }: { low?: boolean }) {
  const list = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => entries)
  const host = usePortalHost()
  const top = list.length > 0 && Boolean(document.querySelector('.secondary-panel[data-open], .mx-sheet, .mx-dialog'))
  return createPortal(<div className="mx-root mx-snacks" data-low={low ? '1' : undefined} data-top={top ? '1' : undefined} role="status" aria-live="polite">
    {list.map(entry => <div key={entry.id} className="mx-snack" role={entry.tone === 'error' || entry.tone === 'warning' ? 'alert' : undefined} data-tone={entry.tone}
      data-live={entry.actions.length || entry.closable ? '1' : undefined} data-out={entry.leaving ? '1' : undefined}>
      {entry.tone !== 'info' && <Icon name={ICON[entry.tone][0]} className={ICON[entry.tone][1]} />}
      <span>{entry.text}</span>
      {entry.actions.map(action => <button key={action.label} type="button" onClick={() => { dismiss(entry.id); action.onClick() }}>{action.label}</button>)}
      {entry.closable && <button type="button" className="mx-snack-close" aria-label="关闭提示" onClick={() => dismiss(entry.id)}><Icon name="close" /></button>}
    </div>)}
  </div>, host ?? document.body)
}
