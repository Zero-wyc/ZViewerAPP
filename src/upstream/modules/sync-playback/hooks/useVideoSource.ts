import { resolveViewerMovieSource } from '@/modules/room/watch-together/movie-source-resolver'
import { getApiUrl, refreshAccessToken } from '@/lib/api'
import { isAccessTokenExpired } from '@/lib/authTransport'
import { isPlaybackSessionCurrent } from '../playbackIdentity'
import { buildProxyUrl, resolveProxyUrl } from '@/modules/player/services/url-proxy'
import { isServerApiUrl } from '@/modules/player/services/hls-proxy'
import { logicalConnectionUrl } from '../../../../platform/connectionTransport'
/**
 * 视频源管理 Hook（v2 重写）：负责将 WatchTogetherState 中的视频源应用到
 * <video> 元素，包括 MSE DASH 合并、音频同步、以及组件挂载时的源恢复。
 *
 * 底层使用 player 模块的 usePlayerSource 进行引擎选择与 attach。
 * 本 Hook 在其之上扩展：
 * 1. WatchTogetherState → PlayerSource 字段映射
 * 2. 组件挂载时的源恢复（依赖 roomStore，仅观众端或无待加载影片时执行）
 * 3. seek 到未缓冲区域时的 MSE seek / 失败重载
 *
 * Android 的 B站观众按本机账号和设备独立解析，其余平台保留原有偏好逻辑。
 * restoredRef 保证每个挂载周期只恢复一次源，避免与 handleLoad / handleState 重复加载。
 *
 * 房主端在挂载时若 roomStore 中存在 currentMovieId，跳过恢复 effect，
 * 交由 useWatchTogether.loadMovie 重新解析 B站 并加载最新地址，
 * 避免两个 effect 并发调用 applySourceToVideo 导致 MSE 互相 abort。
 */
import { useCallback, useEffect, useRef } from 'react'
import type { RefObject, MutableRefObject } from 'react'
import { useRoomStore } from '@/store/roomStore'
import { message } from '@/components/ui/message'
import { usePlayerSource } from '@/modules/player'
import type { PlayerSource } from '@/modules/player'
import { waitForMetadata } from '@/modules/player/utils'
import { wasUserPaused } from '@/modules/player/services/pause-intent'
import { getBilibiliParseOptions } from '@/modules/bilibili/parseOptions'
import { buildCliProxyUrl } from '@/modules/bilibili/cliApi'
import {
  getPlaybackCliProxyUrl,
  resolveBilibiliOnline,
  getEffectivePreferMp4,
} from '@/modules/room/watch-together/movie-source-resolver'
import { isCliProxyUrl } from '@/modules/player/services/url-proxy'
import type { WatchTogetherState } from '../types'
import type { ResolvedSource } from '@/modules/bilibili/types'
import { safePlay } from '../safePlay'
import { executeSeek } from '../services'
import { normalizePlaybackRate } from '../services/playback-rate'
import type { SeekToResult } from '../services'
import { getEmbeddedProxyStatus, isEmbeddedBilibiliHost, startEmbeddedProxy, subscribeEmbeddedProxy } from '../../../../platform/bilibiliProxy'
import { getBilibiliLiveProxyUrl } from '../../../../platform/bilibiliResolvePreference'
import { fallbackNativeQuality, getNativeQualityPolicy, getQualitySelectionRevision, recordNativeQuality, restoreNativeQuality, type NativeQualityPolicy } from '@/modules/bilibili/nativeQualityPolicy'
import { hasFreshBilibiliSource } from '@/modules/bilibili/sourceValidity'
import { awaitAbortable } from '@/modules/player/utils/abortable'

interface ViewerLocalOverride {
  movieId: number
  resolved: ResolvedSource
}
interface NativeRecoverySnapshot { time: number; playing: boolean }

// 只有房间基准倍速适合跨源保留。video 的瞬时值可能是观众追赶速度或加载时重置的 1。
export function getRoomPlaybackRate(isLive = false): number {
  if (isLive) return 1
  const rate = normalizePlaybackRate(useRoomStore.getState().watchTogether.playbackRate)
  return Number.isFinite(rate) && rate > 0 ? rate : 1
}

export function restoreRoomPlaybackRate(video: HTMLVideoElement, isLive = false): number {
  const rate = getRoomPlaybackRate(isLive)
  if (video.playbackRate !== rate) video.playbackRate = rate
  return rate
}

/**
 * 确保观众端按本地解析偏好获得独立的 B站 源。
 *
 * 当房主广播的源格式/地址与观众本地偏好不一致时（例如房主使用 CLI DASH，
 * 而观众默认 MP4），观众端按自己的偏好重新解析，避免被迫使用房主的 CLI 代理
 * 或被切换到自己不期望的格式。
 *
 * 房主启用 CLI 时广播 hostCliEnabled=true。CLI 是各客户端独立的本地代理，
 * 观众无法使用房主的 CLI，因此收到此标记时强制走 MP4（即使观众本地偏好 DASH），
 * 避免观众被迫走服务器 DASH 消耗带宽。
 *
 * 若本地偏好与房主一致且房主源不是本地 CLI 代理地址，则返回 null，直接使用房主源。
 * 本地已启用 CLI 时同样会按 DASH 偏好解析并覆盖。
 */
