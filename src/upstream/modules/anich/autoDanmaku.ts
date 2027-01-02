/**
 * AniCh 自动弹幕：当前播放的 AniCh 分集自动拉取弹幕并挂成轨道。
 *
 * 后端先拉 AniCh 服务端弹幕，为空时再按分集 playbackParams.sites 聚合第三方
 * （B站/腾讯/弹弹play），这里只需把分集自带的 playbackParams 原样回传。
 */
import { fetchDanmaku } from '@/modules/danmaku/api'
import { useDanmakuStore } from '@/store/danmakuStore'
import type { AnichEpisode } from './types'

/** 本会话自动创建的轨道 id 与所在房间，切集/切影片时只清理这些，不动手动添加的轨道 */
const autoTracks = new Map<string, string | null>()
/** 正在拉取的轨道（带启动时的代际），避免同一集重复请求 */
const inFlight = new Map<string, { token: number; promise: Promise<boolean> }>()
/** 切换代际：切走后丢弃仍在途的自动拉取结果 */
let generation = 0

const hasTrack = (trackId: string) =>
  useDanmakuStore.getState().tracks.some((track) => track.trackId === trackId)

function labelOf(episode: AnichEpisode, fallbackTitle: string): string {
  const raw = episode.playbackParams?.bangumiTitle
  const bangumiTitle = typeof raw === 'string' ? raw.trim() : ''
  if (bangumiTitle && episode.title) return `${bangumiTitle} · ${episode.title}`
  return fallbackTitle || episode.title || bangumiTitle || 'AniCh'
}

async function removeAutoTracks(keepTrackId?: string): Promise<void> {
  for (const [trackId, roomId] of [...autoTracks]) {
    const { roomId: current, removeTrack } = useDanmakuStore.getState()
    if (roomId === current && trackId === keepTrackId) continue
    autoTracks.delete(trackId)
    if (roomId === current && hasTrack(trackId)) await removeTrack(trackId)
  }
}

/** 房主离开房间或被转交身份：作废在途请求，轨道留给房间 */
export function cancelAutoAnichDanmaku(): void {
  generation += 1
}

/** 切到非 AniCh 影片时清理本会话自动挂上的轨道 */
export async function clearAutoAnichDanmaku(): Promise<void> {
  generation += 1
  await removeAutoTracks()
}

/**
 * 为当前播放的 AniCh 分集自动挂弹幕轨道。
 *
 * - 轨道 id 与手动搜索添加一致（anich:<分集 id>），已存在则跳过；
 * - 切集时先清理本会话自动创建的旧轨道；
 * - 被后续切集、换房打断或分集没弹幕时静默放弃，不影响播放。
 *
 * @returns 是否新建了轨道
 */
export function syncAutoAnichDanmaku(
  episode: AnichEpisode,
  fallbackTitle = ''
): Promise<boolean> {
  const trackId = `anich:${episode.id}`
  const pending = inFlight.get(trackId)
  if (pending && pending.token === generation) return pending.promise

  const token = ++generation
  const roomId = useDanmakuStore.getState().roomId
  const stale = () =>
    token !== generation || useDanmakuStore.getState().roomId !== roomId
  const task = (async (): Promise<boolean> => {
    await removeAutoTracks(trackId)
    if (stale() || hasTrack(trackId)) return false
    const items = await fetchDanmaku('anich', {
      id: episode.id,
      title: episode.title,
      episodeNumber: episode.episodeNumber,
      playbackParams: episode.playbackParams ?? {},
    })
    if (stale() || items.length === 0 || hasTrack(trackId)) return false
    await useDanmakuStore
      .getState()
      .addTrack(trackId, labelOf(episode, fallbackTitle), 'anich', items, 0)
    autoTracks.set(trackId, roomId)
    return true
  })()
    .catch((err) => {
      // 自动挂弹幕失败不打断播放；切回该集或重新进房时还能再试
      console.warn('[anich] auto danmaku failed:', err)
      return false
    })
    .finally(() => {
      if (inFlight.get(trackId)?.token === token) inFlight.delete(trackId)
    })
  inFlight.set(trackId, { token, promise: task })
  return task
}
