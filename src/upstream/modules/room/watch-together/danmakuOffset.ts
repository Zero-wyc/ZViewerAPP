export interface DanmakuOffsetDraft {
  minutes: string
  seconds: string
}

export function offsetDraftOf(offset: number): DanmakuOffsetDraft {
  const minutes = Math.trunc(offset / 60)
  return { minutes: String(minutes), seconds: String(Math.round(offset - minutes * 60)) }
}

export function isOffsetDraft(value: string): boolean {
  return /^-?\d*$/.test(value)
}

export function normalizeOffsetDraft(draft: DanmakuOffsetDraft): { offset: number; draft: DanmakuOffsetDraft } {
  let minutes = draft.minutes === '' || draft.minutes === '-' ? 0 : Number(draft.minutes)
  let seconds = draft.seconds === '' || draft.seconds === '-' ? 0 : Number(draft.seconds)
  if (!Number.isFinite(minutes)) minutes = 0
  if (!Number.isFinite(seconds)) seconds = 0
  minutes = Math.trunc(minutes)
  seconds = Math.trunc(seconds)
  if (seconds >= 60) {
    minutes += Math.floor(seconds / 60)
    seconds %= 60
  } else if (seconds <= -60) {
    minutes += Math.ceil(seconds / 60)
    seconds %= 60
  }
  minutes = Math.min(999, Math.max(-999, minutes))
  return { offset: minutes * 60 + seconds, draft: { minutes: String(minutes), seconds: String(seconds) } }
}