async function ensureViewerLocalOverride(
  state: WatchTogetherState,
  forceRefresh = false
): Promise<ViewerLocalOverride | null> {
  if (state.isLive === true) return null
  // Playback state can arrive before current-movie and the REST movie list.
  // Native viewers must resolve with their own account, never attach the host's loopback URL.
  if (!state.isLive && isEmbeddedBilibiliHost() && state.sourceType === 'bilibili' && state.sourceUrl) {
    const roomId = useRoomStore.getState().roomId
    const initialMovieId = useRoomStore.getState().currentMovieId
    await startEmbeddedProxy()
    const deadline = Date.now() + 12000
    while (!useRoomStore.getState().movies.some(movie => movie.id === useRoomStore.getState().currentMovieId && (state.cid == null || movie.cid === state.cid))) {
      if (useRoomStore.getState().roomId !== roomId || (initialMovieId !== null && useRoomStore.getState().currentMovieId !== initialMovieId)) throw new DOMException('Source changed', 'AbortError')
      if (Date.now() >= deadline) throw new Error('当前影片信息尚未加载，请重载视频')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (useRoomStore.getState().roomId !== roomId || (initialMovieId !== null && useRoomStore.getState().currentMovieId !== initialMovieId)) throw new DOMException('Source changed', 'AbortError')
  }
  const storeState = useRoomStore.getState()
  const movieId = storeState.currentMovieId
  if (movieId == null || state.sourceType !== 'bilibili' || !state.sourceUrl) {
    return null
  }
  const movie = storeState.movies.find((m) => m.id === movieId)
  if (!movie?.url || (!movie.cid && !isEmbeddedBilibiliHost())) {
    return null
  }

  if (movie.cliOnly === true && !getPlaybackCliProxyUrl()) {
    storeState.setViewerCliRequiredMovieId(movieId)
    storeState.setViewerCliResolvedSource(null)
    return null
  }
  storeState.setViewerCliRequiredMovieId(null)
  const sessionVersion = getEmbeddedProxyStatus().sessionVersion
  const server = getApiUrl()
  const selectionRevision = getQualitySelectionRevision(movieId)
  const isCurrent = () => {
    const current = useRoomStore.getState()
    const currentMovie = current.movies.find(item => item.id === movieId)
    return getApiUrl() === server && current.roomId === storeState.roomId &&
      current.roomSessionRevision === storeState.roomSessionRevision &&
      current.currentMovieId === movieId && currentMovie?.cid === movie.cid &&
      currentMovie?.url === movie.url &&
      getEmbeddedProxyStatus().sessionVersion === sessionVersion &&
      getQualitySelectionRevision(movieId) === selectionRevision
  }
  const effectivePreferMp4 = getEffectivePreferMp4(movieId)
  const hostIsMp4 = state.format === 'mp4'
  const existing = storeState.viewerCliResolvedSource
  const existingIsMp4 = existing?.resolved.format === 'mp4'

  // 房主启用了 CLI（hostCliEnabled=true）但观众本地未开启 CLI 时，
  // 强制观众走 MP4：CLI 仅为房主本地高画质代理，观众无法使用。
  const viewerCliEnabled = getBilibiliParseOptions(movieId).cliEnabled
  const forceViewerMp4 = !!state.hostCliEnabled && !viewerCliEnabled
  const adjustedPreferMp4 = forceViewerMp4 || effectivePreferMp4

  // 本地偏好与房主一致且房主源不是 CLI 代理地址：直接使用房主广播源
  if (movie.cliOnly !== true && !isEmbeddedBilibiliHost() && adjustedPreferMp4 === hostIsMp4 && !isCliProxyUrl(state.sourceUrl)) {
    if (existing?.movieId === movieId) {
      storeState.setViewerCliResolvedSource(null)
    }
    return null
  }

  // 已有匹配的本地覆盖时直接复用，避免重复解析
  if (!forceRefresh && existing?.movieId === movieId && existing.sessionVersion === sessionVersion && existing.resolved.cid === movie.cid && (state.cid == null || existing.resolved.cid === state.cid) && existingIsMp4 === adjustedPreferMp4 && hasFreshBilibiliSource(existing.resolved)) {
    return existing
  }

  // 按本地偏好独立解析（服务器解析默认以房间房主 Cookie 身份执行，
  // 见 resolveBilibiliOnline 的 useHostCookie 说明）
  try {
    const resolved = await resolveBilibiliOnline(movie, undefined, {
      preferMp4: adjustedPreferMp4,
      forceRefresh,
      // 多 P 视频：切 P 只更新 movie.cid/currentPage，url 不变，
      // 必须显式传 page 才能解析到当前分 P（否则固定解析第 1 P）
      page: movie.currentPage,
    })
    if (!isCurrent()) throw new DOMException('Stale source', 'AbortError')
    const resolvedSource: ResolvedSource = {
      epId: resolved.epId, seasonId: resolved.seasonId, seasonTitle: resolved.seasonTitle, preview: resolved.preview,
      videoUrl: resolved.sourceUrl,
      audioUrl: resolved.audioUrl,
      videoCodec: resolved.videoCodec,
      audioCodec: resolved.audioCodec,
      duration: resolved.duration,
      format: resolved.format ?? 'mp4',
      cid: resolved.cid,
      currentQn: resolved.currentQn,
      acceptQuality: resolved.acceptQuality,
      title: movie.title,
    }
    const override: ViewerLocalOverride = {
      movieId: movie.id,
      resolved: resolvedSource,
    }
    storeState.setViewerCliResolvedSource(override)
    return override
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    if (!isCurrent()) throw new DOMException('Stale source', 'AbortError')
    if (movie.cliOnly === true) { storeState.setViewerCliResolvedSource(null); storeState.setViewerCliRequiredMovieId(movieId); return null }
    if (isEmbeddedBilibiliHost()) throw err
    console.error('[useVideoSource] 观众本地解析失败:', err)
    // 失败后清除旧覆盖，回退到房主源（可能无法播放，由上层提示）
    if (existing?.movieId === movieId) {
      storeState.setViewerCliResolvedSource(null)
    }
    return null
  }
}

/**
 * 将观众本地覆盖源合并进房主广播状态（CLI 清晰度覆盖与本地偏好独立解析共用）。
 */
function withViewerOverride(
  state: WatchTogetherState,
  resolved: ResolvedSource
): WatchTogetherState {
  return {
    ...state,
    sourceUrl: resolved.videoUrl,
    audioUrl: resolved.audioUrl,
    format: resolved.format,
    videoCodec: resolved.videoCodec,
    audioCodec: resolved.audioCodec,
    epId: resolved.epId, seasonId: resolved.seasonId, seasonTitle: resolved.seasonTitle, preview: resolved.preview,
    duration: resolved.duration ?? state.duration,
    cid: resolved.cid ?? state.cid,
    currentQn: resolved.currentQn,
    acceptQuality: resolved.acceptQuality ?? state.acceptQuality,
  }
}

export interface UseVideoSourceOptions {
  videoRef: RefObject<HTMLVideoElement>
  suppressEventsRef: MutableRefObject<boolean>
  watchTogether: WatchTogetherState
  /** 房主标识 ref。用于在挂载恢复 effect 中跳过房主，由 loadMovie 全权处理加载，
   *  避免恢复 effect 与 loadMovie 并发调用 applySourceToVideo 导致 MSE attach 互相 abort。 */
  isHostRef: MutableRefObject<boolean>
  onNativeRecoveryComplete?: () => void
}

export interface UseVideoSourceReturn {
  applySourceToVideo: (
    video: HTMLVideoElement,
    state: WatchTogetherState,
    startTime?: number,
    blobs?: { videoBlob: Blob; audioBlob: Blob }
  ) => Promise<void>
  cleanupMedia: () => void
  restoredRef: MutableRefObject<boolean>
  /** seek 到目标时间（MSE 流不重建 MediaSource，普通流返回 success=false） */
  seekTo: (video: HTMLVideoElement, targetTime: number) => Promise<SeekToResult>
  /** 重载视频源（重载按钮用）：从当前播放位置附近重新 attach */
  reloadVideo: (video: HTMLVideoElement) => Promise<void>
  recoverNativePlayback: (error: Error) => Promise<void>
}

function recoveryDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve() }, milliseconds)
    if (signal.aborted) aborted()
    else signal.addEventListener('abort', aborted, { once: true })
  })
}

