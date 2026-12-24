import { useEffect, useRef } from 'react'
import type { RefObject, MutableRefObject } from 'react'
import { useSocket } from '@/hooks/useSocket'
import { message } from '@/components/ui/message'
import { useRoomStore } from '@/store/roomStore'
import type {
  WatchTogetherState,
  StatePayload,
  ControlPayload,
  SyncHeartbeatPayload,
  ViewerStateReceiver,
} from '../types'
import { SOCKET_EVENT } from '../constants'
import { safePlay } from '../safePlay'
import { ensureLivePlaying } from '../live-start'
import { isPlaybackSessionCurrent } from '../playbackIdentity'
import { normalizePlaybackRate } from '../services/playback-rate'
import {
  executeSeek,
  seekToResumeTime,
  restoreStateSnapshot,
  isSameMediaSource,
  shouldSoftSync,
  getCatchUpRate,
  getAdaptiveSeekThreshold,
} from '../services'
import type { SeekToResult } from '../services'
import {
  fetchBlobsForBufferMode,
  DownloadError,
  UrlExpiredError,
  DownloadAbortedError,
} from '@/modules/player/services/buffer-mode'

export interface UseViewerStateSyncOptions {
  refreshRef: MutableRefObject<(() => void) | null>
  roomId: string
  isHostRef: MutableRefObject<boolean>
  videoRef: RefObject<HTMLVideoElement>
  suppressEventsRef: MutableRefObject<boolean>
  setWatchTogether: (state: WatchTogetherState) => void
  applySourceToVideo: (
    video: HTMLVideoElement,
    state: WatchTogetherState,
    startTime?: number,
    blobs?: { videoBlob: Blob; audioBlob: Blob }
  ) => Promise<void>
  /** seek 到目标时间（MSE 流不重建 MediaSource，由 useVideoSource 提供） */
  seekTo: (video: HTMLVideoElement, targetTime: number) => Promise<SeekToResult>
  /** MSE seek 失败时调用（如 video.error），用 forceReload 重新加载 */
  reloadVideo: (video: HTMLVideoElement) => Promise<void>
}

export type UseViewerStateSyncReturn = MutableRefObject<ViewerStateReceiver | null>

/**
 * 观众状态同步 Hook：接收房主的 `watch-together-state` 与 `watch-together-control` 事件，
 * 并应用到本地 video 元素。
 *
 * v3 重构（解决观众端频繁卡顿）：
 *
 * 1. **分离字段同步**：
 *    旧实现每次收到 state 都执行 applySourceToVideo + currentTime 设置 + play/pause，
 *    即使 sourceUrl / isPlaying / playbackRate 都没变也会强制设置 currentTime，
 *    导致视频每 500ms 被打断一次。
 *    新实现按字段变化类型决定操作：
 *    - 源或策略变化 → applySourceToVideo（含完整同步）
 *    - isPlaying 变化 → play/pause
 *    - playbackRate 变化 → 设置 playbackRate
 *    - currentTime 不再单独设置（由 host-heartbeat 校正）
 *
 * 2. **串行化 applySourceToVideo（Bug #8 修复）**：
 *    广播、ACK 和预览统一串行处理；pendingStateRef 仅保留最新状态。
 *
 * 3. **进度校正由 host-heartbeat 驱动**：
 *    收到 state 时不再设置 currentTime，进度校正完全由 useViewerHeartbeat 处理
 *    （差异 > SEEK_FOLLOW_THRESHOLD=3s 才 seek，小差异让视频自然播放）。
 *
 * 4. **seek 到未缓冲区域的 MSE seek**：
 *    观众端跟随房主 seek 时（通过 control 事件），若目标位置不在缓冲范围内且为 MSE 流，
 *    调用 executeSeek → 引擎 seekTo（不重建媒体源）。用 isReloadingRef 锁防止并发。
 */
function currentMediaIdentity(): string {
  const room = useRoomStore.getState()
  return room.roomSessionRevision + '|' + room.currentMovieId + '|' + room.watchTogether.sourceUrl
}

