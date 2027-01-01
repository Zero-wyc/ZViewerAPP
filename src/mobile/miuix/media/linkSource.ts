export type LinkSource = 'bilibili' | 'twitch' | 'mp4'

/** 从输入内容判断片源。只决定走哪条添加流程，链接本身由各片源自己校验。
    twitch：服务端没有开启测试功能时为 false，这时不会识别成 Twitch。 */
export function detectLinkSource(input: string, twitch: boolean): LinkSource {
  const value = input.trim()
  if (!value) return 'bilibili'
  // 分享文案里常夹着链接，所以不要求整段都是网址
  if (/(?:^|[/.@\s】])(?:bilibili\.com|b23\.tv|bili2233\.cn)(?=[:/?#\s]|$)/i.test(value)) return 'bilibili'
  if (/^(?:BV[0-9a-z]{10}|av\d+|ep\d+|ss\d+)(?=$|[?/#\s])/i.test(value)) return 'bilibili'
  if (twitch && /(?:^|[/.])twitch\.tv(?=[:/?#]|$)/i.test(value)) return 'twitch'
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith('/')) return 'mp4'
  if (/\.(?:mp4|mkv|webm|m3u8|mov|flv|avi|ts)(?:[?#]|$)/i.test(value)) return 'mp4'
  return twitch && /^[a-z0-9_]{3,25}$/i.test(value) ? 'twitch' : 'bilibili'
}