function waitForNativeProgress(video: HTMLVideoElement, startTime: number, shouldPlay: () => boolean, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearInterval(timer)
      signal.removeEventListener('abort', aborted)
      if (error) reject(error)
      else resolve()
    }
    const aborted = () => finish(signal.reason)
    const check = () => {
      if (!shouldPlay()) { finish(); return }
      if (video.error) { finish(new Error('恢复后媒体仍不可播放')); return }
      if (!video.paused && video.readyState >= 2 && video.currentTime > startTime + 0.05) finish()
    }
    const timer = setInterval(check, 250)
    if (signal.aborted) aborted()
    else { signal.addEventListener('abort', aborted, { once: true }); check() }
  })
}

/**
 * WatchTogetherState → PlayerSource 字段映射。
 * PlayerSource 是引擎 attach 所需的最小字段集，从 WatchTogetherState 中抽取。
 *
 * 可选传入 blobs（缓冲模式）：从 IndexedDB 读取的本地 Blob 数据，
 * dash.js 会用 blob URL 加载，跳过服务器代理。
 */
async function toPlayerSource(
  state: WatchTogetherState,
  startTime?: number,
  blobs?: { videoBlob: Blob; audioBlob: Blob }
): Promise<PlayerSource> {
  const source: PlayerSource = {
    url: state.sourceUrl,
    audioUrl: state.audioUrl,
    format: state.format,
    videoCodec: state.videoCodec,
    audioCodec: state.audioCodec,
    headers: state.headers,
    // 影片级浏览器播放引擎开关（添加影片时设置），是 shouldUsePlaysVideo
    // 的唯一门控（原生失败不回退管线）
    playsvideoEnabled: state.playsvideoEnabled,
    // 挂载直链模式：直连失败不回退服务器代理，直接提示错误
    noProxyFallback: state.noProxyFallback,
    // 传入后端权威时长：B站 fMP4 流的 mvhd.duration 为 0，
    // MSE 引擎需用此值显式设置 mediaSource.duration
    duration: state.duration,
    // 直播源：FLV 引擎据此启用 isLive（延迟追赶 / 断线重连 / 缓冲清理）
    isLive: state.isLive === true,
    // 直播线路：直链时浏览器直接拉 CDN（失败由 FLV 引擎回退代理）。
    // Twitch 往期直播的 CLI 线路也带 liveDirect（服务端 v5.4.3），下面统一按本机能力校正
    liveDirect: state.liveDirect === true && (state.isLive === true || state.sourceType === 'twitch'),
  }
  // 直播中断提示：FLV 引擎内部会按指数退避重连，重连耗尽后必须让用户
  // 知道「不是卡了」——否则画面停住却没有进度条可看，只能干等。
  // 重载按钮（或重新播放该影片）会重新取流，主播换流地址后即可恢复。
  if (state.isLive === true) {
    source.flvRuntimeEvents = {
      onStreamEnd: () => message.info("直播已结束"),
      onExhausted: () =>
        message.warning("直播流连接中断，点「重载」可重新连接"),
    }
  }
  if (!state.isLive && startTime !== undefined && startTime > 0) {
    source.startTime = startTime
  }
  if (blobs) {
    source.videoBlob = blobs.videoBlob
    source.audioBlob = blobs.audioBlob
  }

  const movieId = useRoomStore.getState().currentMovieId
  let cliProxyActive = false
  // CLI 本地高画质代理：各客户端独立启用，不经房主广播。
  // 房主广播原始 B站 CDN URL；观众/房主各自在 attach 前决定是否走自己的 CLI 代理。
  // cliOnly（仅允许CLI模式）影片强制包装——即使本机偏好未开 CLI，
  // 媒体流也必须经本机 CLI（观众无 CLI 时已被 ensureViewerLocalOverride 拦截）。
  if (!state.isLive && state.sourceType === 'bilibili' && movieId != null) {
    const movie = useRoomStore.getState().movies.find((m) => m.id === movieId)
    const { cliEnabled } = getBilibiliParseOptions(movieId)
    const cliOnly = movie?.cliOnly === true
    const proxyUrl = cliEnabled || cliOnly
      ? getPlaybackCliProxyUrl()
      : null
    if (cliOnly && !proxyUrl) throw new Error('本机代理不可用，请登录 B 站后重试')
    if (cliOnly) source.noProxyFallback = true
    if (proxyUrl) {
      cliProxyActive = true
      source.url = buildCliProxyUrl(proxyUrl, state.sourceUrl)
      if (source.audioUrl) {
        source.audioUrl = buildCliProxyUrl(proxyUrl, source.audioUrl)
      }
    }
  }
  if (source.liveDirect === true) {
    // 内置代理只认 B站 直播 FLV；Twitch 的 CLI 线路需要 ZViewer CLI 的清单改写，
    // 移动端没有，与 B站 HLS 一样退回服务器中转
    const localLiveUrl = state.isLive !== true || state.sourceType !== 'bilibili' || state.format === 'hls'
      ? null
      : await getBilibiliLiveProxyUrl(state.sourceUrl)
    if (localLiveUrl) {
      source.url = localLiveUrl
      source.liveProxyFallbackUrl = buildProxyUrl(state.sourceUrl)
    } else {
      // The local CLI handles Bilibili live Referer and long-lived streaming;
      // HLS relative segments and missing local agents use server relay instead.
      source.liveDirect = false
    }
  }
  if (!state.isLive && isEmbeddedBilibiliHost() && state.sourceType === 'bilibili' && cliProxyActive) source.attachTimeoutMs = 30000
  return source
}

