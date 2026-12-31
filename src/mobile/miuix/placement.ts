export interface Edges { left: number; right: number; top: number; bottom: number }

/** 下拉菜单的位置：与“当前值”同侧对齐，下方放不下且上方更宽裕时向上开，始终留在可用范围内。 */
export function placePopup(from: Edges, width: number, height: number, area: Edges) {
  const left = from.left + from.right <= area.left + area.right
  const below = area.bottom - from.top, up = height > below && from.bottom - area.top > below
  return {
    x: Math.max(area.left, Math.min(area.right - width, left ? from.left : from.right - width)),
    y: Math.max(area.top, Math.min(area.bottom - height, up ? from.bottom - height : from.top)),
    origin: `${left ? 0 : 100}% ${up ? 100 : 0}%`,
  }
}

/** 有弹窗打开时提示放在哪里：上方有空就放屏幕顶部；弹窗接近满屏时放到它的标题栏下面，不挡标题和关闭按钮。 */
export function placeSnacks(panelTop: number, headerBottom: number, height: number, safeTop: number): number {
  const top = safeTop + 12
  return panelTop >= top + height + 8 ? top : headerBottom + 8
}
