export interface RequestNotificationState {
  deadline(id: string, autoCloseMs: number, now?: number): number | null
  remaining(id: string, now?: number): number
  claim(id: string): boolean
  prune(activeIds: Set<string>): void
}

/** Keeps request lifetime and action ownership independent from the rendered portal. */
export function createRequestNotificationState(): RequestNotificationState {
  const deadlines = new Map<string, number>()
  const claimed = new Set<string>()
  return {
    deadline(id, autoCloseMs, now = Date.now()) {
      if (autoCloseMs <= 0) {
        deadlines.delete(id)
        return null
      }
      const current = deadlines.get(id)
      if (current !== undefined) return current
      const next = now + autoCloseMs
      deadlines.set(id, next)
      return next
    },
    remaining(id, now = Date.now()) {
      const deadline = deadlines.get(id)
      return deadline === undefined ? 0 : Math.max(0, deadline - now)
    },
    claim(id) {
      if (claimed.has(id)) return false
      claimed.add(id)
      return true
    },
    prune(activeIds) {
      for (const id of deadlines.keys()) if (!activeIds.has(id)) deadlines.delete(id)
      for (const id of claimed) if (!activeIds.has(id)) claimed.delete(id)
    },
  }
}
