function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : max))
}

/**
 * 同一行前后两条滚动弹幕的最小间隔，占画面宽度的比例。
 * 显示区域越小隔得越开：100% 为 5%，75% 为 27%，50% 为 49%，25% 为 70%。
 */
export function danmakuGapRatio(displayArea: number): number {
  return 0.05 + 0.87 * (1 - clamp(displayArea, 0.25, 1))
}

export interface DanmakuStage {
  width: number
  height: number
  /** 基准字号一行的高度（px） */
  lineHeight: number
  /** 弹幕穿过画面的时间（秒，视频时间轴） */
  duration: number
}

export type DanmakuLaneMode = 'scroll' | 'top' | 'bottom'

/**
 * 弹幕排队：给时间轴弹幕找一行空位，没有空位就不显示。
 *
 * danmaku.js 在没有空位时会把弹幕叠到已有的行上，区域越小叠得越多。这里用和它相同的
 * 碰撞规则提前判断，所以同屏条数由行数和间隔决定，不再随弹幕总量增长。
 */
export class DanmakuLanes {
  private stage: DanmakuStage = { width: 0, height: 0, lineHeight: 0, duration: 0 }
  private lanes: Record<DanmakuLaneMode, Array<{ time: number; width: number } | undefined>> = { scroll: [], top: [], bottom: [] }

  configure(stage: DanmakuStage): void {
    const prev = this.stage
    if (prev.width === stage.width && prev.height === stage.height && prev.lineHeight === stage.lineHeight && prev.duration === stage.duration) return
    this.stage = stage
    this.reset()
  }

  /** 可用行数。固定弹幕停在画面中间，最多占一半，给滚动弹幕留出位置 */
  count(mode: DanmakuLaneMode): number {
    const { height, lineHeight } = this.stage
    if (!(height > 0) || !(lineHeight > 0)) return 0
    const total = Math.max(1, Math.floor((height - 1) / lineHeight))
    return mode === 'scroll' ? total : Math.max(1, Math.floor(total / 2))
  }

  /** 占一行；大字号占连续几行。width 要包含间隔。返回 false 表示这条不显示 */
  admit(mode: DanmakuLaneMode, time: number, width: number, height = this.stage.lineHeight): boolean {
    const lanes = this.lanes[mode]
    const total = this.count(mode)
    const need = Math.min(total, Math.max(1, Math.ceil(height / this.stage.lineHeight - 0.05)))
    for (let start = 0; total > 0 && start + need <= total; start += 1) {
      let free = true
      for (let i = start; free && i < start + need; i += 1) free = this.isFree(mode, lanes[i], time, width)
      if (!free) continue
      for (let i = start; i < start + need; i += 1) lanes[i] = { time, width }
      return true
    }
    return false
  }

  reset(): void {
    this.lanes = { scroll: [], top: [], bottom: [] }
  }

  private isFree(mode: DanmakuLaneMode, prev: { time: number; width: number } | undefined, time: number, width: number): boolean {
    if (!prev) return true
    const { width: stageWidth, duration } = this.stage
    const elapsed = time - prev.time
    if (elapsed < 0) return false
    if (mode !== 'scroll') return elapsed >= duration
    // 前一条的尾部已完全进入画面
    if ((stageWidth + prev.width) * elapsed / duration < prev.width) return false
    // 后一条更长、走得更快，也要等前一条离开才到左边缘
    return prev.time + duration <= time + duration * stageWidth / (stageWidth + width)
  }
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
