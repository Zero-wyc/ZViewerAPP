/** 当前打开的弹窗和底部弹层，按打开顺序排列。由 useOverlay 登记，开始收起时立即移除；下拉菜单和整页不算。 */
let panels: HTMLElement[] = []
const listeners = new Set<() => void>()
const set = (value: HTMLElement[]) => { panels = value; for (const listener of listeners) listener() }

export function addPanel(panel: HTMLElement | null): () => void {
  if (!panel || panel.matches('[data-page], [role="menu"]')) return () => {}
  set([...panels, panel])
  return () => set(panels.filter(item => item !== panel))
}
export const topPanel = (): HTMLElement | undefined => panels[panels.length - 1]
export function watchPanels(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
