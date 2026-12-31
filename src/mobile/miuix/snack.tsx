import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

interface SnackEntry { id: number; text: string; leaving: boolean }
let entries: SnackEntry[] = []
let next = 0
const listeners = new Set<() => void>()
const set = (value: SnackEntry[]) => { entries = value; for (const listener of listeners) listener() }

/** 底部短提示，约 3 秒后消失；同时最多两条。 */
export function snack(text: string) {
  const id = ++next
  set([...entries.slice(-1), { id, text, leaving: false }])
  setTimeout(() => set(entries.map(entry => entry.id === id ? { ...entry, leaving: true } : entry)), 3000)
  setTimeout(() => set(entries.filter(entry => entry.id !== id)), 3220)
}

/** 提示的容器，全局只在 MiuixAppearance 里放一个。low：当前页没有底栏，贴近屏幕底边。 */
export function Snacks({ low = false }: { low?: boolean }) {
  const list = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => entries)
  return createPortal(<div className="mx-root mx-snacks" data-low={low ? '1' : undefined} role="status" aria-live="polite">
    {list.map(entry => <div key={entry.id} className="mx-snack" data-out={entry.leaving ? '1' : undefined}><span>{entry.text}</span></div>)}
  </div>, document.body)
}
