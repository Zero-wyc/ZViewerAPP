export type SnackTone = 'info' | 'success' | 'warning' | 'error'
export interface SnackOptions { tone?: SnackTone; duration?: number; actions?: { label: string; onClick: () => void }[] }
export interface SnackEntry { id: number; text: string; tone: SnackTone; closable: boolean; actions: { label: string; onClick: () => void }[]; leaving: boolean }
let entries: SnackEntry[] = []
let next = 0
const listeners = new Set<() => void>()
const set = (value: SnackEntry[]) => { entries = value; for (const listener of listeners) listener() }
/** 开始收起；已经在收起的返回 false，按钮据此不重复执行。 */
export function dismiss(id: number): boolean {
  if (!entries.some(entry => entry.id === id && !entry.leaving)) return false
  set(entries.map(entry => entry.id === id ? { ...entry, leaving: true } : entry))
  setTimeout(() => set(entries.filter(entry => entry.id !== id)), 220)
  return true
}

/** 短提示，约 3 秒后消失；同时最多两条，等用户选择的提示不会被挤掉。停留较久的带关闭按钮。 */
export function snack(text: string, { tone = 'info', duration = 3000, actions = [] }: SnackOptions = {}) {
  const id = ++next, last = entries[entries.length - 1]
  set([...entries.filter(entry => entry === last || entry.actions.length), { id, text, tone, actions, closable: duration > 5000 && !actions.length, leaving: false }])
  setTimeout(() => dismiss(id), duration)
}

/** 提示容器已经挂载。上游的 message 据此决定用这里显示，还是用它自己的旧样式。 */
export const snackReady = () => listeners.size > 0

export const currentSnacks = () => entries
export function watchSnacks(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
