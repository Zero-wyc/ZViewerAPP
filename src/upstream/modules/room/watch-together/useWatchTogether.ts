import { getApiUrl, getLogicalApiUrl } from '@/lib/api'
import { crawlerAwarePlaybackKey, createCrawlerMovieWriter, needsCrawlerRefresh, resolveCrawlerSelection } from '@/modules/crawler/playback'
import { useAuthStore } from '@/store/authStore'
import type { PreviewPlayRequest } from '@/store/roomStore'
import { createAutoContinueHandler } from './autoContinue'
import { useEffect, useRef, useCallback, useState } from 'react'
import { formatDuration } from '@/lib/utils'
import {
  ROOM_MEDIA_TEARDOWN_EVENT,
  type RoomMediaTeardownDetail,
} from '@/lib/mediaTeardown'
import { useShallow } from 'zustand/react/shallow'
import { useSocket } from '@/hooks/useSocket'
import { message } from '@/components/ui/message'
import {
  useRoomStore,
  type WatchTogetherState,
  type MovieDto,
  type CrawlerSourceMeta,
  type Movie,
  mapDtoToMovie,
} from '@/store/roomStore'
import { type QualityOption } from './resolveSource'
import { useBilibiliQuality } from '@/modules/bilibili/useBilibiliQuality'
import { isEmbeddedBilibiliHost } from '../../../../platform/bilibiliProxy'
import { getBilibiliParseOptions } from '@/modules/bilibili/parseOptions'
import { extractLiveRoomId } from '@/modules/bilibili/live'
import {
  useHostSync,
  useViewerSync,
  useTrackSync,
  useVideoSource,
  SOCKET_EVENT,
  safePlay,
  seekToResumeTime,
} from '@/modules/sync-playback'
import { getRoomPlaybackRate, restoreRoomPlaybackRate } from '@/modules/sync-playback/hooks/useVideoSource'
import { normalizePlaybackRate } from '@/modules/sync-playback/services/playback-rate'
import { wasUserPaused } from '@/modules/player/services/pause-intent'
import { isBilibiliUrlExpiring } from '@/modules/playback-memory/services/url-expiry'
import { attachNativeStallRecovery } from '@/modules/sync-playback/services/native-stall-recovery'
import {
  createSuppressRef,
  resetSuppression,
} from '@/modules/sync-playback/suppression'
import { type MediaFormat } from '@/lib/mediaFormat'
import {
  resolveMovieSource,
  resolveBilibiliOnline,
  getEffectivePreferMp4,
  getPlaybackCliProxyUrl,
  type ResolvedMovieSource,
} from './movie-source-resolver'
import type { ResolvedSource } from '@/modules/bilibili/types'
import {
  fetchBlobsForBufferMode,
  DownloadError,
  UrlExpiredError,
  DownloadAbortedError,
} from '@/modules/player/services/buffer-mode'

export type SourceType =
  'url' | 'webdav' | 'ftp' | 'openlist' | 'smb' | 'bilibili' | string

export type { QualityOption }

interface UseWatchTogetherOptions {
  roomId: string
  isHost: boolean
  videoRef: React.RefObject<HTMLVideoElement>
  /**
   * 房主刷新/重连恢复时由后端返回的最近一次播放状态。
   * 提供时，loadMovie 加载完成后若 currentMovieId 与之匹配，
   * 则将 currentTime 设置为 initialPlayback.currentTime 并按刷新前的播放意图续播或暂停（服务端 v5.4.5）。
   */
  initialPlayback?: {
    currentTime: number
    isPlaying: boolean
    playbackRate: number
    duration?: number
    sourceUrl?: string
    sourceType?: string
    audioUrl?: string
    format?: MediaFormat
    videoCodec?: string
    audioCodec?: string
    cid?: number
    currentQn?: number
    acceptQuality?: QualityOption[]
    currentMovieId?: number
    headers?: Record<string, string>
    updatedAt: number
  } | null
}

/**
 * 一起看聚合 Hook：组合 useVideoSource（视频源管理）与 useSyncPlayback（同步核心），
 * 并保留 B站 清晰度切换、影片列表/当前影片同步、pendingQualityChange 消费等业务逻辑。
 *
 * v2 重构：影片 → 播放源的解析决策抽取到 movie-source-resolver.ts，
 * loadMovie 只保留编排（状态构建 / attach / 恢复进度 / 失败回退）。
 *
 * 对外导出签名与重构前完全一致，WatchTogetherPanel.tsx 无需修改。
 */