/** 播放状态快照：reloadVideo 前保存，attach 完成后恢复 */
interface PlaybackSnapshot {
  currentTime: number
  volume: number
  muted: boolean
  paused: boolean
}

function takeSnapshot(video: HTMLVideoElement): PlaybackSnapshot {
  return {
    currentTime: video.currentTime,
    volume: video.volume,
    muted: video.muted,
    paused: video.paused,
  }
}

/** attach 完成后恢复播放状态（倍速 / 音量 / 静音 / 进度 / 播放暂停） */
async function restoreSnapshot(
  video: HTMLVideoElement,
  snapshot: PlaybackSnapshot,
  isCurrent: () => boolean
): Promise<void> {
  // 等待 metadata 加载完成后再恢复 currentTime，否则 seek 会被浏览器丢弃
  if (!video.isConnected) return
  await waitForMetadata(video)
  if (!video.isConnected || !isCurrent()) return

  restoreRoomPlaybackRate(video)
  if (video.volume !== snapshot.volume) {
    video.volume = snapshot.volume
  }
  if (video.muted !== snapshot.muted) {
    video.muted = snapshot.muted
  }
  if (snapshot.currentTime > 0) {
    try {
      video.currentTime = snapshot.currentTime
    } catch {
      /* ignore */
    }
  }
  if (!snapshot.paused && !wasUserPaused(video)) {
    void safePlay(video)
  } else if (!video.paused) {
    video.pause()
  }
}

