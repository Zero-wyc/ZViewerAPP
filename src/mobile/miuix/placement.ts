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
