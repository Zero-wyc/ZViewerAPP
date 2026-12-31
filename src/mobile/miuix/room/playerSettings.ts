/** 从播放器外面（弹幕页、片单）打开播放器的设置弹层。 */
export type PlayerSettingsTab = 'subtitle' | 'danmaku'
let open: ((tab: PlayerSettingsTab) => void) | null = null
export const openPlayerSettings = (tab: PlayerSettingsTab) => open?.(tab)
export function onOpenPlayerSettings(handler: (tab: PlayerSettingsTab) => void): () => void {
  open = handler
  return () => { if (open === handler) open = null }
}