export function useViewerStateSync({
  roomId,
  isHostRef,
  videoRef,
  suppressEventsRef,
  setWatchTogether,
  applySourceToVideo,
  seekTo,
  reloadVideo,
  refreshRef,
}: UseViewerStateSyncOptions): UseViewerStateSyncReturn {
  const { socket } = useSocket()
  const receiverRef = useRef<ViewerStateReceiver | null>(null)
  useEffect(() => {
    if (!socket || isHostRef.current) return
    let disposed = false
    // Each subscription owns its queue; completion from an old room cannot drain a new one.
    const lastAppliedStateRef = { current: null as WatchTogetherState | null }
    const isApplyingRef = { current: false }
    const pendingStateRef = { current: null as {
      state: WatchTogetherState; force: boolean; selection: ReturnType<typeof useRoomStore.getState>
    } | null }
    const isReloadingRef = { current: false }
    const lastAppliedIsPlayingRef = { current: null as boolean | null }
    const lastAppliedPlaybackRateRef = { current: null as number | null }
    const downloadAbortRef = { current: null as AbortController | null }
    const lastSeqRef = { current: 0 }
    const receiver: ViewerStateReceiver = { revision: 0, receive: payload => handleState(payload) }
    receiverRef.current = receiver

    /**
     * 应用状态变化：按字段分离同步，避免不必要的操作导致视频卡顿。
     *
     * @param state 房主广播的完整状态
     * @param isSourceChange 源或策略是否不同于已成功应用的状态
     */
    const applyStateChanges = async (
      state: WatchTogetherState,
      isSourceChange: boolean,
      forceSync: boolean,
      selection: ReturnType<typeof useRoomStore.getState>
    ) => {
      const video = videoRef.current
      if (!video || disposed || state.sourceUrl !== useRoomStore.getState().watchTogether.sourceUrl) return
      const current = () => !disposed && !isHostRef.current &&
        isPlaybackSessionCurrent(selection, useRoomStore.getState(), state) &&
        isSameMediaSource(state, useRoomStore.getState().watchTogether)
      if (!current()) return

      // 1. 源或策略变化 → applySourceToVideo（含完整同步）
      if (isSourceChange) {
        // 缓冲模式：先下载完整 m4s 到 IndexedDB，再用 blob URL 播放
        // 避免播放过程中 B站 URL 过期或网络波动导致卡顿
        let blobs: { videoBlob: Blob; audioBlob: Blob } | undefined
        if (state.bufferMode) {
          // 取消上一个未完成的下载（切换影片时常见竞态）
          if (downloadAbortRef.current) {
            downloadAbortRef.current.abort()
          }
          const controller = new AbortController()
          downloadAbortRef.current = controller

          const setBufferProgress = useRoomStore.getState().setBufferProgress
          setBufferProgress({
            downloaded: 0,
            total: 1,
            title: state.previewTitle || '当前视频',
          })

          try {
            const result = await fetchBlobsForBufferMode({
              state,
              title: state.previewTitle,
              onProgress: (p) => setBufferProgress(p),
              signal: controller.signal,
            })
            blobs = { videoBlob: result.videoBlob, audioBlob: result.audioBlob }
          } catch (err) {
            if (!current() || controller.signal.aborted) return
            if (err instanceof DownloadAbortedError) {
              console.log('[useViewerStateSync] 缓冲下载已取消')
            } else if (err instanceof UrlExpiredError) {
              message.error('B站 URL 已过期，请等待房主重新解析')
            } else if (err instanceof DownloadError) {
              message.error(`缓冲下载失败: ${err.message}`)
            } else {
              console.error('[useViewerStateSync] 缓冲下载失败:', err)
              message.error('缓冲下载失败，请等待房主重新广播')
            }
            // 缓冲失败：不应用源（避免半成品导致黑屏），等待房主重新广播
            // 但需要释放 suppressEventsRef 与 isApplyingRef，否则后续事件被吞
            // A failed/cancelled download is never recorded as an applied source.
            return
          } finally {
            if (downloadAbortRef.current === controller) {
              downloadAbortRef.current = null
              setBufferProgress(null)
            }
          }
        }

        // 传入 state.currentTime 作为 startTime：DASH 引擎从该时间对应
        // 的字节位置开始下载，而非从文件头顺序下载到目标位置才播放
        // （房主切清晰度/换片时观众从房主当前进度起播，避免长缓冲）。
        if (!current()) return
        // The old loader is about to be replaced; even a later revert must reattach.
        lastAppliedStateRef.current = null
        await applySourceToVideo(
          video,
          state,
          state.isLive === true ? undefined : state.currentTime || undefined,
          blobs
        )
        // applySourceToVideo 后视频元素可能已替换，重新获取
        const currentVideo = videoRef.current
        if (!currentVideo || !current()) return
        if (state.isLive === true && currentVideo.playbackRate !== 1) {
          currentVideo.playbackRate = 1
        }

        // 源变化时完整同步所有字段。
        // attach 刚完成时 seekable 可能还没覆盖目标，直接写 currentTime 会被丢弃，
        // 观众一进房就从头播（服务端 v5.4.5）：等就绪后写入并回读校验。
        if (state.isLive !== true && Number.isFinite(state.currentTime) && state.currentTime > 0 &&
          Math.abs(currentVideo.currentTime - state.currentTime) > 0.05) {
          const seeked = await seekToResumeTime(currentVideo, state.currentTime)
          if (!current() || videoRef.current !== currentVideo) return
          if (!seeked) console.warn('[useViewerStateSync] 恢复进度定位失败:', state.currentTime)
        }
        // A rate control may have arrived while the source was loading.
        const selectedRate = useRoomStore.getState().watchTogether.playbackRate
        if (!state.isLive && selectedRate > 0 && currentVideo.playbackRate !== selectedRate) {
          currentVideo.playbackRate = selectedRate
        }
        if (state.isPlaying && currentVideo.paused) {
          // 直播 attach 完往往还没首帧，play() 会被拒；交给兜底等 canplay 再起播
          if (state.isLive === true) ensureLivePlaying(currentVideo)
          else void safePlay(currentVideo)
        } else if (!state.isPlaying && !currentVideo.paused) {
          currentVideo.pause()
        }

        // 更新缓存
        lastAppliedStateRef.current = state
        lastAppliedIsPlayingRef.current = state.isPlaying
        if (!state.isLive && selectedRate > 0) {
          lastAppliedPlaybackRateRef.current = selectedRate
        }
        return
      }

      // 2. 非 sourceUrl 变化：按字段分离同步
      // 2.1 isPlaying 变化 → play/pause
      if (lastAppliedIsPlayingRef.current !== state.isPlaying) {
        if (state.isPlaying && video.paused) {
          if (state.isLive === true) ensureLivePlaying(video)
          else void safePlay(video)
        } else if (!state.isPlaying && !video.paused) {
          video.pause()
        }
        lastAppliedIsPlayingRef.current = state.isPlaying
      }

      // 2.2 playbackRate 变化 → 设置 playbackRate
      if (lastAppliedPlaybackRateRef.current !== state.playbackRate || forceSync) {
        if (!state.isLive && state.playbackRate > 0) {
          if (video.playbackRate !== state.playbackRate) {
            video.playbackRate = state.playbackRate
          }
          lastAppliedPlaybackRateRef.current = state.playbackRate
        }
      }

      if (state.isLive !== true && forceSync && Number.isFinite(state.currentTime) && state.currentTime >= 0) {
        const done = await executeSeek({ video, targetTime: state.currentTime, state, seekTo,
          suppressEventsRef, isReloadingRef, onSeekFailed: reloadVideo })
        if (!done && current()) video.currentTime = state.currentTime
      }
      // 2.3 currentTime 不再单独设置（由 host-heartbeat 校正）
      // 进度校正由 useViewerHeartbeat 处理，避免高频 seek 卡顿
    }

    let applyingState: WatchTogetherState | null = null
    const handleState = (payload: StatePayload) => {
      if (disposed || isHostRef.current) return
      let missedBroadcast = false
      if (typeof payload.seq === 'number' && payload.seq > 0) {
        const lastSeq = lastSeqRef.current
        missedBroadcast = lastSeq > 0 && payload.seq > lastSeq + 1
        lastSeqRef.current = payload.seq
      }

      // v5.5.4 timestamps server-timeline broadcasts and only seeks on explicit force.
      const force = payload.force ?? (!payload.diff && payload.state.updatedAt === undefined)
      const room = useRoomStore.getState()
      const movie = payload.state.isPreview ? undefined : room.movies.find(m => m.id === room.currentMovieId)
      const rate = normalizePlaybackRate(payload.state.playbackRate)
      const state = restoreStateSnapshot(room.watchTogether, {
        ...payload.state,
        playbackRate: !payload.state.isLive && Number.isFinite(rate) && rate > 0 ? rate : 1,
        playsvideoEnabled: payload.state.playsvideoEnabled ?? movie?.playsvideoEnabled,
        noProxyFallback: payload.state.noProxyFallback ?? (movie?.directLink === true ? true : undefined),
      })

      // Store updates are desired state, never evidence that the loader applied a policy.
      receiver.revision++
      setWatchTogether(state)
      pendingStateRef.current = { state, force, selection: useRoomStore.getState() }
      if (missedBroadcast) refreshRef.current?.()
      // Cancel obsolete buffering, including a policy change at the same URL.
      if (downloadAbortRef.current && !isSameMediaSource(applyingState, state)) {
        downloadAbortRef.current.abort()
      }
      if (isApplyingRef.current) return
      isApplyingRef.current = true
      suppressEventsRef.current = true
      void (async () => {
        try {
          while (!disposed && !isHostRef.current && pendingStateRef.current) {
            const next = pendingStateRef.current
            pendingStateRef.current = null
            applyingState = next.state
            try {
              await applyStateChanges(next.state, !isSameMediaSource(lastAppliedStateRef.current, next.state), next.force, next.selection)
            } catch (err: unknown) {
              if (!disposed && isSameMediaSource(next.state, useRoomStore.getState().watchTogether)) {
                console.error('[useViewerStateSync] applyStateChanges failed:', err)
                message.error(err instanceof Error ? err.message : '视频源加载失败')
              }
            }
          }
        } finally {
          applyingState = null
          isApplyingRef.current = false
          suppressEventsRef.current = false
        }
      })()
    }

    const handleControl = (payload: ControlPayload) => {
      const video = videoRef.current
      if (!video || disposed || isHostRef.current) return
      const identity = currentMediaIdentity()
      if (useRoomStore.getState().watchTogether.isLive && ['seek', 'rate'].includes(payload.action)) return

      // seek 到未缓冲区域：交给 executeSeek 处理（内部管理锁 + suppressEventsRef）
      if (payload.action === 'seek' && typeof payload.value === 'number') {
        const targetTime = payload.value
        const state = useRoomStore.getState().watchTogether
        void executeSeek({
          video,
          targetTime,
          state,
          seekTo,
          suppressEventsRef,
          isReloadingRef,
          onSeekFailed: reloadVideo,
        }).then((didSeek) => {
          // 未触发 MSE seek 时执行普通 seek
          if (!didSeek && !disposed && !isHostRef.current && videoRef.current === video && identity === currentMediaIdentity()) {
            suppressEventsRef.current = true
            video.currentTime = targetTime
            suppressEventsRef.current = false
          }
        })
        return
      }

      // 普通控制：使用 suppressEventsRef 包围，防止本地事件回环
      suppressEventsRef.current = true
      try {
        if (payload.action === 'play') {
          void safePlay(video)
          lastAppliedIsPlayingRef.current = true
        } else if (payload.action === 'pause') {
          video.pause()
          lastAppliedIsPlayingRef.current = false
        } else if (payload.action === 'rate' && typeof payload.value === 'number') {
          const rate = normalizePlaybackRate(payload.value)
          if (!Number.isFinite(rate) || rate <= 0) return
          const state = useRoomStore.getState().watchTogether
          const pending = pendingStateRef.current
          if (pending) pending.state = { ...pending.state, playbackRate: rate }
          if (state.playbackRate !== rate) setWatchTogether({ ...state, playbackRate: rate })
          if (video.playbackRate !== rate) video.playbackRate = rate
          lastAppliedPlaybackRateRef.current = rate
        }
      } finally {
        suppressEventsRef.current = false
      }
    }

    socket.on(SOCKET_EVENT.STATE, handleState)
    socket.on(SOCKET_EVENT.CONTROL, handleControl)

    // 初始状态请求由 usePlaybackStateRequest 通过 ack 直接获取（不在此处重复 emit）

    return () => {
      disposed = true
      if (receiverRef.current === receiver) receiverRef.current = null
      lastAppliedStateRef.current = null
      pendingStateRef.current = null
      downloadAbortRef.current?.abort()
      socket.off(SOCKET_EVENT.STATE, handleState)
      socket.off(SOCKET_EVENT.CONTROL, handleControl)
    }
  }, [
    socket,
    roomId,
    videoRef,
    setWatchTogether,
    applySourceToVideo,
    seekTo,
    reloadVideo,
    suppressEventsRef,
    isHostRef,
    ])
  return receiverRef
}

