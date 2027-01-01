export const SUBTITLE_SAFE_EDGE_PERCENT = 2

/** Keep glyphs and shadows inside the video picture instead of clipping them. */
export function clampSubtitlePercent(
  value: number,
  edge = SUBTITLE_SAFE_EDGE_PERCENT
): number {
  const safeEdge = Math.min(25, Math.max(0, edge))
  const numeric = Number.isFinite(value) ? value : 50
  return Math.min(100 - safeEdge, Math.max(safeEdge, numeric))
}

export function resolveSubtitlePosition(line: number, shiftY = 0): number {
  return clampSubtitlePercent(line + shiftY)
}
