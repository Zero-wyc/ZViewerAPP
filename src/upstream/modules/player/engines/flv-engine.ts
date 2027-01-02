/**
 * FLV 引擎：通过 flv.js 将 FLV 流挂载到 <video> 元素。
 *
 * 两种模式：
 * - **VOD**（默认）：isLive=false，attach 在 metadata 就绪后 resolve。
 * - **直播**（source.isLive）：isLive=true + 延迟追赶 + SourceBuffer
 *   自动清理；停流或网络错误先按指数退避重连，再持续低频重试，
 *   重连状态经 source.flvRuntimeEvents 上报给 UI 层——
 *   屏幕共享 FlvPlayer（ArtPlayer 壳）与本引擎共用同一条拉流路径，
 *   不再各自持有一份 flv.js 实例管理。
 *
 * cleanup 完整卸载 flv 实例（pause → unload → detach → destroy）。
 */
import flvjs from 'flv.js'
import mpegts from 'mpegts.js'
import type {
  PlayerEngine,
  PlayerSource,
  EngineAttachResult,
  FlvRuntimeEvents,
} from '../types'
import { resetVideoElement, waitForMetadata } from '../utils'
import { buildProxyUrl, isCliProxyUrl, resolveProxyUrl } from '../services/url-proxy'
import { isIosMseFlvRuntime } from '../../../../platform/mediaCapabilities'

interface FlvLikePlayer {
  on(event: string, listener: (...args: any[]) => void): void
  attachMediaElement(el: HTMLMediaElement): void
  load(): void
  unload(): void
  play(): Promise<void> | void
  pause(): void
  detachMediaElement(): void
  destroy(): void
}

interface FlvBackend {
  Events: {
    ERROR: string
    MEDIA_INFO: string
    STATISTICS_INFO: string
    LOADING_COMPLETE: string
  }
  isSupported(): boolean
  createPlayer(
    mediaDataSource: { type: string; url: string; isLive?: boolean; cors?: boolean },
    config?: Record<string, unknown>
  ): FlvLikePlayer
}

function selectFlvBackend(): FlvBackend {
  if (typeof isIosMseFlvRuntime === 'function' && isIosMseFlvRuntime() && typeof mpegts !== 'undefined') {
    return mpegts as unknown as FlvBackend
  }
  return flvjs as unknown as FlvBackend
}

/** 快速恢复之后保持低频重试，直到房间离线使播放器卸载。 */
const LIVE_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000]
const LIVE_RETRY_INTERVAL_MS = 10000
const LIVE_MAX_LATENCY_SECONDS = 1.5
const LIVE_TARGET_LATENCY_SECONDS = 0.5

/** 直播模式 flv.js 配置（原 screen-sharing FlvPlayer 的行为对等迁移）。 */
function buildLiveConfig(): Record<string, unknown> {
  return {
    enableWorker: false,
    enableStashBuffer: true,
    stashInitialSize: 256,
    // 自动清理已播放的 SourceBuffer，防止内存膨胀
    autoCleanupSourceBuffer: true,
    autoCleanupMaxBackwardDuration: 8,
    autoCleanupMinBackwardDuration: 4,
  }
}

export const flvEngine: PlayerEngine = {
  type: 'flv',

  async attach(
    video: HTMLVideoElement,
    source: PlayerSource
  ): Promise<EngineAttachResult> {
    source.signal?.throwIfAborted()
    const backend = selectFlvBackend()
    if (!backend.isSupported()) {
      throw new Error('当前浏览器不支持 FLV 播放且 flv.js / mpegts.js 不可用')
    }

    resetVideoElement(video)

    const isLive = source.isLive === true
    // 统一代理策略：由 url-proxy.ts 根据 URL 特征与源格式决定。
    // 直播选「直链」时这里拿到的就是 CDN 原地址，下面为它准备一条代理回退路径。
    const targetUrl = resolveProxyUrl(
      source.url,
      source.headers,
      source.format,
      { noProxyFallback: source.noProxyFallback, liveDirect: isLive && source.liveDirect === true }
    )
    const direct =
      isLive && source.liveDirect === true && targetUrl === source.url
    const proxyFallbackUrl = direct && source.noProxyFallback !== true
      ? source.liveProxyFallbackUrl ?? (isCliProxyUrl(source.url) ? null : buildProxyUrl(source.url))
      : null

    let player: FlvLikePlayer | null = null
    let disposeLive: (() => void) | null = null
    let destroyed = false

    const teardown = (instance: FlvLikePlayer) => {
      try {
        instance.pause()
        instance.unload()
        instance.detachMediaElement()
        instance.destroy()
      } catch {
        /* ignore */
      }
    }

    /**
     * 创建并挂载一个 flv.js 实例。
     *
     * 直播直连失败时会被再次调用（换成代理地址重建），因此实例与事件监听
     * 都放在闭包里，由 cleanup 销毁「当前这一个」。
     */
    const start = (url: string, viaProxy: boolean) => {
      if (destroyed) return
      disposeLive?.()
      disposeLive = null
      if (player) {
        teardown(player)
        player = null
      }

      const next = backend.createPlayer(
        {
          type: 'flv',
          url,
          isLive,
          cors: true,
        },
        isLive ? buildLiveConfig() : { enableWorker: false, lazyLoad: false }
      )
      player = next

      if (isLive) {
        disposeLive = attachLiveHandlers(
          video,
          next,
          source.flvRuntimeEvents ?? {},
          // 直连专属：连续两次拉流失败即回退服务器中转（仅尝试一次）
          !viaProxy && proxyFallbackUrl
            ? () => {
                start(proxyFallbackUrl, true)
                return true
              }
            : undefined,
          backend.Events
        )
      }

      next.attachMediaElement(video)
      next.load()
    }

    const destroy = () => {
      if (destroyed) return
      destroyed = true
      source.signal?.removeEventListener('abort', destroy)
      disposeLive?.()
      disposeLive = null
      if (player) {
        teardown(player)
        player = null
      }
    }

    source.signal?.addEventListener('abort', destroy, { once: true })
    start(targetUrl, !direct)

    // A viewer may join during the server's offline grace period. Live readiness
    // comes from runtime events; expose cleanup without waiting for initial media.
    if (source.isLive) return { cleanup: destroy }

    try {
      await waitForMetadata(video, source.attachTimeoutMs ?? 30000, source.signal)
    } catch (err) {
      destroy()
      throw err
    }

    source.signal?.removeEventListener('abort', destroy)
    return { cleanup: destroy }
  },
}