export function useWatchTogether({
  roomId,
  isHost,
  videoRef,
  initialPlayback,
}: UseWatchTogetherOptions) {
  const { socket } = useSocket()
  // 使用 useShallow 做浅比较，避免无 selector 订阅整个 store 导致任何字段变化都触发重渲染。
  // 特别是无害字段（viewers/isReloading 等）变化不应触发本 hook 重执行。
  const {
    watchTogether,
    setWatchTogether,
    movies,
    movieSettingsOperations,
    currentMovieId,
    setMovies,
    setCurrentMovieId,
    fetchMovies,
    pendingQualityChange,
    setPendingQualityChange,
    pendingPreviewPlay,
    setPendingPreviewPlay,
    pendingReloadBilibili,
    pendingViewerSourceReload,
    setBufferProgress,
  } = useRoomStore(
    useShallow((s) => ({
      watchTogether: s.watchTogether,
      setWatchTogether: s.setWatchTogether,
      movies: s.movies,
      movieSettingsOperations: s.movieSettingsOperations,
      currentMovieId: s.currentMovieId,
      setMovies: s.setMovies,
      setCurrentMovieId: s.setCurrentMovieId,
      fetchMovies: s.fetchMovies,
      pendingQualityChange: s.pendingQualityChange,
      setPendingQualityChange: s.setPendingQualityChange,
      pendingPreviewPlay: s.pendingPreviewPlay,
      setPendingPreviewPlay: s.setPendingPreviewPlay,
      pendingReloadBilibili: s.pendingReloadBilibili,
      pendingViewerSourceReload: s.pendingViewerSourceReload,
      setBufferProgress: s.setBufferProgress,
    }))
  )
  const runtimeUser = useAuthStore(state => state.user)
  const runtimeOwner = useRoomStore(state => state.roomOwnerUserId)
  const runtimeSession = useRoomStore(state => state.roomSessionRevision)
  const canEditRuntime = !!runtimeUser && (runtimeUser.role === 'root' || String(runtimeUser.id) === String(runtimeOwner))
  const isHostRef = useRef(isHost)
  // 事件抑制采用计数式实现：多个异步流程（attach/恢复/seek/缓冲下载）重叠时，
  // 任一流程完成只释放自己的一次抑制，不再误伤其他进行中的流程
  // （旧单布尔实现存在"先完成者提前释放抑制窗口"导致事件泄漏广播的问题）。
  // useState 惰性初始化持有：initializer 仅首渲染执行一次，引用跨渲染稳定
  // （直接调用 createSuppressRef() 会每次渲染创建全新对象，count 归零），
  // 且不在渲染期间读写 ref（react-hooks v6 refs 规则）。
  const [suppressEventsRef] = useState(createSuppressRef)
  const lastLoadedMovieRef = useRef<{ id: number; url: string; key?: string } | null>(null)
  const lastSuccessfulMovieRef = useRef<{ id: number; key: string; state: WatchTogetherState } | null>(null)
  // 房主刷新恢复：用于在 loadMovie 完成后应用 initialPlayback.currentTime 并按原播放意图续播
  // 通过 ref 暂存，避免修改 effect 依赖导致 loadMovie 重新触发
  // 采用 latest ref pattern：每次渲染同步，确保 loadMovie 内部读到最新值
  const initialPlaybackRef = useRef(initialPlayback)
  useEffect(() => {
    initialPlaybackRef.current = initialPlayback
  }, [initialPlayback])
  const appliedPlaybackRef = useRef(false)
  const seededRecoveryRateRef = useRef(false)

  // B站 视频解析进度：用于在播放器上显示后台解析过程
  const [isResolving, setIsResolving] = useState(false)

  /** 下载取消器：切换影片时主动取消未完成下载 */
  const downloadAbortRef = useRef<AbortController | null>(null)
  /** 同步当前缓冲模式 key，供观众端 attach 后清理标记 */
  const bufferedKeyRef = useRef<string | null>(null)

  // reloadBilibili 并发重入保护：手动点击重载与 stalled/error 自动重载可能重叠，
  // 若上一次解析尚未结束又发起新请求，会导致 suppressEventsRef 状态错乱
  // （先结束的 finally 把 suppressEventsRef 重置为 false，但后结束的仍在解析中）
  // 以及重复 UI 闪烁。ref 标记确保同一时刻只有一个 reloadBilibili 在执行。
  const isReloadingBilibiliRef = useRef(false)
  // reloadBilibili 执行期间收到的新请求不丢弃：记录后由 finally 补跑一次，
  // 保证用户在解析期间切换 codec/CDN/CLI 偏好的最后一次也能生效。
  const pendingBilibiliRerunRef = useRef<{
    options?: { preferMp4?: boolean }
  } | null>(null)
  // 观众端 CLI 代理切换/清晰度覆盖的并发重入保护。
  const isViewerReloadingRef = useRef(false)
  // 观众端 reload 忙时补跑标记（语义同 pendingBilibiliRerunRef）。
  const pendingViewerRerunRef = useRef(false)

  // 加载代际：每次启动新的加载流程（loadMovie / reloadBilibili / previewPlay）递增。
  // 旧流程在任意 await 恢复后若发现自己已过期（序号不再是最新）则静默放弃，
  // 避免"快速切片 A(慢解析)→B(快)时 A 迟到完成覆盖 B"的竞态。
  const loadSeqRef = useRef(0)

  // stalled/error 自动重载的治理状态（ref 保存，避免 effect 重订阅时归零）：
  // - lastAutoReloadAtRef：上次自动重载时间戳
  // - autoReloadCountRef：当前影片连续自动重载次数（达上限后停止自动重试）
  // - autoReloadNotifiedRef：达到上限后仅提示一次
  const lastAutoReloadAtRef = useRef(0)
  const autoReloadCountRef = useRef(0)
  const autoReloadNotifiedRef = useRef(false)
  const deadlineRenewalRef = useRef({
    scope: '', pending: false, attempts: 0, lastAttempt: 0,
    stableSince: 0, stableTime: 0, lastSource: '',
  })

  // loadMovie 失败信息与重试令牌：失败时在播放器上显示"重试"入口，
  // retryLoadMovie 清除 lastLoadedMovieRef 并递增令牌重新触发加载 effect。
  const [loadMovieError, setLoadMovieError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  /**
   * 加载失败的影片 ID 集合：同一影片失败后不再自动重试。movies 列表引用
   * 随房间同步频繁变化会反复触发本 effect，无此守卫时会对已失效影片形成
   * 每秒数次的请求风暴（实测 11 分钟 2015 次对已删除影片的流请求）。
   * 用户手动重试（retryLoadMovie）时清空。
   */
  const failedLoadMovieIdsRef = useRef<Set<number>>(new Set())
  const refreshDirectMovieRef = useRef<number | null>(null)
  const retryLoadMovie = useCallback(() => {
    refreshDirectMovieRef.current = useRoomStore.getState().currentMovieId
    setLoadMovieError(null)
    lastLoadedMovieRef.current = null
    failedLoadMovieIdsRef.current.clear()
    setRetryToken((t) => t + 1)
  }, [])

  useEffect(() => {
    if (isHostRef.current !== isHost) {
      useRoomStore.setState(state => ({ autoContinueEnabled: false, autoContinueRevision: state.autoContinueRevision + 1 }))
    }
    isHostRef.current = isHost
  }, [isHost])

  // The controller survives setting/list changes; reads fresh state and invalidates retries on leave/transfer.
  useEffect(() => {
    const video = videoRef.current
    if (!video || !socket) return
    const controller = createAutoContinueHandler({
      read: () => {
        const state = useRoomStore.getState()
        return { eligible: isHostRef.current && state.roomId === roomId && state.mode === 'watch-together' && state.autoContinueEnabled && !state.watchTogether.isPreview && !state.pendingPreviewPlay && !suppressEventsRef.current && video.ended && video.duration > 0,
          key: roomId + ':' + state.currentMovieId + ':' + loadSeqRef.current + ':' + state.autoContinueRevision, currentId: state.currentMovieId, movies: state.movies }
      },
      play: (movieId, stillCurrent) => new Promise<void>((resolve, reject) => {
        if (!stillCurrent()) { resolve(); return }
        if (!socket.connected) { reject(new Error('未连接房间，自动连播失败')); return }
        const emitPlay = (retried = false) => {
          if (!stillCurrent()) { resolve(); return }
          socket.timeout(8000).emit('play-movie', { roomId, movieId }, (error: Error | null, ack?: { success?: boolean; message?: string }) => {
            if (!stillCurrent()) { resolve(); return }
            if (!retried && !error && ack?.message === '影片不存在') {
              socket.timeout(8000).emit('register-host', { roomId }, (registerError: Error | null, registerAck?: { success?: boolean }) => {
                if (!stillCurrent()) { resolve(); return }
                if (registerError || !registerAck?.success) { reject(new Error('片单同步失败，请重新进入房间')); return }
                emitPlay(true)
              })
            } else if (error || !ack?.success) reject(new Error(ack?.message || '自动连播失败，请手动重试'))
            else resolve()
          })
        }
        emitPlay()
      }),
      onEnd: () => message.info('已播放到片单末尾'),
      onError: error => message.error(error instanceof Error ? error.message : '自动连播失败'),
    })
    const ended = () => { void controller.ended() }
    video.addEventListener('ended', ended)
    return () => { controller.dispose(); video.removeEventListener('ended', ended) }
  }, [videoRef, roomId, socket, suppressEventsRef])

  // 房主广播先建立，供原生恢复完成后推送已清理本机代理地址的完整状态。
  const { broadcastState, sendControl, forceSync } = useHostSync({
    roomId,
    isHostRef,
    videoRef,
    suppressEventsRef,
    setWatchTogether,
  })

  const { applySourceToVideo, cleanupMedia, seekTo, reloadVideo, recoverNativePlayback } =
    useVideoSource({
      videoRef,
      suppressEventsRef,
      watchTogether,
      isHostRef,
      onNativeRecoveryComplete: forceSync,
    })

  // 3. 观众同步编排（组合状态接收+服务器心跳，内部按 isHostRef 判断）
  const viewerStateReceiverRef = useViewerSync({
    roomId,
    isHostRef,
    videoRef,
    suppressEventsRef,
    setWatchTogether,
    applySourceToVideo,
    watchTogether,
    seekTo,
    reloadVideo,
  })

  // 弹幕/字幕轨道同步（合并事件 track-change，后端新增转发 handler 修复功能失效 bug）
  const {
    broadcastDanmakuTrackChange,
    broadcastSubtitleTrackChange,
    setSubtitleTrackIndex,
    subtitleTrackIndex,
    danmakuTrackId,
    onDanmakuTrackChange,
    onSubtitleTrackChange,
  } = useTrackSync({
    roomId,
    isHostRef,
  })

  /**
   * 缓冲模式：从 B站 CDN 下载完整 m4s 流到 IndexedDB，缓存命中时直接复用。
   *
   * 提升到组件作用域以便 useBilibiliQuality（清晰度切换）与 loadMovie（影片加载）
   * 共用同一实现。实际逻辑委托给 buffer-mode service，此处仅负责：
   * - 创建 AbortController 供切换影片时取消
   * - 进度回调更新 roomStore.bufferProgress（房主/观众共享 UI）
   * - 错误分类提示
   *
   * @param state 当前播放状态（含 sourceUrl/audioUrl/cid/currentQn）
   * @param movie 影片元数据（用于 bvid 与 title）
   */
  const fetchBlobsForBufferModeLocal = useCallback(
    async (
      state: WatchTogetherState,
      movie: Movie
    ): Promise<{ videoBlob: Blob; audioBlob: Blob }> => {
      const controller = new AbortController()
      // 新下载开始前取消上一个未完成的下载，避免切影片/切清晰度后旧任务继续占用带宽
      downloadAbortRef.current?.abort()
      downloadAbortRef.current = controller

      try {
        setBufferProgress({
          downloaded: 0,
          total: 1,
          title: movie.title || '当前视频',
        })

        const result = await fetchBlobsForBufferMode({
          state,
          bvid: movie.url,
          title: movie.title,
          onProgress: (p) => setBufferProgress(p),
          signal: controller.signal,
        })
        bufferedKeyRef.current = result.cacheKey
        return { videoBlob: result.videoBlob, audioBlob: result.audioBlob }
      } catch (err) {
        if (err instanceof DownloadAbortedError) {
          console.log('[useWatchTogether] 缓冲下载已取消')
        } else if (err instanceof UrlExpiredError) {
          message.error('B站 URL 已过期，请重新解析视频')
        } else if (err instanceof DownloadError) {
          message.error(`缓冲下载失败: ${err.message}`)
        } else {
          console.error('[useWatchTogether] 缓冲下载失败:', err)
          message.error('缓冲下载失败，请重试')
        }
        throw err
      } finally {
        // 仅当 ref 仍指向本次 controller 时才清理：
        // 旧下载晚于新下载结束时，不能把新下载的引用与进度一并清掉
        if (downloadAbortRef.current === controller) {
          downloadAbortRef.current = null
          setBufferProgress(null)
        }
      }
    },
    [setBufferProgress]
  )

  // 组件卸载时取消进行中的缓冲下载，避免退房/离开页面后继续占用带宽
  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort()
    }
  }, [])

  // B站 清晰度切换统一 Hook：封装 currentQuality/availableQualities/isSwitchingQuality
  // 状态及房主/观众/列表触发的切换逻辑。
  // 协议精简（v2）：不再传 socket/roomId，清晰度切换通过 broadcastState 推送完整 state 同步。
  // 缓冲模式扩展（v3）：注入 fetchBlobsForBufferModeLocal，清晰度切换时下载新清晰度的 m4s。
  const quality = useBilibiliQuality({
    videoRef,
    isHostRef,
    suppressEventsRef,
    applySourceToVideo,
    setWatchTogether,
    broadcastState,
    setIsResolving,
    fetchBlobsForBufferMode: fetchBlobsForBufferModeLocal,
  })

  // 监听影片列表与当前播放影片的同步事件
  useEffect(() => {
    if (!socket) return

    const handleMovieList = (payload: { movies: MovieDto[] }) => {
      // 后端广播的 movie-list 事件仅作实时刷新：直接覆盖本地缓存
      // 防御性检查：仅接受属于当前房间的影片，避免切换房间时旧房间的事件
      // 残留导致新房间显示其他房间的视频
      const currentRoomId = useRoomStore.getState().roomId
      const filtered = payload.movies.filter(
        (m) => !m.roomId || m.roomId === currentRoomId
      )
      if (payload.movies.length && !filtered.length) return
      setMovies(filtered.map(mapDtoToMovie))
      const state = useRoomStore.getState()
      if (state.currentMovieId !== null && !filtered.some(item => item.id === state.currentMovieId)) {
        initialPlaybackRef.current = null
        ++loadSeqRef.current
        downloadAbortRef.current?.abort()
        setCurrentMovieId(null)
        useRoomStore.setState({ pendingQualityChange: null, viewerCliResolvedSource: null, autoContinueRevision: state.autoContinueRevision + 1, watchTogether: { sourceUrl: '', sourceType: 'url', currentTime: 0, duration: 0, playbackRate: 1, isPlaying: false } })
      }
    }

    const handleCurrentMovie = (payload: { movieId: number | null }) => {
      if (payload.movieId === null && !useRoomStore.getState().watchTogether.isPreview) {
        initialPlaybackRef.current = null; ++loadSeqRef.current; downloadAbortRef.current?.abort()
        useRoomStore.setState({ pendingQualityChange: null, viewerCliResolvedSource: null,
          watchTogether: { sourceUrl: '', sourceType: 'url', currentTime: 0, duration: 0, playbackRate: 1, isPlaying: false } })
      }
      setCurrentMovieId(payload.movieId)
    }

    // 观众端：接收房主广播的预览源，直接加载播放（不经过影片列表）
    const handlePreviewSource = (payload: { source: PreviewPlayRequest }) => {
      if (isHostRef.current) return
      const { source } = payload
      const previous = useRoomStore.getState().watchTogether
      const samePreview = previous.isPreview && previous.sourceUrl === source.url
      viewerStateReceiverRef.current?.receive({
        state: {
          sourceUrl: source.url,
          sourceType: source.sourceType || 'anime',
          audioUrl: source.audioUrl,
          format: source.format,
          videoCodec: source.videoCodec,
          audioCodec: source.audioCodec,
          isPlaying: samePreview ? previous.isPlaying : true,
          currentTime: samePreview ? previous.currentTime : 0,
          playbackRate: previous.playbackRate,
          duration: source.duration ?? 0,
          headers: source.headers,
          playsvideoEnabled: source.playsvideoEnabled,
          noProxyFallback: source.noProxyFallback,
          isPreview: true,
          previewTitle: source.title,
        },
        // The full-state broadcast may already have loaded this preview.
        force: false,
      })
    }

    socket.on(SOCKET_EVENT.MOVIE_LIST, handleMovieList)
    socket.on(SOCKET_EVENT.CURRENT_MOVIE, handleCurrentMovie)
    socket.on(SOCKET_EVENT.PREVIEW_SOURCE, handlePreviewSource)

    // 房间加入/刷新时优先通过 REST 接口加载影片列表
    fetchMovies(roomId).catch((err) => {
      console.error('[useWatchTogether] fetchMovies error:', err)
    })
    socket.emit(SOCKET_EVENT.REQUEST_CURRENT_MOVIE, { roomId })

    // 房主刷新恢复：若 initialPlayback 中有 currentMovieId 且 store 中为 null，
    // 主动写入 store 以触发 loadMovie effect（loadMovie 内部会应用 recovery.currentTime）
    // 避免依赖后端 REQUEST_CURRENT_MOVIE 事件推送（房主断开期间后端可能已丢失 currentMovieId）
    const recovery = initialPlaybackRef.current
    if (
      isHostRef.current &&
      recovery &&
      typeof recovery.currentMovieId === 'number' &&
      !useRoomStore.getState().currentMovieId
    ) {
      setCurrentMovieId(recovery.currentMovieId)
    }

    return () => {
      socket.off(SOCKET_EVENT.MOVIE_LIST, handleMovieList)
      socket.off(SOCKET_EVENT.CURRENT_MOVIE, handleCurrentMovie)
      socket.off(SOCKET_EVENT.PREVIEW_SOURCE, handlePreviewSource)
    }
  }, [
    socket,
    roomId,
    setMovies,
    setCurrentMovieId,
    fetchMovies,
    applySourceToVideo,
    broadcastState,
    sendControl,
    suppressEventsRef,
    videoRef,
    setWatchTogether,
    viewerStateReceiverRef,
  ])

  // 根据当前视频源类型计算可用清晰度列表。
  // B站 DASH 流使用后端返回的真实 acceptQuality；其他单源类型返回空数组，由 UI 隐藏选择器。
  useEffect(() => {
    quality.syncFromState(watchTogether)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖已按字段列出，无需整个 watchTogether
  }, [
    watchTogether.sourceType,
    watchTogether.format,
    watchTogether.sourceUrl,
    watchTogether.acceptQuality,
    watchTogether.currentQn,
    quality.syncFromState,
  ])

  // 房主：切换清晰度。重新解析对应 qn 的 URL、attach MSE 流并保留进度，同时广播给观众。
  const changeQuality = useCallback(
    async (qualityId: number) => {
      if (!isHostRef.current) return
      if (qualityId === quality.currentQuality) return

      const storeState = useRoomStore.getState()
      const movie = storeState.movies.find(
        (m) => m.id === storeState.currentMovieId
      )
      if (!movie?.url) return

      await quality.applyQualityChange(movie, qualityId, {
        broadcast: true,
      })
    },
    [quality]
  )

  // 房主：重新解析当前 B站 视频（用于解析偏好变更后即时生效）
  // 自引用断开：finish 收尾闭包需补跑忙期间到达的最新请求，直接引用
  // 自身 const 会触发声明前访问（react-hooks v6），以 ref 持有最新实现
  //（与 usePlayerSource 的 attachInnerRef 同模式；补跑发生在 commit 后的
  // 异步回调中，晚于 effect 同步，无空窗）。
  const reloadBilibiliRef = useRef<
    (options?: { preferMp4?: boolean }) => Promise<void>
  >(async () => {})
  const reloadBilibili = useCallback(
    async (options?: { preferMp4?: boolean }) => {
      // 并发重入保护：上一次解析仍在进行中（含超时未返回的挂起场景）时不并发执行，
      // 避免多个解析请求并发导致 suppressEventsRef / isResolving 状态错乱。
      // 忙时不丢弃请求：记录最新 options，由 finally 补跑一次（最后一次偏好生效）。
      if (isReloadingBilibiliRef.current) {
        pendingBilibiliRerunRef.current = { options }
        return
      }
      isReloadingBilibiliRef.current = true

      // 代际号：使进行中的 loadMovie / previewPlay 过期，自身也受更新代际约束
      const seq = ++loadSeqRef.current

      /** 统一收尾：释放重入锁并补跑忙期间到达的最新请求 */
      const finish = () => {
        isReloadingBilibiliRef.current = false
        if (pendingBilibiliRerunRef.current) {
          const pending = pendingBilibiliRerunRef.current
          pendingBilibiliRerunRef.current = null
          void reloadBilibiliRef.current(pending.options)
        }
      }

      const video = videoRef.current
      if (!video || !isHostRef.current) {
        finish()
        return
      }

      const state = useRoomStore.getState().watchTogether
      if (state.sourceType !== 'bilibili') {
        finish()
        return
      }

      const storeState = useRoomStore.getState()
      const movie = storeState.movies.find(
        (m) => m.id === storeState.currentMovieId
      )
      if (!movie?.url) {
        finish()
        return
      }

      setIsResolving(true)
      // 新代际重置旧抑制（计数清零防悬挂），随后重新获取
      resetSuppression(suppressEventsRef)
      suppressEventsRef.current = true

      const preserveTime = video.currentTime
      const shouldPlay = !wasUserPaused(video) && (!video.paused || (!!video.error && state.isPlaying))
      const current = () => loadSeqRef.current === seq && isHostRef.current && videoRef.current === video &&
        video.isConnected && useRoomStore.getState().currentMovieId === movie.id &&
        useRoomStore.getState().roomSessionRevision === storeState.roomSessionRevision

      try {
        // 未显式传入 options 时，从 localStorage 读取该影片的播放模式偏好
        // （BilibiliParseSettings 中切换播放模式触发 triggerReloadBilibili 走此路径）
        // CLI 已启用但未连接时不抛错，由 getEffectivePreferMp4 回退服务器 MP4
        const resolvedOptions = options ?? {
          preferMp4: getEffectivePreferMp4(movie.id),
          // 用户主动触发重载（切清晰度/播放模式）：绕过解析缓存取新地址
          forceRefresh: true,
        }
        const resolved = await resolveBilibiliOnline(
          movie,
          undefined,
          resolvedOptions
        )
        // 解析期间若已开始新的加载（切影片等），放弃本次结果
        if (!current()) return

        const newState: WatchTogetherState = {
          ...state,
          currentTime: resolved.isLive ? 0 : preserveTime,
          isPlaying: shouldPlay,
          playbackRate: getRoomPlaybackRate(resolved.isLive),
          epId: resolved.epId, seasonId: resolved.seasonId, seasonTitle: resolved.seasonTitle, preview: resolved.preview,
          duration: resolved.duration, cid: resolved.cid ?? state.cid,
          sourceUrl: resolved.sourceUrl,
          audioUrl: resolved.audioUrl,
          videoCodec: resolved.videoCodec,
          audioCodec: resolved.audioCodec,
          format: resolved.format,
          currentQn:
            resolved.currentQn ?? quality.currentQuality ?? movie.currentQn,
          acceptQuality: resolved.acceptQuality,
          // 重新评估 bufferMode：根据当前用户偏好与新源格式
          // （DASH + bufferMode=true 才启用；MP4 模式强制 false）
          bufferMode:
            resolved.format === 'dash' &&
            getBilibiliParseOptions(movie.id).bufferMode === true,
          // 直播标记与线路随重新解析结果更新：线路切换（直链 ↔ 中转）走的就是
          // 这条重载路径，只沿用旧 state 会让引擎继续用旧线路拉到超时。
          isLive: resolved.isLive === true,
          liveDirect: resolved.liveDirect === true,
        }

        // 缓冲模式：重新解析后 cacheKey 变化（cid/qn 可能不同），需要重新下载 blobs
        let blobs: { videoBlob: Blob; audioBlob: Blob } | undefined
        if (newState.bufferMode) {
          try {
            blobs = await fetchBlobsForBufferModeLocal(newState, movie)
          } catch {
            // 缓冲失败已通过 message.error 提示，保持 bufferMode=true 不降级
            // 用户需手动重试（重载或切清晰度），避免自动回退到流式播放与用户意图相悖
            return
          }
        }
        // 下载期间若已开始新的加载，放弃本次 attach（避免旧源覆盖新影片）
        if (!current()) return

        // 传入 preserveTime 作为 startTime：DASH 引擎会从该时间对应的字节位置
        // 开始 Range 下载，而非从文件头 0 字节顺序下载。否则大跨度跳转后重载会
        // 从头加载到目标位置才播放（用户看到的"加载跳转之前的部分"现象）。
        await applySourceToVideo(video, newState, newState.isLive ? undefined : preserveTime, blobs)
        if (!current()) return
        newState.isPlaying = shouldPlay && !wasUserPaused(video)
        newState.playbackRate = restoreRoomPlaybackRate(video, newState.isLive)
        setWatchTogether(newState)
        if (!newState.isLive) video.currentTime = preserveTime
        if (shouldPlay && !wasUserPaused(video)) {
          void safePlay(video)
        }

        quality.setCurrentQuality(newState.currentQn ?? null)
        quality.setAvailableQualities(newState.acceptQuality ?? [])

        // 同步更新 movie 对象的 acceptQuality/currentQn/format，
        // 否则 BilibiliQualitySelect 仍使用旧的 MP4 过滤后的清晰度列表，
        // 导致 CLI 开启后无法选择高画质。
        try {
          await useRoomStore.getState().updateMovie(roomId, movie.id, {
            acceptQuality: newState.acceptQuality,
            currentQn: newState.currentQn,
            format: newState.format,
          })
        } catch {
          // 持久化失败不阻塞播放，watchTogether state 已更新
        }

        if (current()) broadcastState({ ...newState, playbackRate: getRoomPlaybackRate(newState.isLive) })
      } catch (err) {
        // 已过期的失败（被新加载取代）无需提示或回退，避免覆盖新状态
        if (!current()) return
        console.error('[useWatchTogether] 重新解析 B站 视频失败:', err)
        message.error(err instanceof Error ? err.message : '重新解析失败')
        try {
          await applySourceToVideo(video, state, state.isLive ? undefined : preserveTime)
          if (!current()) return
          restoreRoomPlaybackRate(video, state.isLive)
          if (!state.isLive && preserveTime > 0) {
            video.currentTime = preserveTime
          }
          if (shouldPlay && video.isConnected && !wasUserPaused(video)) {
            void safePlay(video)
          }
        } catch {
          // 忽略恢复失败
        }
      } finally {
        // 仅当自身仍是最新加载代际时才释放事件抑制：
        // 若已被新 loadMovie 取代，suppressEventsRef 由新流程管理，
        // 此处提前释放会让新加载 attach 期间的事件泄漏广播。
        if (loadSeqRef.current === seq) {
          suppressEventsRef.current = false
        }
        quality.setIsSwitchingQuality(false)
        setIsResolving(false)
        finish()
      }
    },
    [
      videoRef,
      quality,
      applySourceToVideo,
      setWatchTogether,
      broadcastState,
      fetchBlobsForBufferModeLocal,
      roomId,
      suppressEventsRef,
    ]
  )
  // 同步自引用（commit 后生效；finish 补跑均在异步回调中，晚于 commit）
  useEffect(() => {
    reloadBilibiliRef.current = reloadBilibili
  }, [reloadBilibili])

  // 响应 BilibiliParseSettings 中 codec / CDN 偏好变更触发的重新解析请求。
  // 计数器模式：每次 triggerReloadBilibili() 都会递增 pendingReloadBilibili，
  // effect 监听到值变化即调用 reloadBilibili。0 表示初始无请求，跳过。
  useEffect(() => {
    if (pendingReloadBilibili === 0) return
    const run = async () => {
      await reloadBilibili()
    }
    void run()
    // reloadBilibili 是 useCallback，依赖已固定；pendingReloadBilibili 是触发信号
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingReloadBilibili])

  // 观众：切换 CLI 等仅影响本客户端代理的设置后，重新 attach 当前源以生效。
  // 若启用了本地 CLI 代理且当前为 B站 源，优先通过 CLI 重新解析 DASH 高画质地址，
  // 覆盖房主广播的源（可能为 MP4），实现观众端独立走本地代理。
  useEffect(() => {
    if (pendingViewerSourceReload === 0) return
    const run = async () => {
      if (isHostRef.current) return
      if (isViewerReloadingRef.current) {
        // 上一次仍在执行：记录补跑，由其 finally 重新触发（最后一次设置生效）
        pendingViewerRerunRef.current = true
        return
      }
      isViewerReloadingRef.current = true

      const video = videoRef.current
      if (!video) {
        isViewerReloadingRef.current = false
        return
      }
      const storeState = useRoomStore.getState()
      const state = storeState.watchTogether
      if (!state.sourceUrl) {
        isViewerReloadingRef.current = false
        return
      }

      const movieId = storeState.currentMovieId
      const movie =
        movieId != null
          ? storeState.movies.find((m) => m.id === movieId)
          : undefined
      const cliEnabled =
        movieId != null && getBilibiliParseOptions(movieId).cliEnabled
      const existingOverride = storeState.viewerCliResolvedSource
      const hasOverride = existingOverride?.movieId === movieId
      const current = () => !isHostRef.current && videoRef.current === video && video.isConnected &&
        useRoomStore.getState().roomSessionRevision === storeState.roomSessionRevision &&
        useRoomStore.getState().currentMovieId === movieId &&
        useRoomStore.getState().watchTogether.sourceUrl === state.sourceUrl

      suppressEventsRef.current = true
      try {
        if (cliEnabled && movie?.url && movie.cid && !hasOverride) {
          // CLI 已连接走本地代理 DASH；未连接由 getEffectivePreferMp4
          // 返回 true，回退服务器 MP4 直链（不要求必须已连接才重解析）。
          // 服务器解析默认以房间房主 Cookie 身份执行（resolveBilibiliOnline
          // 默认行为），会员专享集与房主看到的一致。
          const resolved = await resolveBilibiliOnline(movie, undefined, {
            preferMp4: getEffectivePreferMp4(movie.id),
            // 多 P 视频：切 P 后 url 不变，按当前分 P 解析
            page: movie.currentPage,
          })
          if (!current()) return
          const resolvedSource: ResolvedSource = {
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
          storeState.setViewerCliResolvedSource({
            movieId: movie.id,
            resolved: resolvedSource,
          })
        } else if (!cliEnabled) {
          // 关闭 CLI 时清除本地覆盖，恢复使用房主广播源
          storeState.setViewerCliResolvedSource(null)
        }

        await applySourceToVideo(video, state, video.currentTime)
        if (current()) restoreRoomPlaybackRate(video, state.isLive)
      } catch (err) {
        if (!current()) return
        console.error('[useWatchTogether] 观众重新 attach 源失败:', err)
        message.error(err instanceof Error ? err.message : '本地代理加载失败')
        // 出错时回退到房主广播源
        try {
          storeState.setViewerCliResolvedSource(null)
          await applySourceToVideo(video, state, video.currentTime)
          if (current()) restoreRoomPlaybackRate(video, state.isLive)
        } catch {
          // ignore
        }
      } finally {
        suppressEventsRef.current = false
        isViewerReloadingRef.current = false
        // 执行期间又有新的重载请求：补跑一次（重新读取最新偏好与状态）
        if (pendingViewerRerunRef.current) {
          pendingViewerRerunRef.current = false
          void run()
        }
      }
    }
    void run()
    // applySourceToVideo 是 useCallback，依赖已固定；pendingViewerSourceReload 是触发信号
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingViewerSourceReload])

  // 观众：切换影片后清除本地 CLI 清晰度覆盖，避免旧影片的覆盖应用到新影片。
  useEffect(() => {
    const override = useRoomStore.getState().viewerCliResolvedSource
    if (override && override.movieId !== currentMovieId) {
      useRoomStore.getState().setViewerCliResolvedSource(null)
    }
  }, [currentMovieId])

  // 观众：清晰度切换通过 watch-together-state.currentQn 同步。
  // 旧版使用独立的 quality-change 事件，但后端无转发 handler 导致功能失效；
  // 重构后移除该事件，房主切换清晰度时通过 applyQualityChange 内的
  // broadcastState(newState) 立即推送完整状态（含 currentQn），
  // 观众端 useViewerStateSync 接收后由 quality.syncFromState 自动更新 UI。
  // 见上方 syncFromState effect（依赖 watchTogether.currentQn）。

  // 响应 MovieListPanel 触发的清晰度切换请求：若对应影片正在播放，立即应用新源。
  useEffect(() => {
    if (!pendingQualityChange) return

    // 立即捕获并清除 pending，防止 applyQualityChange 执行期间
    // setWatchTogether 触发重新渲染导致 quality 对象变化、effect 重复触发、
    // 多个 applyQualityChange 并发执行造成 MSE 流冲突白屏。
    const pending = pendingQualityChange
    setPendingQualityChange(null)

    const applyPending = async () => {
      const video = videoRef.current
      if (!video) return

      if (pending.movieId !== currentMovieId) return

      const storeState = useRoomStore.getState()
      const movie = storeState.movies.find((m) => m.id === pending.movieId)
      if (!movie) return

      await quality.applyQualityChange(movie, undefined, {
        broadcast: isHostRef.current,
        resolved: pending.resolved,
      })
    }

    void applyPending()
  }, [
    pendingQualityChange,
    currentMovieId,
    quality,
    setPendingQualityChange,
    videoRef,
  ])

  useEffect(() => {
    return () => {
      ++loadSeqRef.current
      downloadAbortRef.current?.abort()
      lastLoadedMovieRef.current = null
      lastSuccessfulMovieRef.current = null
    }
  }, [roomId, isHost, runtimeSession])

  useEffect(() => {
    for (const [id, operation] of Object.entries(movieSettingsOperations)) {
      if (operation.status !== 'applying') continue
      if (Number(id) === currentMovieId && isHost && canEditRuntime) continue
      useRoomStore.getState().finishMoviePlaybackSettings(Number(id), operation.token,
        Number(id) === currentMovieId && !canEditRuntime ? '播放权限已变更' : undefined)
      if (Number(id) === currentMovieId) {
        ++loadSeqRef.current
        downloadAbortRef.current?.abort()
        cleanupMedia()
        resetSuppression(suppressEventsRef)
        failedLoadMovieIdsRef.current.add(Number(id))
      }
    }
  }, [movieSettingsOperations, currentMovieId, isHost, canEditRuntime, cleanupMedia, suppressEventsRef])

  // currentMovieId 变化时自动加载对应影片到 video 元素
  // 仅房主执行加载逻辑：房主解析视频源并广播给观众。
  // 观众端完全依赖 handleState 接收房主广播的 sourceUrl/audioUrl 进行 MSE attach，
  // 不独立解析（避免与房主状态冲突导致黑屏）。
  useEffect(() => {
    if (!currentMovieId) return
    if (!isHostRef.current) return
    const movie = movies.find((m) => m.id === currentMovieId)
    if (!movie) return

    const operation = movieSettingsOperations[movie.id]
    if (operation?.status === 'saving') return
    const key = `${crawlerAwarePlaybackKey(movie)}:${retryToken}`
    const runtimeToken = operation?.status === 'applying' ? operation.token : undefined
    if (runtimeToken !== undefined && !canEditRuntime) return
    if (lastLoadedMovieRef.current?.id === movie.id && lastLoadedMovieRef.current.key === key &&
      lastSuccessfulMovieRef.current?.id === movie.id && lastSuccessfulMovieRef.current.key === key) {
      if (runtimeToken !== undefined) useRoomStore.getState().finishMoviePlaybackSettings(movie.id, runtimeToken)
      return
    }
    if (lastLoadedMovieRef.current?.id === movie.id && (lastLoadedMovieRef.current.key === key ||
      (movie.sourceType === 'bilibili' && !lastLoadedMovieRef.current.key && lastLoadedMovieRef.current.url === movie.url))) return
    if (failedLoadMovieIdsRef.current.has(movie.id) && runtimeToken === undefined) return
    if (runtimeToken !== undefined) failedLoadMovieIdsRef.current.delete(movie.id)

    const video = videoRef.current
    if (!video) return

    const refreshDirectUrl = refreshDirectMovieRef.current === movie.id
    refreshDirectMovieRef.current = null
    const sourceType: WatchTogetherState['sourceType'] =
      movie.sourceType === 'mp4' ? 'url' : movie.sourceType

    // 加载代际：本次 loadMovie 使之前所有进行中的加载流程过期
    const seq = ++loadSeqRef.current
    const sessionRevision = useRoomStore.getState().roomSessionRevision
    const server = getApiUrl()
    const logicalServer = getLogicalApiUrl()
    const previous = lastSuccessfulMovieRef.current
    const runtimeReload = sourceType !== 'bilibili' && previous?.id === movie.id
    const resumeTime = runtimeReload ? video.currentTime : 0
    const resumePlaying = runtimeReload ? !video.paused && !wasUserPaused(video) : true
    const isCurrent = () => {
      const state = useRoomStore.getState()
      const user = useAuthStore.getState().user
      return loadSeqRef.current === seq && isHostRef.current && state.roomId === roomId &&
        state.roomSessionRevision === sessionRevision && getApiUrl() === server && getLogicalApiUrl() === logicalServer &&
        state.currentMovieId === movie.id &&
        state.movies.some(item => item.id === movie.id) && (runtimeToken === undefined ||
          (!!user && (user.role === 'root' || String(user.id) === String(state.roomOwnerUserId))))
    }
    // 新影片开始加载：重置自动重载治理状态与上一次的失败提示
    autoReloadCountRef.current = 0
    autoReloadNotifiedRef.current = false
    setLoadMovieError(null)
    setIsResolving(false)
    // 新代际全局重置：旧流程的抑制语义作废（计数清零防止悬挂），
    // 随后由本次 loadMovie 重新获取抑制
    resetSuppression(suppressEventsRef)

    suppressEventsRef.current = true
    lastLoadedMovieRef.current = { id: movie.id, url: movie.url, key }

    /** 带解析进度 UI 的在线解析（B站），读取 localStorage 中该影片的播放模式偏好 */
    const resolveOnline = async (
      forceRefresh = false
    ): Promise<ResolvedMovieSource> => {
      setIsResolving(true)
      try {
        // CLI 已启用但未连接时不抛错，由 getEffectivePreferMp4 回退服务器 MP4
        return await resolveBilibiliOnline(movie, undefined, {
          preferMp4: getEffectivePreferMp4(movie.id),
          forceRefresh,
        })
      } finally {
        setIsResolving(false)
      }
    }

    const loadMovie = async () => {
      // 直播影片：URL 里是房间号，每次播放都要重新取流（地址带签名且随开播变化），
      // 也没有「上次看到第几秒」的概念——不参与刷新恢复。
      const liveMovie = extractLiveRoomId(movie.url) > 0
      // 房主刷新恢复：若 initialPlayback.currentMovieId 与当前加载的影片 ID 匹配，
      // 则使用 initialPlayback.currentTime 替代 0，并按刷新前的 isPlaying 续播（不再无条件暂停）。
      // B站 URL 每次解析都会变，因此通过 currentMovieId 匹配而非 sourceUrl。
      const recovery = initialPlaybackRef.current
      const isRecovery =
        !liveMovie &&
        !appliedPlaybackRef.current &&
        !!recovery &&
        typeof recovery.currentMovieId === 'number' &&
        recovery.currentMovieId === movie.id
      const recoveryTime = isRecovery ? recovery!.currentTime : resumeTime
      // 首次恢复只初始化一次基准倍速，重试和异步挂载结束时均以最新手选值为准。
      if (isRecovery && !seededRecoveryRateRef.current) {
        seededRecoveryRateRef.current = true
        const rate = normalizePlaybackRate(recovery!.playbackRate)
        if (Number.isFinite(rate) && rate > 0 && !useRoomStore.getState().watchTogether.sourceUrl) {
          setWatchTogether({ playbackRate: rate })
        }
      }
      // 刷新前的播放意图（服务端 v5.4.5）：不能无条件暂停——房主一刷新就把整个房间按停
      const recoveryWantsPlay = isRecovery && recovery!.isPlaying !== false
      // appliedPlaybackRef 只在恢复真正落地后置 true（见 applyAndRecover）：提前置位会让
      // 重入的 loadMovie 掉回普通加载分支，把刚恢复的进度重新归零

      // 重置加载失败标记的辅助：允许用户手动重试；errMsg 非空时记录失败原因供 UI 展示
      const resetForRetry = (errMsg?: string) => {
        if (!isCurrent()) return
        if (runtimeReload) {
          video.pause()
          cleanupMedia()
          const paused = { ...previous!.state, currentTime: resumeTime, playbackRate: getRoomPlaybackRate(previous!.state.isLive), isPlaying: false }
          setWatchTogether(paused)
          broadcastState(paused)
          sendControl('pause')
        }
        if (runtimeToken !== undefined) useRoomStore.getState().finishMoviePlaybackSettings(movie.id, runtimeToken,
          `设置已保存，播放应用失败：${errMsg || '请重试'}`)
        suppressEventsRef.current = false
        lastLoadedMovieRef.current = null
        // 记入失败集合：本 effect 不会再自动重试该影片（防请求风暴），
        // 用户点「重试」（retryLoadMovie 清空集合）后才再次尝试
        failedLoadMovieIdsRef.current.add(movie.id)
        if (isRecovery) {
          appliedPlaybackRef.current = false
        }
        setLoadMovieError(errMsg ?? null)
      }

      // 1. 解析播放源
      // - B站：在线解析 playurl（带解析进度 UI），recovery 时优先复用旧 URL
      // - ani-subs 番剧源：通过 sourceMeta 在线解析（URL 短期有效，每次重新解析）
      // - 其他源：直接使用影片记录字段
      let resolved: ResolvedMovieSource
      try {
        if (
          sourceType === 'bilibili' &&
          (liveMovie || !(isRecovery && recovery?.sourceUrl))
        ) {
          resolved = await resolveOnline()
        } else if (needsCrawlerRefresh(movie)) {
          const write = createCrawlerMovieWriter(roomId)
          setIsResolving(true)
          try {
            const selection = await resolveCrawlerSelection(roomId, movie, (movie.sourceMeta as CrawlerSourceMeta).quality)
            if (!isCurrent()) return
            if (!selection) throw new Error('没有解析到可播放地址')
            resolved = {
              sourceUrl: selection.url,
              format: selection.format as MediaFormat | undefined,
              duration: movie.duration ?? 0,
              reusedRecoveryUrl: false,
              playsvideoEnabled: movie.playsvideoEnabled !== false,
            }
            void write(movie, selection).catch((err) => {
              if (isCurrent()) console.warn('[useWatchTogether] 更新爬虫影片地址失败:', err)
            })
          } finally {
            if (isCurrent()) setIsResolving(false)
          }
        } else if (sourceType === 'anime') {
          // ani-subs 番剧源：每次播放都通过 sourceMeta 重新解析
          setIsResolving(true)
          try {
            resolved = await resolveMovieSource({
              movie,
              sourceType,
              recovery: null, // anime 源不复用 recovery URL（短期有效）
            })
          } finally {
            setIsResolving(false)
          }
        } else {
          resolved = await resolveMovieSource({
            movie,
            sourceType,
            recovery: isRecovery ? recovery : null,
            refreshDirectUrl,
          })
        }
      } catch (err) {
        // 已被更新的加载取代（切影片等）：静默放弃，不提示也不重置（新流程自管理状态）
        if (!isCurrent()) return
        console.error('[useWatchTogether] 解析视频源失败:', err)
        message.error(err instanceof Error ? err.message : '视频源解析失败')
        resetForRetry(err instanceof Error ? err.message : '视频源解析失败')
        return
      }
      // 解析成功但已被更新的加载取代：放弃（不写 store、不 attach）
      if (!isCurrent()) return

      // 2. 在线解析成功后同步清晰度 UI 状态（recovery 复用时保持现有值）
      if (sourceType === 'bilibili' && !resolved.reusedRecoveryUrl) {
        if (resolved.acceptQuality?.length) {
          quality.setAvailableQualities(resolved.acceptQuality)
        }
        quality.setCurrentQuality(
          resolved.currentQn ?? resolved.acceptQuality?.[0]?.id ?? null
        )
      }

      // 3. 构建播放状态
      const buildNewState = (r: ResolvedMovieSource): WatchTogetherState => ({
        epId: r.epId, seasonId: r.seasonId, seasonTitle: r.seasonTitle, preview: r.preview,
        sourceUrl: r.sourceUrl,
        sourceType,
        audioUrl: r.audioUrl,
        format: r.format,
        videoCodec: r.videoCodec,
        audioCodec: r.audioCodec,
        cid: r.cid,
        // Movie 类型不含 headers 字段，recovery 时从 initialPlayback.headers 获取，
        // 确保 ani-subs 等依赖防盗链的源在刷新恢复后仍能正确 MSE attach。
        headers: r.headers,
        isPlaying: isRecovery ? recoveryWantsPlay : resumePlaying,
        currentTime: r.isLive ? 0 : recoveryTime,
        playbackRate: getRoomPlaybackRate(r.isLive),
        duration: r.duration,
        currentQn: r.currentQn,
        acceptQuality: r.acceptQuality,
        // 缓冲模式：仅 B站 DASH 源启用，根据该影片的用户偏好决定
        // （直播是无尽长连接，没有「完整下载」的概念，必须排除）
        bufferMode:
          sourceType === 'bilibili' &&
          r.isLive !== true &&
          r.format === 'dash' &&
          getBilibiliParseOptions(movie.id).bufferMode === true,
        // 影片级浏览器播放引擎开关（添加影片时设置），随状态广播给观众
        playsvideoEnabled: r.playsvideoEnabled !== false,
        // 挂载直链模式：直连失败不回退服务器代理，直接提示错误
        noProxyFallback: r.noProxyFallback ?? false,
        // 直播源：观众端据此跳过进度校正/seek，各自贴近直播边缘播放
        isLive: r.isLive === true,
        // 直播线路：直链=观众各自拉 CDN（省服务器带宽），中转=经服务器转发
        liveDirect: r.liveDirect === true,
      })

      // 4. attach 并恢复进度 / 自动播放 / 广播
      const applyAndRecover = async (
        state: WatchTogetherState,
        blobs?: { videoBlob: Blob; audioBlob: Blob }
      ) => {
        // 恢复进度时传入 recoveryTime 作为 startTime，引擎从该时间对应的
        // 字节偏移开始下载，而非从文件头顺序下载到 recoveryTime 才播放。
        const startTime =
          !state.isLive && recoveryTime > 0 ? recoveryTime : undefined
        await applySourceToVideo(video, state, startTime, blobs)
        // attach 已完成但本次加载已过期（新加载进行中）：不再恢复进度/广播/动
        // suppressEventsRef（由新流程管理），避免旧状态覆盖新影片
        if (!isCurrent()) return
        restoreRoomPlaybackRate(video, state.isLive)
        let seeked = true
        if (!state.isLive && isRecovery && recoveryTime > 0) {
          // 原生 MP4 attach 刚完成时 seekable 可能为空，直接写 currentTime 会被丢弃，
          // 房主刷新后停在第 0 秒：等可 seek 后写入并回读校验
          seeked = await seekToResumeTime(video, recoveryTime)
          if (!isCurrent()) return
        } else {
          try { if (!state.isLive) video.currentTime = recoveryTime } catch { /* engine already seeks via startTime */ }
        }
        const shouldPlay = (isRecovery ? recoveryWantsPlay : resumePlaying) && !wasUserPaused(video)
        if (shouldPlay) await safePlay(video)
        else video.pause()
        if (!isCurrent()) return
        if (isRecovery) appliedPlaybackRef.current = true
        if (!seeked) console.warn('[useWatchTogether] 恢复进度定位失败，已从当前位置播放:', recoveryTime)
        const applied = { ...state, currentTime: video.currentTime, playbackRate: restoreRoomPlaybackRate(video, state.isLive),
          isPlaying: shouldPlay && !video.paused && !wasUserPaused(video) }
        // Only successfully attached media can be observed by full-state requests/forceSync.
        setWatchTogether(applied)
        suppressEventsRef.current = false
        broadcastState(applied)
        sendControl(applied.isPlaying ? 'play' : 'pause')
        lastSuccessfulMovieRef.current = { id: movie.id, key, state: applied }
        if (runtimeToken !== undefined) useRoomStore.getState().finishMoviePlaybackSettings(movie.id, runtimeToken)
        if (isRecovery) {
          message.info(applied.isPlaying
            ? `已恢复到 ${formatDuration(recoveryTime)}`
            : `已恢复到 ${formatDuration(recoveryTime)}（已暂停）`)
        }
      }

      /**
       * 缓冲模式：从 B站 CDN 下载完整 m4s 流到 IndexedDB，缓存命中时直接复用。
       *
       * 实际逻辑委托给组件作用域的 fetchBlobsForBufferModeLocal（已提升），
       * 此处直接复用，避免与 useBilibiliQuality 的清晰度切换路径实现重复。
       */
      const newState = buildNewState(resolved)
      // 写入 store 前复查代际：过期则不覆盖新流程的状态
      if (!isCurrent()) return

      // 缓冲模式：在 attach 前先下载完整 m4s 流到 IndexedDB
      let blobs: { videoBlob: Blob; audioBlob: Blob } | undefined
      if (newState.bufferMode) {
        try {
          blobs = await fetchBlobsForBufferModeLocal(newState, movie)
        } catch {
          if (isCurrent()) {
            // 缓冲失败已通过 message.error 提示，重置状态允许用户重试
            resetForRetry('缓冲下载失败')
          }
          return
        }
      }

      void applyAndRecover(newState, blobs).catch(async (err: unknown) => {
        // 已被新加载取代：失败无需处理（新流程自管理状态）
        if (!isCurrent()) return
        // MSE attach 失败时必须释放 suppressEventsRef，否则房主端
        // play/pause/seek/timeupdate 事件全部被吞，broadcastState 永不调用，
        // 导致观众端永久黑屏。
        console.error('[useWatchTogether] applySourceToVideo 失败:', err)

        // 房主刷新恢复 + 复用旧 B站 URL 失败（通常 403/404 deadline 过期）：
        // 回退到重新解析 B站 获取最新 URL，attach 后再次 applyAndRecover。
        // 非 B站 源或非 recovery 路径不回退（错误大概率不会自愈）。
        if (resolved.reusedRecoveryUrl) {
          console.log('[useWatchTogether] 复用旧 B站 URL 失败，回退到重新解析')
          try {
            // 旧 URL 已失效（403/404 deadline 过期），必须绕过解析缓存强制取新地址
            const reResolved = await resolveOnline(true)
            if (!isCurrent()) return
            if (reResolved.acceptQuality?.length) {
              quality.setAvailableQualities(reResolved.acceptQuality)
            }
            quality.setCurrentQuality(
              reResolved.currentQn ?? reResolved.acceptQuality?.[0]?.id ?? null
            )

            const reResolvedState = buildNewState(reResolved)

            // 缓冲模式重新解析时也需要重新下载 m4s
            let reBlobs: { videoBlob: Blob; audioBlob: Blob } | undefined
            if (reResolvedState.bufferMode) {
              try {
                reBlobs = await fetchBlobsForBufferModeLocal(
                  reResolvedState,
                  movie
                )
              } catch {
                if (isCurrent()) {
                  resetForRetry('缓冲下载失败')
                }
                return
              }
            }

            await applyAndRecover(reResolvedState, reBlobs)
            return
          } catch (retryErr) {
            if (!isCurrent()) return
            console.error('[useWatchTogether] 回退重新解析失败:', retryErr)
            const retryMsg =
              retryErr instanceof Error ? retryErr.message : 'B站视频解析失败'
            message.error(retryMsg)
            resetForRetry(retryMsg)
            return
          }
        }

        // 非回退路径：报错并允许重试
        const errMsg = err instanceof Error ? err.message : '视频源加载失败'
        message.error(errMsg)
        resetForRetry(errMsg)
      })
    }

    void loadMovie()
  }, [
    currentMovieId,
    movies,
    movieSettingsOperations,
    canEditRuntime,
    isHost,
    runtimeSession,
    videoRef,
    setWatchTogether,
    applySourceToVideo,
    broadcastState,
    sendControl,
    quality,
    suppressEventsRef,
    fetchBlobsForBufferModeLocal,
    retryToken,
  ])

  // currentMovieId 被清空（删除当前播放影片等场景）时，立即暂停视频并清理媒体资源，
  // 避免已删除的影片继续在播放器中播放。房主与观众端均生效。
  useEffect(() => {
    if (currentMovieId !== null || useRoomStore.getState().watchTogether.isPreview) return
    ++loadSeqRef.current
    downloadAbortRef.current?.abort()
    const video = videoRef.current
    if (video) {
      suppressEventsRef.current = true
      video.pause()
      video.removeAttribute('src')
      video.load()
      suppressEventsRef.current = false
    }
    cleanupMedia()
    lastLoadedMovieRef.current = null
    lastSuccessfulMovieRef.current = null
    failedLoadMovieIdsRef.current.clear()
  }, [currentMovieId, cleanupMedia, videoRef, suppressEventsRef])

  // 组件卸载或切换房间时释放 MSE blob URL 与音频同步资源
  useEffect(() => {
    return () => {
      cleanupMedia()
    }
  }, [cleanupMedia])

  // 房间关闭 / 断连媒体停止（RoomPage 收到 room-closed / disconnect 后
  // dispatch，见 lib/mediaTeardown）：full=true 彻底停流防服务端空转代理；
  // full=false 仅暂停，保留引擎与进度，重连后由同步流程恢复。
  useEffect(() => {
    const handleTeardown = (e: Event) => {
      const detail = (e as CustomEvent<RoomMediaTeardownDetail>).detail
      const full = detail?.full ?? true
      const video = videoRef.current
      if (video) {
        video.pause()
        if (full) {
          // 先释放引擎/blob URL，再清空 src 并 load()，终止浏览器网络栈拉流
          cleanupMedia()
          video.removeAttribute('src')
          video.load()
        }
      }
      downloadAbortRef.current?.abort()
    }
    window.addEventListener(ROOM_MEDIA_TEARDOWN_EVENT, handleTeardown)
    return () =>
      window.removeEventListener(ROOM_MEDIA_TEARDOWN_EVENT, handleTeardown)
  }, [cleanupMedia, videoRef])

  // Bug #14 修复：B站 CDN 地址 deadline 过期后，MSE 流式下载 fetch 会返回 403，
  // 播放器进入 stalled 状态。监听 video 的 stalled/error 事件，
  // 房主端自动触发 reloadBilibili 重新解析新地址（带去抖动 + 冷却 + 累计上限）。
  // 治理策略（防重试风暴）：
  // - 冷却时间指数退避：10s → 20s → 40s → 60s（封顶），且用 ref 保存，
  //   避免 effect 因依赖变化重订阅时冷却被归零绕过
  // - 连续自动重载达上限（3 次）后停止自动重试并提示一次，等待用户手动处理
  // - 计数在换影片（loadMovie effect）时重置
  useEffect(() => {
    if (!isHostRef.current) return
    const video = videoRef.current
    if (!video) return

    const state = useRoomStore.getState().watchTogether
    if (state.isLive || state.sourceType !== 'bilibili') return

    const MAX_AUTO_RELOADS = 3
    if (isEmbeddedBilibiliHost()) {
      return attachNativeStallRecovery({
        video,
        read: () => {
          const store = useRoomStore.getState()
          const current = store.watchTogether
          const movieId = store.currentMovieId
          return {
            key: `${store.roomSessionRevision}|${movieId}|${current.cid}|${current.sourceUrl}`,
            eligible: isHostRef.current && store.roomId === roomId && store.mode === 'watch-together' &&
              current.sourceType === 'bilibili' && !current.isPreview && movieId != null &&
              getBilibiliParseOptions(movieId).cliEnabled && !!getPlaybackCliProxyUrl() &&
              current.isPlaying && video.isConnected && !video.paused && !video.ended &&
              !video.seeking && !wasUserPaused(video) && !suppressEventsRef.current,
          }
        },
        recover: recoverNativePlayback,
        onError: error => message.warning(error.message),
      })
    }
    const BASE_COOLDOWN_MS = 10000
    const MAX_COOLDOWN_MS = 60000

    let debounceTimer: ReturnType<typeof setTimeout> | null = null

    const triggerReload = () => {
      const current = useRoomStore.getState().watchTogether
      if (suppressEventsRef.current || isReloadingBilibiliRef.current ||
        current.isLive || current.sourceType !== 'bilibili' || current.bufferMode) return
      if (autoReloadCountRef.current >= MAX_AUTO_RELOADS) {
        if (!autoReloadNotifiedRef.current) {
          autoReloadNotifiedRef.current = true
          message.warning(
            '自动重载已达上限，视频仍无法播放，请手动重载、切换清晰度或更换影片'
          )
        }
        return
      }
      // 指数退避冷却：按已重载次数拉长间隔
      const cooldown = Math.min(
        BASE_COOLDOWN_MS * 2 ** autoReloadCountRef.current,
        MAX_COOLDOWN_MS
      )
      const now = Date.now()
      if (now - lastAutoReloadAtRef.current < cooldown) {
        return
      }
      lastAutoReloadAtRef.current = now
      autoReloadCountRef.current += 1
      void reloadBilibili()
    }

    const handleStalled = () => {
      if (suppressEventsRef.current) return
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(triggerReload, 5000)
    }
    const handleError = () => {
      if (suppressEventsRef.current) return
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(triggerReload, 2000)
    }

    video.addEventListener('stalled', handleStalled)
    video.addEventListener('error', handleError)

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      video.removeEventListener('stalled', handleStalled)
      video.removeEventListener('error', handleError)
    }
  }, [
    videoRef,
    roomId,
    isHost,
    recoverNativePlayback,
    reloadBilibili,
    suppressEventsRef,
    watchTogether.sourceType,
    watchTogether.sourceUrl,
  ])

  useEffect(() => {
    if (!isHost) return
    const scope = `${roomId}|${currentMovieId}`
    if (deadlineRenewalRef.current.scope !== scope) {
      deadlineRenewalRef.current = {
        scope, pending: false, attempts: 0, lastAttempt: 0,
        stableSince: Date.now(), stableTime: videoRef.current?.currentTime ?? 0, lastSource: '',
      }
    }
    const renewal = deadlineRenewalRef.current
    let disposed = false
    const check = () => {
      const video = videoRef.current
      const store = useRoomStore.getState()
      const state = store.watchTogether
      if (disposed || !video?.isConnected || !isHostRef.current || store.roomId !== roomId ||
        state.isLive || state.sourceType !== 'bilibili' || state.bufferMode || state.isPreview ||
        suppressEventsRef.current || isReloadingBilibiliRef.current || renewal.pending) return
      const source = `${state.sourceUrl}|${state.audioUrl ?? ''}`
      if (source !== renewal.lastSource) {
        renewal.lastSource = source
        renewal.stableSince = Date.now()
        renewal.stableTime = video.currentTime
      }
      const expiring = isBilibiliUrlExpiring(state.sourceUrl) || isBilibiliUrlExpiring(state.audioUrl ?? '')
      if (!expiring) {
        if (!video.error && !video.paused && Date.now() - renewal.stableSince >= 15_000 && video.currentTime > renewal.stableTime + 2) {
          renewal.attempts = 0
          autoReloadCountRef.current = 0
          autoReloadNotifiedRef.current = false
        }
        return
      }
      if (renewal.attempts >= 3 || Date.now() - renewal.lastAttempt < 30_000) return
      renewal.lastAttempt = Date.now()
      renewal.attempts++
      renewal.pending = true
      void reloadBilibili().finally(() => { renewal.pending = false })
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') check() }
    const timer = setInterval(check, 10_000)
    const video = videoRef.current
    video?.addEventListener('timeupdate', check)
    document.addEventListener('visibilitychange', onVisibility)
    check()
    return () => {
      disposed = true
      clearInterval(timer)
      video?.removeEventListener('timeupdate', check)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [isHost, roomId, currentMovieId, reloadBilibili, videoRef, suppressEventsRef])

  /**
   * 房主端：播放预览源（不写入影片列表，直接加载并广播给观众）。
   * 用于 ani-subs / Kazumi 等番剧源选集后的实时播放。
   */
  const previewPlay = useCallback(
    (params: PreviewPlayRequest) => {
      const video = videoRef.current
      if (!video || !isHostRef.current) return

      // 预览即新的加载代际：使进行中的 loadMovie / reloadBilibili 过期，
      // 避免它们迟到完成后覆盖预览源
      const seq = ++loadSeqRef.current
      downloadAbortRef.current?.abort()
      const session = useRoomStore.getState().roomSessionRevision
      const server = getApiUrl()
      const current = () => loadSeqRef.current === seq && isHostRef.current && useRoomStore.getState().roomSessionRevision === session &&
        useRoomStore.getState().roomId === roomId && getApiUrl() === server && useRoomStore.getState().watchTogether.isPreview === true
      // 新代际重置旧抑制（计数清零防悬挂）
      resetSuppression(suppressEventsRef)

      const newState: WatchTogetherState = {
        sourceUrl: params.url,
        sourceType: params.sourceType || 'anime',
        audioUrl: params.audioUrl,
        format: params.format,
        videoCodec: params.videoCodec,
        audioCodec: params.audioCodec,
        isPlaying: true,
        currentTime: 0,
        playbackRate: getRoomPlaybackRate(),
        duration: params.duration ?? 0,
        headers: params.headers,
        // 预览源同样遵循影片级浏览器播放引擎开关（添加面板统一传入）
        playsvideoEnabled: params.playsvideoEnabled !== false,
        noProxyFallback: params.noProxyFallback,
        isPreview: true,
        previewTitle: params.title,
      }

      setWatchTogether(newState)
      // 清除当前影片标记，避免 loadMovie effect 触发覆盖预览源
      setCurrentMovieId(null)

      suppressEventsRef.current = true
      void applySourceToVideo(video, newState)
        .then(() => {
          if (!current()) return
          video.currentTime = 0
          const playbackRate = restoreRoomPlaybackRate(video)
          if (video.paused) {
            void safePlay(video)
          }
          // 广播给观众
          broadcastState({ ...newState, playbackRate })
          // 通过专用事件通知观众加载预览源
          socket?.emit('play-preview-source', {
            roomId,
            source: {
              url: params.url,
              title: params.title,
              sourceType: params.sourceType,
              format: params.format,
              audioUrl: params.audioUrl,
              videoCodec: params.videoCodec,
              audioCodec: params.audioCodec,
              headers: params.headers,
              duration: params.duration,
              playsvideoEnabled: newState.playsvideoEnabled,
              noProxyFallback: newState.noProxyFallback,
            },
          })
        })
        .catch((err: unknown) => {
          if (!current()) return
          console.error('[useWatchTogether] previewPlay 加载失败:', err)
          message.error(err instanceof Error ? err.message : '预览源加载失败')
        })
        .finally(() => {
          if (loadSeqRef.current === seq) suppressEventsRef.current = false
        })
    },
    [
      videoRef,
      setWatchTogether,
      setCurrentMovieId,
      applySourceToVideo,
      broadcastState,
      socket,
      roomId,
      suppressEventsRef,
    ]
  )

  // 监听 pendingPreviewPlay：由 MoviePushPanel 等外部组件触发，
  // 通过 store 解耦后在此消费，调用内部 previewPlay 执行实际加载与广播。
  // 捕获后立即清除 pending，防止 previewPlay 内部 setWatchTogether
  // 触发重新渲染导致 effect 重复触发、多次 applySourceToVideo 并发。
  useEffect(() => {
    if (!pendingPreviewPlay) return
    const payload = pendingPreviewPlay
    setPendingPreviewPlay(null)
    previewPlay(payload)
  }, [pendingPreviewPlay, previewPlay, setPendingPreviewPlay])

  return {
    watchTogether,
    setWatchTogether,
    videoRef,
    isHost,
    broadcastState,
    sendControl,
    forceSync,
    suppressEventsRef,
    applySourceToVideo,
    cleanupMedia,
    reloadVideo,
    previewPlay,
    // 清晰度相关
    currentQuality: quality.currentQuality,
    availableQualities: quality.availableQualities,
    isSwitchingQuality: quality.isSwitchingQuality,
    changeQuality,
    // B站 解析进度
    isResolving,
    // B站 重新解析
    reloadBilibili,
    // 影片加载失败信息与手动重试（供 UI 显示"重试"入口）
    loadMovieError,
    retryLoadMovie,
    // 轨道同步（合并事件）
    broadcastDanmakuTrackChange,
    broadcastSubtitleTrackChange,
    setSubtitleTrackIndex,
    subtitleTrackIndex,
    danmakuTrackId,
    onDanmakuTrackChange,
    onSubtitleTrackChange,
  }
}