/**
 * 观众心跳订阅 Hook：监听房主的 `host-heartbeat` 事件，
 * 用于进度校正与房主离线检测。
 *
 * v3 新增：之前观众端未订阅 host-heartbeat，导致：
 * - 房主在线时观众端无法校正进度漂移
 * - 房主心跳超时检测失效（虽然有 server-heartbeat 兜底）
 *
 * 行为：
 * - 收到 host-heartbeat 时，重置房主离线计时器
 * - 进度差异 > SEEK_FOLLOW_THRESHOLD（3s）时 seek 到房主进度
 * - 小差异不操作，让视频自然播放
 * - isPlaying 变化时同步 play/pause
 */
export function useViewerHeartbeat({
  isHostRef,
  videoRef,
  suppressEventsRef,
}: {
  isHostRef: MutableRefObject<boolean>
  videoRef: RefObject<HTMLVideoElement>
  suppressEventsRef: MutableRefObject<boolean>
}): void {
  const { socket } = useSocket()
  // seek 并发锁
  const isReloadingRef = useRef(false)
  // 缓存上次应用的 isPlaying，用于判断是否需要 play/pause
  const lastAppliedIsPlayingRef = useRef<boolean | null>(null)

  useEffect(() => {
    if (!socket || isHostRef.current) return

    const handleHeartbeat = (payload: {
      currentTime: number
      isPlaying: boolean
      playbackRate?: number
      suppressed?: boolean
    }) => {
      const video = videoRef.current
      if (!video || isHostRef.current) return
      if (suppressEventsRef.current) return

      // suppressed 标记的心跳仅存活检测，不用于状态同步
      if (payload.suppressed) return

      if (useRoomStore.getState().watchTogether.isLive) return
      // 从心跳提取 playbackRate（兼容旧版本缺失，缺省按 1x）
      const rate =
        typeof payload.playbackRate === 'number' && payload.playbackRate > 0
          ? normalizePlaybackRate(payload.playbackRate)
          : 1

      // isPlaying 变化时同步 play/pause
      if (lastAppliedIsPlayingRef.current !== payload.isPlaying) {
        suppressEventsRef.current = true
        if (payload.isPlaying && video.paused) {
          void safePlay(video)
        } else if (!payload.isPlaying && !video.paused) {
          video.pause()
        }
        lastAppliedIsPlayingRef.current = payload.isPlaying
        suppressEventsRef.current = false
      }

      // 进度校正：软同步 + 硬 seek 两阶段策略（P2-Opt#9）
      // 软同步区间：差异 > 阈值 但 ≤ HARD_SEEK_THRESHOLD_SEC → 调整 playbackRate 渐进追赶
      // 硬 seek 区间：差异 > HARD_SEEK_THRESHOLD_SEC → 直接跳转
      const diff = Math.abs(video.currentTime - payload.currentTime)
      const threshold = getAdaptiveSeekThreshold(rate)

      const catchUp = payload.isPlaying && shouldSoftSync(video.currentTime, payload.currentTime, rate)
      const targetRate = catchUp ? getCatchUpRate(rate) : rate
      if (video.playbackRate !== targetRate) video.playbackRate = targetRate
      if (diff > threshold && !catchUp) {
        const state = useRoomStore.getState().watchTogether
        const targetTime = payload.currentTime
        void executeSeek({
          video,
          targetTime,
          state,
          seekTo: async (_video, time) => {
            try {
              _video.currentTime = time
              return { success: true }
            } catch {
              return { success: false }
            }
          },
          suppressEventsRef,
          isReloadingRef,
        }).then((didSeek) => {
          if (!didSeek && !isHostRef.current && videoRef.current === video) {
            suppressEventsRef.current = true
            try {
              video.currentTime = targetTime
            } catch {
              // ignore
            }
            suppressEventsRef.current = false
          }
        })
      }
    }

    // 统一心跳协议（#14）：只监听 sync-heartbeat（source='host'）。
    // 后端同时转发旧 host-heartbeat 与新 sync-heartbeat，若两者都绑定会导致
    // 每条心跳被处理两遍（重复校正计算 + zustand 双倍 notify），故不再绑定旧事件。
    const handleSyncHeartbeat = (payload: SyncHeartbeatPayload) => {
      if (
        payload.source === 'host' &&
        typeof payload.currentTime === 'number'
      ) {
        handleHeartbeat({
          currentTime: payload.currentTime,
          isPlaying: !!payload.isPlaying,
          playbackRate: payload.playbackRate,
          suppressed: payload.suppressed,
        })
      }
    }
    socket.on(SOCKET_EVENT.SYNC_HEARTBEAT, handleSyncHeartbeat)
    return () => {
      socket.off(SOCKET_EVENT.SYNC_HEARTBEAT, handleSyncHeartbeat)
    }
  }, [socket, isHostRef, videoRef, suppressEventsRef])
}