/**
 * 直播模式事件接线：flv.js 实例事件 → FlvRuntimeEvents 出口 + 内部重连。
 *
 * - ERROR / LOADING_COMPLETE：指数退避重连，随后低频等待推流恢复；
 * - MEDIA_INFO / loadedmetadata：重连成功计数复位 + onReady；
 * - STATISTICS_INFO：原始网络层统计转发（fps 由消费方计算）；
 *
 * @returns 清理函数：移除 video 元素监听与重连定时器（destroy 时调用）。
 */
function attachLiveHandlers(
  video: HTMLVideoElement,
  player: FlvLikePlayer,
  events: FlvRuntimeEvents,
  /** 直连线路的回退出口：返回 true 表示已换代理地址重建播放器 */
  fallbackToProxy?: () => boolean,
  eventNames: FlvBackend['Events'] = (flvjs as unknown as FlvBackend).Events
): () => void {
  let retryCount = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let fallback = fallbackToProxy

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const chaseLiveEdge = () => {
    if (disposed || video.paused || video.seeking || video.readyState < 2) return
    try {
      const ranges = video.buffered
      if (ranges.length === 0) return
      const last = ranges.length - 1
      const start = ranges.start(last)
      const edge = ranges.end(last)
      const current = video.currentTime
      if (!Number.isFinite(start) || !Number.isFinite(edge) || !Number.isFinite(current)) return
      if (edge - current <= LIVE_MAX_LATENCY_SECONDS) return
      const target = Math.max(start, edge - LIVE_TARGET_LATENCY_SECONDS)
      if (target > current + 0.25) video.currentTime = target
    } catch {
      // Buffered ranges can change while MSE is appending or cleaning segments.
    }
  }

  const scheduleRetry = (errorType: string, errorDetail: string) => {
    if (disposed || retryTimer !== null) return

    // 直连线路：连续两次拉流失败，基本可判定该 CDN 节点拒绝浏览器直连
    // （CORS / Referer / 边缘节点策略差异），换服务器中转重建一次。
    // 只尝试一次：代理再失败就是上游问题了，走正常重连节奏。
    if (retryCount >= 2 && fallback) {
      const rebuild = fallback
      fallback = undefined
      console.warn('[flv-engine] 直播直连连续失败，回退服务器中转')
      if (rebuild()) {
        disposed = true
        clearRetryTimer()
        return
      }
    }

    const delay = LIVE_RETRY_DELAYS_MS[retryCount] ?? LIVE_RETRY_INTERVAL_MS
    retryCount += 1
    console.log(
      `[flv-engine] live stream error (${errorType}/${errorDetail}), retry ${retryCount} in ${delay}ms`
    )
    events.onRetrying?.(retryCount, Number.POSITIVE_INFINITY)
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed) return
      try {
        player.unload()
        player.load()
        const ret = player.play()
        if (ret && typeof ret.catch === 'function') ret.catch(() => {})
      } catch {
        scheduleRetry('reconnect', 'failed')
      }
    }, delay)
  }
  player.on(eventNames.ERROR, scheduleRetry)

  const handleReady = () => {
    if (disposed) return
    clearRetryTimer()
    retryCount = 0
    chaseLiveEdge()
    events.onReady?.()
  }
  player.on(eventNames.MEDIA_INFO, handleReady)
  video.addEventListener('loadedmetadata', handleReady)

  player.on(eventNames.STATISTICS_INFO, (info: Record<string, unknown>) => {
    if (disposed) return
    events.onStatistics?.({
      speed: (info.speed as number) ?? 0,
      decodedFrames: (info.decodedFrames as number) ?? 0,
      droppedFrames: (info.droppedFrames as number) ?? 0,
    })
  })

  player.on(eventNames.LOADING_COMPLETE, () => {
    if (disposed) return
    console.warn('[flv-engine] live loading complete (stream ended)')
    events.onStreamEnd?.()
    scheduleRetry('stream', 'ended')
  })

  video.addEventListener('timeupdate', chaseLiveEdge)

  return () => {
    disposed = true
    clearRetryTimer()
    video.removeEventListener('timeupdate', chaseLiveEdge)
    video.removeEventListener('loadedmetadata', handleReady)
  }
}
