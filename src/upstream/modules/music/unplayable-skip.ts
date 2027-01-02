/** 连续跳过的上限：整张歌单都没有权限时不会无休止地换歌 */
export const MAX_CONSECUTIVE_SKIPS = 5

/**
 * 自动切歌切到放不了的歌（无 VIP 权限、无版权、解析失败）时继续下一首。
 * 只认自动切到的那一首：用户自己点的歌放不了，应当停下并提示。
 */
export class UnplayableSkip {
  private key: string | null = null
  private skips = 0

  /** 记录自动切到的曲目；手动切歌传 null */
  advanced(key: string | null): void {
    this.key = key
    if (key === null) this.skips = 0
  }

  /** 有歌曲真正播出来了 */
  played(): void {
    this.skips = 0
  }

  /** advance 切到下一首并返回其 key，没有下一首时返回 null */
  skip(failedKey: string | null, advance: () => string | null): 'skipped' | 'inactive' | 'exhausted' {
    if (failedKey === null || failedKey !== this.key) return 'inactive'
    if (this.skips >= MAX_CONSECUTIVE_SKIPS) {
      this.advanced(null)
      return 'exhausted'
    }
    const skips = this.skips + 1
    const next = advance()
    if (next === null) return 'inactive'
    this.key = next
    this.skips = skips
    return 'skipped'
  }
}
