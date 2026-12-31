/** 一起看的提示区（标签下方）。房主端的控播申请默认浮在屏幕顶部，有提示区时改排进这里；全屏播放时提示区看不见，置空回到顶部。 */
let host: HTMLElement | null = null
const listeners = new Set<() => void>()
export function setNoticeHost(value: HTMLElement | null) {
  if (host === value) return
  host = value
  for (const listener of listeners) listener()
}
export const noticeHost = () => host
export function watchNoticeHost(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
