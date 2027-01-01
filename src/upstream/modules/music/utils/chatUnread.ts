/** 一起听房间聊天的未读计数规则。只统计他人消息，打开聊天时立即清零。 */
export function nextMusicChatUnread(
  current: number,
  incomingUsername: string | undefined,
  selfUsername: string | undefined,
  chatOpen: boolean,
): number {
  if (chatOpen) return 0
  if (!incomingUsername || incomingUsername === selfUsername) return current
  return Math.min(100, Math.max(0, current) + 1)
}

export function formatMusicChatUnread(count: number): string | undefined {
  if (count <= 0) return undefined
  return count > 99 ? '99+' : String(count)
}
