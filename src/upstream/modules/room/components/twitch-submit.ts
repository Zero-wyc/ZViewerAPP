/**
 * Twitch 添加影片（对齐服务端 v5.4.3 的 movie-submit.addTwitchMovie）。
 *
 * - 频道链接/频道名：一步解析入库。未开播也允许添加，开播后点开即可看；
 * - 录播链接（twitch.tv/videos/<id>）：按点播入库，带上游给出的总时长；
 * - 线路默认服务器中转：usher 主清单的 CORS 只回显 https://www.twitch.tv，
 *   WebView 跨域必败。移动端没有 ZViewer CLI，播放时始终经服务器中转；
 *   房主可在影片卡片切到 CLI 线路，供已连接 CLI 的电脑端直连。
 */
import { message } from '@/components/ui/message'
import { resolveTwitchLive } from '@/modules/twitch/api'
import {
  extractTwitchLogin,
  extractTwitchVodId,
  twitchLiveUrl,
  twitchVodUrl,
} from '@/modules/twitch/live'

export interface TwitchMoviePayload {
  url: string
  title: string
  source: 'twitch'
  cover?: string
  format: 'hls'
  duration: number
  serverProxy: true
}

export interface TwitchSubmitContext {
  roomId: string
  input: string
  addMovie: (roomId: string, payload: TwitchMoviePayload) => Promise<unknown>
  setResolveProgress: (text: string) => void
}

/** 返回是否已添加；输入无效时提示并返回 false，解析失败抛错由调用方提示 */
export async function addTwitchMovie(ctx: TwitchSubmitContext): Promise<boolean> {
  const input = ctx.input.trim()
  if (!input) {
    message.warning('请输入 Twitch 频道链接或频道名')
    return false
  }

  const vodId = extractTwitchVodId(input)
  if (vodId) {
    ctx.setResolveProgress('正在解析 Twitch 往期直播...')
    const vod = await resolveTwitchLive(input)
    if (!vod.videoUrl) throw new Error(vod.message || '往期直播解析失败')
    await ctx.addMovie(ctx.roomId, {
      url: vod.resolvedUrl || twitchVodUrl(vodId),
      title: vod.title || `Twitch ${vodId}`,
      source: 'twitch',
      cover: vod.cover || vod.avatar,
      format: 'hls',
      duration: vod.duration ?? 0,
      serverProxy: true,
    })
    return true
  }

  const login = extractTwitchLogin(input)
  if (!login) {
    message.warning('无法识别 Twitch 频道，请检查链接')
    return false
  }
  ctx.setResolveProgress('正在解析 Twitch 直播间...')
  const live = await resolveTwitchLive(input)
  await ctx.addMovie(ctx.roomId, {
    url: live.resolvedUrl || twitchLiveUrl(live.login || login),
    title: live.title || live.displayName || login,
    source: 'twitch',
    cover: live.cover || live.avatar,
    format: 'hls',
    duration: 0,
    serverProxy: true,
  })
  return true
}
