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

/** 字幕占的行数：显式换行 + 1 */
function countLines(text: string): number {
  return (text.trim().match(/<br\s*\/?>|\n/gi)?.length ?? 0) + 1
}

/**
 * 同时出现的字幕（双语、ASS 多层、时间轴重叠）逐条错开，避免叠字。
 *
 * line > 50 的字幕以底边定位、向上避让；其余以顶边定位、向下避让。
 * 每条都和已放好的全部字幕比较，三条以上也不会重新叠回第一条。
 *
 * @param lineHeight 一行字占容器高度的百分比
 */
export function layoutCues<T extends { line?: number; text: string }>(
  cues: readonly T[],
  lineHeight: number
): Array<T & { resolvedLine: number; bottomAligned: boolean }> {
  const placed: Array<{ top: number; bottom: number }> = []
  return [...cues]
    .sort((a, b) => (a.line ?? 100) - (b.line ?? 100))
    .map((cue) => {
      let line = clampSubtitlePercent(cue.line ?? 100)
      const bottomAligned = line > 50
      const height = countLines(cue.text) * lineHeight
      const range = () => bottomAligned
        ? { top: line - height, bottom: line }
        : { top: line, bottom: line + height }
      // 每次让开一条，最多让开已放好的条数
      for (let i = 0; i < placed.length; i += 1) {
        const { top, bottom } = range()
        const hit = placed.find((slot) => top < slot.bottom - 0.01 && bottom > slot.top + 0.01)
        if (!hit) break
        line = clampSubtitlePercent(bottomAligned ? hit.top : hit.bottom)
      }
      placed.push(range())
      return { ...cue, resolvedLine: line, bottomAligned }
    })
}
