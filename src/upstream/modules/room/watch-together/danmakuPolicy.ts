export const DANMAKU_DISPLAY_AREA_MIN = 0.25
export const DANMAKU_DISPLAY_AREA_MAX = 1

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Reduce timeline density when the visible danmaku stage is shortened.
 * A quarter-height stage keeps half of the requested traffic, which leaves
 * enough lanes for the text to remain readable on small displays.
 */
export function resolveDanmakuDensity(input: {
  requestedDensity: number
  displayArea: number
  containerWidth?: number
}): number {
  const requested = clamp(
    Number.isFinite(input.requestedDensity) ? input.requestedDensity : 1,
    0,
    1
  )
  const displayArea = clamp(
    Number.isFinite(input.displayArea) ? input.displayArea : 1,
    DANMAKU_DISPLAY_AREA_MIN,
    DANMAKU_DISPLAY_AREA_MAX
  )
  const widthFactor = input.containerWidth && input.containerWidth > 0
    ? Math.max(0.5, Math.min(1, input.containerWidth / 720))
    : 1
  return requested * Math.sqrt(displayArea) * widthFactor
}

/** Find the first item whose effective timestamp is inside a render window. */
export function findFirstDanmakuIndex<T extends { time: number }>(
  items: readonly T[],
  targetTime: number,
  offset = 0
): number {
  let low = 0
  let high = items.length
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2)
    if (items[middle].time + offset < targetTime) low = middle + 1
    else high = middle
  }
  return low
}

/** Stable sampling prevents density changes from flickering between frames. */
export function shouldRenderDanmaku(
  trackId: string,
  itemId: string,
  density: number
): boolean {
  if (density >= 1) return true
  if (density <= 0) return false
  const key = `${trackId}:${itemId}`
  let hash = 2166136261
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) / 0x100000000 < density
}