export function useVideoSource({
  videoRef,
  suppressEventsRef,
  watchTogether,
  isHostRef,
  onNativeRecoveryComplete,
}: UseVideoSourceOptions): UseVideoSourceReturn {
  const authRecoveryRef = useRef<(error: Error) => Promise<boolean>>(async () => false)
  const authRecoveryRunning = useRef<Promise<boolean> | null>(null)
  const authRecoveryAttempt = useRef('')
  const nativeRecoveryRef = useRef<(error: Error) => Promise<void>>(async () => {})
  const nativeRecoveryRunning = useRef<Promise<void> | null>(null)
  const nativeRecoveryController = useRef<AbortController | null>(null)
  const nativeRecoveryVideo = useRef<HTMLVideoElement | null>(null)
  const nativeRecoveryKey = useRef('')
  const recoveryCompleteRef = useRef(onNativeRecoveryComplete)
  recoveryCompleteRef.current = onNativeRecoveryComplete
  const nativeAttachmentDepth = useRef(0)
  const nativeRecoveryAttempts = useRef(new Map<string, number>())
  const lastNativeSource = useRef<{ movieId: number; cid?: number; sessionVersion: number; state: WatchTogetherState; policy: NativeQualityPolicy } | null>(null)
  // 播放期错误提示（usePlayerSource 统一判定后回调）：
  // B站源由 useWatchTogether 的 stalled/error 自动重载链路负责，此处过滤
  const handlePlaybackError = useCallback(
    (err: Error) => {
      const state = useRoomStore.getState().watchTogether
      if (state.sourceType === 'bilibili') {
        if (isEmbeddedBilibiliHost() && !suppressEventsRef.current && nativeAttachmentDepth.current === 0) void nativeRecoveryRef.current(err).catch(error => message.error(error.message))
        return
      }
      if (suppressEventsRef.current) return
      void authRecoveryRef.current(err).then(recovered => { if (!recovered) message.error(err.message) }).catch(() => message.error('登录续期失败，请重新登录或重试'))
    },
    [suppressEventsRef]
  )

  const { attachSource, cleanup, seekTo, forceReload } = usePlayerSource({
    videoRef,
    onPlaybackError: handlePlaybackError,
  })
  authRecoveryRef.current = async error => {
    const store = useRoomStore.getState()
    const video = videoRef.current
    const state = store.watchTogether
    if (!video || state.sourceType === 'bilibili') return false
    const server = getApiUrl()
    const routed = resolveProxyUrl(state.sourceUrl, state.headers, state.format, { noProxyFallback: state.noProxyFallback })
    if (!isServerApiUrl(logicalConnectionUrl(routed), logicalConnectionUrl(server))) return false
    // A room/media 403 is a business denial, even when a local JWT hint is old.
    if (/\b403\b/.test(error.message)) return false
    if (!/\b401\b/.test(error.message) && !isAccessTokenExpired()) return false
    if (authRecoveryRunning.current) return authRecoveryRunning.current
    const key = server + '|' + store.roomSessionRevision + '|' + store.currentMovieId + '|' + state.sourceUrl
    if (authRecoveryAttempt.current === key) return false
    authRecoveryAttempt.current = key
    const snapshot = { time: video.currentTime, playing: !video.paused }
    const current = () => getApiUrl() === server && useRoomStore.getState().roomSessionRevision === store.roomSessionRevision &&
      useRoomStore.getState().currentMovieId === store.currentMovieId && useRoomStore.getState().watchTogether.sourceUrl === state.sourceUrl && videoRef.current === video
    const task = (async () => {
      const refreshed = await refreshAccessToken()
      if (!current()) return true
      if (!refreshed) throw new Error('登录验证失败，请检查网络或重新登录')
      const source = await toPlayerSource({ ...state, isPlaying: snapshot.playing }, snapshot.time)
      await forceReload(video, source)
      if (!current()) return true
      video.currentTime = snapshot.time
      restoreRoomPlaybackRate(video, state.isLive)
      if (snapshot.playing) await safePlay(video)
      else video.pause()
      return true
    })()
    authRecoveryRunning.current = task
    try { return await task } finally { authRecoveryRunning.current = null }
  }
  const restoredRef = useRef(false)

  const cleanupMedia = useCallback(() => {
    nativeRecoveryController.current?.abort(new DOMException('Playback replaced', 'AbortError'))
    nativeRecoveryController.current = null
    cleanup()
  }, [cleanup])

  const recoverNative = useCallback(async (error: Error, original?: NativeRecoverySnapshot) => {
    const store = useRoomStore.getState()
    const movie = store.movies.find(item => item.id === store.currentMovieId)
    if (store.watchTogether.isLive || !movie || store.watchTogether.sourceType !== 'bilibili' || store.watchTogether.isPreview || !getBilibiliParseOptions(movie.id).cliEnabled || !getPlaybackCliProxyUrl()) throw error
    const video = videoRef.current
    if (!video) throw error
    const server = getApiUrl()
    const sessionVersion = getEmbeddedProxyStatus().sessionVersion
    const selectionRevision = getQualitySelectionRevision(movie.id)
    const host = isHostRef.current
    const key = `${server}|${store.roomId}|${store.roomSessionRevision}|${sessionVersion}|${movie.id}|${movie.cid}|${selectionRevision}|${host}`
    if (nativeRecoveryRunning.current && nativeRecoveryKey.current === key && nativeRecoveryVideo.current === video && nativeRecoveryController.current && !nativeRecoveryController.current.signal.aborted) return nativeRecoveryRunning.current
    nativeRecoveryController.current?.abort(new DOMException('Playback replaced', 'AbortError'))
    const controller = new AbortController()
    nativeRecoveryController.current = controller
    nativeRecoveryVideo.current = video
    nativeRecoveryKey.current = key
    const stillCurrent = () => {
      const current = useRoomStore.getState()
      return nativeRecoveryController.current === controller && video.isConnected && videoRef.current === video && getApiUrl() === server &&
        current.roomId === store.roomId && current.roomSessionRevision === store.roomSessionRevision &&
        current.currentMovieId === movie.id && current.movies.find(item => item.id === movie.id)?.cid === movie.cid &&
        current.movies.find(item => item.id === movie.id)?.url === movie.url &&
        current.pendingReloadBilibili === store.pendingReloadBilibili && current.pendingViewerSourceReload === store.pendingViewerSourceReload &&
        current.watchTogether.sourceType === 'bilibili' && !current.watchTogether.isLive && !current.watchTogether.isPreview &&
        isHostRef.current === host && getEmbeddedProxyStatus().sessionVersion === sessionVersion &&
        getQualitySelectionRevision(movie.id) === selectionRevision
    }
    const deadline = Date.now() + 60000
    const snapshot = original ?? { time: video.currentTime, playing: store.watchTogether.isPlaying && !wasUserPaused(video) }
    const task = (async () => {
      const cancelStale = () => { if (!stillCurrent()) controller.abort(new DOMException('Playback replaced', 'AbortError')) }
      const unsubscribeStore = useRoomStore.subscribe(cancelStale)
      const unsubscribeProxy = subscribeEmbeddedProxy(cancelStale)
      const timeout = setTimeout(() => controller.abort(new Error('自动恢复超时，请手动重试')), 60000)
      suppressEventsRef.current = true
      try {
        let lastError = error
        let lastQn = getNativeQualityPolicy(movie.id).fallbackQn ?? store.watchTogether.currentQn ?? 80
        while ((nativeRecoveryAttempts.current.get(key) ?? 0) < 4) {
          if (!stillCurrent()) return
          controller.signal.throwIfAborted()
          const attempt = (nativeRecoveryAttempts.current.get(key) ?? 0) + 1
          nativeRecoveryAttempts.current.set(key, attempt)
          if (attempt > 1) {
            await recoveryDelay([0, 0, 2000, 4000, 8000][attempt], controller.signal)
            if (!stillCurrent()) return
            // A manual selection refreshes its URL at the same quality.
            if (getNativeQualityPolicy(movie.id).mode === 'autoMax') {
              fallbackNativeQuality(movie.id, lastQn > 64 ? 64 : lastQn > 32 ? 32 : 16)
            }
          }
          const attemptController = new AbortController()
          const cancelAttempt = () => attemptController.abort(controller.signal.reason)
          controller.signal.addEventListener('abort', cancelAttempt, { once: true })
          const attemptTimeout = setTimeout(() => attemptController.abort(new Error('播放恢复等待超时')), Math.min(30000, Math.max(1, deadline - Date.now())))
          let reloading = false
          try {
            const remaining = deadline - Date.now()
            if (remaining < 1000) throw new Error('自动恢复超时，请手动重试')
            const signal = attemptController.signal
            const resolved = await awaitAbortable(resolveBilibiliOnline(movie, undefined, { forceRefresh: true, timeoutMs: Math.min(remaining, 25000), signal }), signal)
            if (resolved.currentQn) lastQn = resolved.currentQn
            if (!stillCurrent()) return
            signal.throwIfAborted()
            const next = { ...store.watchTogether, sourceUrl: resolved.sourceUrl, audioUrl: resolved.audioUrl, format: resolved.format, videoCodec: resolved.videoCodec, audioCodec: resolved.audioCodec, currentQn: resolved.currentQn, acceptQuality: resolved.acceptQuality, currentTime: snapshot.time, playbackRate: getRoomPlaybackRate(), isPlaying: snapshot.playing, cid: resolved.cid }
            const source = await toPlayerSource(next, snapshot.time)
            source.signal = signal
            source.attachTimeoutMs = Math.max(1, Math.min(25000, deadline - Date.now()))
            reloading = true
            await awaitAbortable(forceReload(video, source), signal)
            if (!stillCurrent()) return
            signal.throwIfAborted()
            video.currentTime = snapshot.time
            restoreRoomPlaybackRate(video)
            const shouldPlay = () => stillCurrent() && snapshot.playing && !wasUserPaused(video)
            if (shouldPlay()) {
              await awaitAbortable(safePlay(video), signal)
              await waitForNativeProgress(video, snapshot.time, shouldPlay, signal)
            }
            if (!stillCurrent()) return
            signal.throwIfAborted()
            if (!shouldPlay()) video.pause()
            const finalState = { ...next, currentTime: video.currentTime, playbackRate: restoreRoomPlaybackRate(video), isPlaying: shouldPlay() && !video.paused }
            if (isHostRef.current) useRoomStore.getState().setWatchTogether(finalState)
            else useRoomStore.getState().setViewerCliResolvedSource({ movieId: movie.id, resolved: { ...resolved, videoUrl: resolved.sourceUrl, format: resolved.format ?? 'dash' } })
            lastNativeSource.current = { movieId: movie.id, cid: movie.cid, sessionVersion, state: finalState, policy: { ...getNativeQualityPolicy(movie.id) } }
            if (resolved.currentQn) recordNativeQuality(movie.id, resolved.currentQn, resolved.acceptQuality ?? [])
            if (isHostRef.current) recoveryCompleteRef.current?.()
            if (getNativeQualityPolicy(movie.id).mode === 'autoMax' && attempt >= 2) message.info(`高画质播放失败，已切换至 ${resolved.acceptQuality?.find(q => q.id === resolved.currentQn)?.label ?? '可用画质'}`)
            return
          } catch (nextError) {
            attemptController.abort(nextError)
            if (!stillCurrent()) return
            if (reloading) cleanup()
            controller.signal.throwIfAborted()
            lastError = nextError instanceof Error ? nextError : new Error(String(nextError))
          } finally {
            clearTimeout(attemptTimeout)
            controller.signal.removeEventListener('abort', cancelAttempt)
          }
        }
        throw lastError
      } catch (failure) {
        if (stillCurrent() && !(failure instanceof DOMException && failure.name === 'AbortError')) throw failure
      } finally {
        clearTimeout(timeout)
        unsubscribeStore()
        unsubscribeProxy()
        suppressEventsRef.current = false
      }
    })()
    nativeRecoveryRunning.current = task
    try { await task } finally {
      if (nativeRecoveryRunning.current === task) {
        nativeRecoveryRunning.current = null
        nativeRecoveryController.current = null
        nativeRecoveryVideo.current = null
      }
    }
  }, [forceReload, cleanup, isHostRef, suppressEventsRef, videoRef])
  nativeRecoveryRef.current = recoverNative

  useEffect(() => () => nativeRecoveryController.current?.abort(new DOMException('Playback unmounted', 'AbortError')), [])

  // Reset the retry budget only after sustained real progress, not metadata or
  // a fulfilled play() promise. Keep the selected fallback quality independent.
  useEffect(() => {
    if (!isEmbeddedBilibiliHost()) return
    let stableSince = 0
    let previousTime = 0
    let previousKey = ''
    const timer = setInterval(() => {
      const video = videoRef.current
      const store = useRoomStore.getState()
      const movie = store.movies.find(item => item.id === store.currentMovieId)
      const key = `${getApiUrl()}|${store.roomId}|${store.roomSessionRevision}|${getEmbeddedProxyStatus().sessionVersion}|${movie?.id}|${movie?.cid}|${movie ? getQualitySelectionRevision(movie.id) : ''}`
      const progressing = video && movie && previousKey === key && store.watchTogether.sourceType === 'bilibili' &&
        !nativeRecoveryRunning.current && !suppressEventsRef.current && !video.paused && !video.seeking &&
        !video.ended && !video.error && !wasUserPaused(video) && video.readyState >= 2 &&
        video.currentTime > previousTime + 0.05 && video.currentTime - previousTime <= Math.max(5, video.playbackRate * 3)
      if (!progressing) stableSince = 0
      else if (!stableSince) stableSince = Date.now()
      else if (Date.now() - stableSince >= 15000) nativeRecoveryAttempts.current.clear()
      previousTime = video?.currentTime ?? 0
      previousKey = key
    }, 1000)
    return () => clearInterval(timer)
  }, [videoRef, suppressEventsRef])

  // ── 观众端生效源解析（唯一入口）────────────────────────
  // 观众端所有 attach/reload 路径必须共用此函数决定实际挂载的源：
  // 优先复用已有本地覆盖（CLI 清晰度覆盖或本地偏好独立解析结果），
  // 无匹配覆盖时按本地偏好独立解析（ensureViewerLocalOverride
  // 内部同样会复用满足格式条件的既有覆盖）。
  //
  // ⚠️ 若仅部分路径应用覆盖（如历史版本中 applySourceToVideo 走覆盖而
  // reloadVideo 直接用广播源），观众端会在「本地覆盖源（MP4→经典引擎）」
  // 与「房主广播源（DASH→dash 引擎）」之间反复切换引擎：每次翻转都是
  // 一次完整重挂，并伴随 dash.js destroy 后监听器残留的崩溃刷屏
  // （PlaybackController 读已置空的 streamInfo → "D is null"）与
  // blob revoke 后的 code 25 噪音。新增观众端挂载路径时必须经过此函数。
  const resolveViewerEffectiveState = useCallback(
    async (state: WatchTogetherState, forceRefresh = false): Promise<WatchTogetherState> => {
      if (state.isLive) {
        useRoomStore.getState().setViewerCliRequiredMovieId(null)
        useRoomStore.getState().setViewerCliResolvedSource(null)
        return state
      }
      if (isHostRef.current || !state.sourceUrl || state.isPreview) return state
      const room = useRoomStore.getState()
      const movie = room.movies.find(m => m.id === room.currentMovieId)
      if (movie && ['cms', 'anime', 'kazumi', 'anich', 'hghub', 'ftp', 'emby', 'jellyfin'].includes(movie.sourceType)) {
        const resolved = await resolveViewerMovieSource(movie, state)
        if (room.roomSessionRevision !== useRoomStore.getState().roomSessionRevision || room.currentMovieId !== useRoomStore.getState().currentMovieId) throw new DOMException('Playback session replaced', 'AbortError')
        return {...state, ...resolved,
          noProxyFallback: state.noProxyFallback ?? resolved.noProxyFallback,
          playsvideoEnabled: state.playsvideoEnabled ?? resolved.playsvideoEnabled}
      }
      const override = await ensureViewerLocalOverride(state, forceRefresh)
      if (override && override.movieId === useRoomStore.getState().currentMovieId) {
        return withViewerOverride(state, override.resolved)
      }
      if (!state.isLive && isEmbeddedBilibiliHost() && state.sourceType === 'bilibili' && isCliProxyUrl(state.sourceUrl)) {
        throw new Error('房主的本地播放地址不可用于当前设备，请重载视频')
      }
      return state
    },
    [isHostRef]
  )

  // 将指定状态中的视频源应用到 video 元素（含 MSE DASH 处理）。
  // 供房主加载、观众同步以及组件重新挂载时恢复使用。
  // 所有源类型（包括 bilibili）统一逻辑：
  //   - DASH / 含 audioUrl：使用 MSE 合并 videoUrl + audioUrl
  //   - 其他格式（如 mp4）：直接设置 video.src
  // 观众端：当本地解析偏好与房主广播源不一致时，按本地偏好独立解析，
  // 避免被迫使用房主的 CLI 代理或被切换为不期望的格式。
  const applySourceToVideo = useCallback(
    async (
      video: HTMLVideoElement,
      state: WatchTogetherState,
      startTime?: number,
      blobs?: { videoBlob: Blob; audioBlob: Blob }
    ) => {
      if (!state.sourceUrl) {
        return
      }

      const context = useRoomStore.getState()
      const effectiveState = await resolveViewerEffectiveState(state)
      if (!isPlaybackSessionCurrent(context, useRoomStore.getState(), state)) return
      if (!video.isConnected) return
      if (useRoomStore.getState().viewerCliRequiredMovieId != null) {
        cleanupMedia()
        return
      }

      const original = { time: startTime ?? video.currentTime ?? effectiveState.currentTime, playing: effectiveState.isPlaying && !wasUserPaused(video) }
      nativeAttachmentDepth.current++
      try {
        await attachSource(video, await toPlayerSource(effectiveState, startTime, blobs))
        const movieId = useRoomStore.getState().currentMovieId
        if (!effectiveState.isLive && isEmbeddedBilibiliHost() && movieId != null && effectiveState.currentQn) recordNativeQuality(movieId, effectiveState.currentQn, effectiveState.acceptQuality ?? [])
        if (!effectiveState.isLive && isEmbeddedBilibiliHost() && movieId != null && effectiveState.sourceType === 'bilibili') lastNativeSource.current = { movieId, cid: useRoomStore.getState().movies.find(movie => movie.id === movieId)?.cid, sessionVersion: getEmbeddedProxyStatus().sessionVersion, state: effectiveState, policy: { ...getNativeQualityPolicy(movieId) } }
      } catch (err) {
        if (!video.isConnected || (err instanceof DOMException && err.name === 'AbortError')) return
        if (effectiveState.isLive || !isEmbeddedBilibiliHost() || effectiveState.sourceType !== 'bilibili' || blobs) throw err
        const store = useRoomStore.getState()
        const previous = lastNativeSource.current
        if (store.currentMovieId != null && getNativeQualityPolicy(store.currentMovieId).mode === 'manual' && previous?.movieId === store.currentMovieId && previous.cid === store.movies.find(movie => movie.id === store.currentMovieId)?.cid && previous.sessionVersion === getEmbeddedProxyStatus().sessionVersion) {
          restoreNativeQuality(store.currentMovieId, previous.policy)
          cleanup()
          await attachSource(video, await toPlayerSource(previous.state, original.time))
          if (!video.isConnected || !isPlaybackSessionCurrent(context, useRoomStore.getState(), state)) return
          video.currentTime = original.time
          restoreRoomPlaybackRate(video)
          if (original.playing && !wasUserPaused(video)) await safePlay(video)
          if (!video.isConnected || !isPlaybackSessionCurrent(context, useRoomStore.getState(), state)) return
          if (previous.state.currentQn) recordNativeQuality(previous.movieId, previous.state.currentQn, previous.state.acceptQuality ?? [])
          if (isHostRef.current) store.setWatchTogether({ ...previous.state, currentTime: original.time, playbackRate: getRoomPlaybackRate(), isPlaying: original.playing })
          else store.setViewerCliResolvedSource({ movieId: previous.movieId, resolved: { videoUrl: previous.state.sourceUrl, audioUrl: previous.state.audioUrl, format: previous.state.format ?? 'dash', currentQn: previous.state.currentQn, acceptQuality: previous.state.acceptQuality, videoCodec: previous.state.videoCodec, audioCodec: previous.state.audioCodec } })
          throw err
        }
        await recoverNative(err instanceof Error ? err : new Error(String(err)), original)
      } finally { nativeAttachmentDepth.current-- }
    },
    [attachSource, cleanup, recoverNative, resolveViewerEffectiveState]
  )

  useEffect(() => {
    let previous = `${getEmbeddedProxyStatus().sessionVersion}:${getEmbeddedProxyStatus().loggedIn}`
    return subscribeEmbeddedProxy(() => {
      const proxy = getEmbeddedProxyStatus()
      const next = `${proxy.sessionVersion}:${proxy.loggedIn}`
      if (previous === next) return
      previous = next
      const store = useRoomStore.getState()
      if (store.watchTogether.sourceType !== 'bilibili' || store.currentMovieId == null) return
      if (getNativeQualityPolicy(store.currentMovieId).mode === 'manual' && proxy.loggedIn) return
      nativeRecoveryAttempts.current.clear()
      store.setViewerCliResolvedSource(null)
      if (isHostRef.current) store.triggerReloadBilibili()
      else store.triggerViewerSourceReload()
    })
  }, [isHostRef])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !isEmbeddedBilibiliHost()) return
    const failed = () => {
      if (!suppressEventsRef.current && nativeAttachmentDepth.current === 0) void nativeRecoveryRef.current(new Error('DASH 流加载或解码失败')).catch(err => message.error(err.message))
    }
    video.addEventListener('zviewer-dash-failure', failed)
    return () => video.removeEventListener('zviewer-dash-failure', failed)
  }, [videoRef, suppressEventsRef])

  // 组件重新挂载（或 videoRef 首次可用）时，从 roomStore 恢复视频源。
  // 通过 restoredRef 保证每个挂载周期只恢复一次，避免与 handleLoad / handleState 重复加载。
  //
  // 房主端：若 roomStore 中存在 currentMovieId，跳过恢复 effect，交由
  // useWatchTogether.loadMovie 重新解析 B站 并加载最新地址。
  // 否则恢复 effect 与 loadMovie 会并发调用 applySourceToVideo，
  // 后者的 resetVideoElement 会 abort 前者的 MSE attach，导致黑屏。
  useEffect(() => {
    const video = videoRef.current
    const storeState = useRoomStore.getState()
    const state = storeState.watchTogether
    if (!video || !state.sourceUrl || restoredRef.current) return

    // 房主有待加载的影片时，让 loadMovie effect 全权处理
    if (isHostRef.current && storeState.currentMovieId) {
      restoredRef.current = true
      return
    }

    restoredRef.current = true
    suppressEventsRef.current = true
    // 传入 state.currentTime 作为 startTime：页面刷新后恢复播放进度时，
    // DASH 引擎从该时间对应的字节偏移开始下载，而非从文件头顺序下载。
    // 否则恢复后需要从头加载到 currentTime 才能播放。
    const startTime = state.currentTime > 0 ? state.currentTime : undefined
    void applySourceToVideo(video, state, startTime)
      .then(() => {
        const current = useRoomStore.getState()
        if (videoRef.current !== video || !isPlaybackSessionCurrent(storeState, current, state) ||
            current.watchTogether.sourceUrl !== state.sourceUrl) {
          suppressEventsRef.current = false
          return
        }
        if (!state.isLive && state.currentTime > 0) {
          video.currentTime = state.currentTime
        }
        restoreRoomPlaybackRate(video, state.isLive)
        // 组件挂载恢复源时同样需要处理自动播放策略；
        // 用户在 attach 期间（MKV 管线可达数秒）按了暂停时不强制起播
        if (state.isPlaying && video.paused && !wasUserPaused(video)) {
          void safePlay(video)
        }
        suppressEventsRef.current = false
      })
      .catch((err: unknown) => {
        // MSE attach 失败时必须释放 suppressEventsRef，否则房主端
        // play/pause/seek/timeupdate 事件全部被吞，无法广播 state 给观众，
        // 导致观众端永久黑屏。
        console.error('[useVideoSource] 恢复视频源失败:', err)
        suppressEventsRef.current = false
        // 向用户展示错误（如不支持的视频格式），避免黑屏无反馈
        message.error(err instanceof Error ? err.message : '视频源加载失败')
      })
  }, [
    watchTogether.sourceUrl,
    applySourceToVideo,
    videoRef,
    suppressEventsRef,
    isHostRef,
  ])

  // 重载视频源：重载按钮调用 + MSE seek 失败时的恢复手段。
  // 从当前播放位置附近重新 attach（MSE 引擎通过 startTime 计算 Range 下载起点），
  // 完成后恢复到原播放位置。用于视频卡死、花屏、缓冲异常等场景的手动恢复。
  // 也用于 MSE seek 失败（video.error）时：创建全新 DASH 引擎实例，
  // 用最新 state URL 重新加载，避免旧实例的 video.error / URL 过期问题。
  const reloadVideo = useCallback(
    async (video: HTMLVideoElement) => {
      // 在重载前快照当前播放状态（避免 attach 异步期间状态变化）
      const snapshot = takeSnapshot(video)

      // 获取最新 state，确保使用最新 URL（避免 URL 过期）
      const state = useRoomStore.getState().watchTogether
      if (!state.sourceUrl) return
      const movieId = useRoomStore.getState().currentMovieId
      if (!state.isLive && isEmbeddedBilibiliHost() && state.sourceType === 'bilibili' && !state.isPreview && movieId != null && getBilibiliParseOptions(movieId).cliEnabled && getPlaybackCliProxyUrl()) {
        nativeRecoveryController.current?.abort(new DOMException('Manual reload', 'AbortError'))
        nativeRecoveryAttempts.current.clear()
        await recoverNative(new Error('正在刷新 B站播放地址'), { time: snapshot.currentTime, playing: !snapshot.paused && !wasUserPaused(video) })
        return
      }

      // 观众端必须与 applySourceToVideo 同源（resolveViewerEffectiveState）：
      // 若此处直接用广播源重挂，seek 失败兜底/手动重载会把本地覆盖源
      // （MP4→经典引擎）替换为房主广播源（DASH→dash 引擎），引发引擎反复翻转
      const context = useRoomStore.getState()
      const isCurrent = () => {
        const current = useRoomStore.getState()
        return videoRef.current === video && isPlaybackSessionCurrent(context, current, state) &&
          current.watchTogether.sourceUrl === state.sourceUrl
      }
      let effectiveState = await resolveViewerEffectiveState(state, true)
      if (!isCurrent()) return
      if (state.isLive && movieId != null) {
        const movie = context.movies.find(m => m.id === movieId)
        if (!movie) return
        const resolved = await resolveBilibiliOnline(movie, undefined, { forceRefresh: true })
        if (!isCurrent()) return
        effectiveState = { ...state, ...resolved }
      }

      suppressEventsRef.current = true
      useRoomStore.getState().setReloadingState(true, snapshot.currentTime)
      try {
        await forceReload(
          video,
          await toPlayerSource(effectiveState, snapshot.currentTime)
        )
        if (!isCurrent()) return
        if (effectiveState.isLive) {
          video.playbackRate = 1
          if (!snapshot.paused && !wasUserPaused(video)) await safePlay(video)
          else video.pause()
        } else await restoreSnapshot(video, snapshot, isCurrent)
      } catch (err) {
        console.error('[useVideoSource] 重载视频源失败:', err)
        message.error(err instanceof Error ? err.message : '视频重载失败')
      } finally {
        suppressEventsRef.current = false
        useRoomStore.getState().setReloadingState(false, null)
      }
    },
    [forceReload, resolveViewerEffectiveState, suppressEventsRef, recoverNative, videoRef]
  )

  // seek 到未缓冲区域时的处理：
  // 当用户回退到 SourceBuffer 中已被清理的位置时，视频会卡死（没有数据可播放）。
  // 调用 executeSeek → 引擎 seekTo（不重建 MediaSource，清空 SourceBuffer + Range 下载）。
  // 仅对 MSE 流（DASH / 含 audioUrl）生效，普通 mp4 直链由浏览器原生处理。
  // MSE seek 失败时（如 video.error），executeSeek 会调用 onSeekFailed → reloadVideo
  // 创建全新 DASH 引擎实例（用最新 state URL）重新加载。
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const isReloadingRef = { current: false }

    const handleSeeking = () => {
      if (suppressEventsRef.current) {
        return
      }

      // 注意：不在此处检查 isReloadingRef——锁占用期间到达的 seek 目标
      // 由 executeSeek 记录为待处理目标，锁释放后接续处理（连续拖拽不丢目标）
      const targetTime = video.currentTime
      const state = useRoomStore.getState().watchTogether

      void executeSeek({
        video,
        targetTime,
        state,
        seekTo,
        suppressEventsRef,
        isReloadingRef,
        onSeekFailed: reloadVideo,
      })
    }

    video.addEventListener('seeking', handleSeeking)
    return () => {
      video.removeEventListener('seeking', handleSeeking)
    }
  }, [videoRef, seekTo, suppressEventsRef, reloadVideo])

  return {
    applySourceToVideo,
    cleanupMedia,
    restoredRef,
    seekTo,
    reloadVideo,
    recoverNativePlayback: recoverNative,
  }
}
