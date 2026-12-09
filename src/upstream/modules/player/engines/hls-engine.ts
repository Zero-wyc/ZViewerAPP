/**
 * HLS 引擎：通过 hls.js 将 m3u8 流挂载到 <video> 元素。
 *
 * - Safari（含 iOS）原生支持 HLS：直接设置 src，无需 hls.js；
 * - 其他浏览器通过 hls.js（MSE 封装）附加；
 * - 首帧数据可用后 resolve；cleanup 销毁 hls 实例。
 *
 * 普通直链优先直连；允许回退的源在网络失败后转服务器代理。
 * 已有代理及防盗链来源的清单、分片与密钥继续使用对应代理。
 */
import Hls from 'hls.js'
import type { HlsConfig } from 'hls.js'
import { getApiUrl, notifyRoomAccessDenied } from '@/lib/api'
import { message } from '@/components/ui/message'
import { readHlsProxySource, buildHlsProxyRequest, isServerApiUrl } from '../services/hls-proxy'
import { connectionUrl, logicalConnectionUrl } from '../../../../platform/connectionTransport'
import { readLibraryHlsRoute, normalizeLibraryHlsManifest } from '../services/library-hls-proxy'
import type { PlayerEngine, PlayerSource, EngineAttachResult } from '../types'
import { resetVideoElement, waitForMetadata } from '../utils'
import {
  resolveProxyUrl,
  resolveMediaRoute,
  isLocalUrl,
  isRelativeUrl,
  buildProxyUrl,
  appendAuthToken,
} from '../services/url-proxy'

/** Safari 等原生 HLS 支持检测 */
function canPlayNativeHls(video: HTMLVideoElement): boolean {
  return video.canPlayType('application/vnd.apple.mpegurl') !== ''
}

/**
 * 创建自定义 ProxyLoader：拦截 hls.js 的所有网络请求，
 * 对普通跨域 HLS 先保留源站 URL；请求失败且路由允许时再切换到服务器代理。
 *
 * 使用 Hls.DefaultConfig.loader 作为基类（通常为 FetchLoader），
 * 仅在 load 入口处改写 context.url，其余行为保持不变。
 *
 * 关键：加载完成后需恢复 context.url 与 response.url 为原始 URL，
 * 否则 hls.js 会基于代理 URL 解析 m3u8 中的相对路径 ts 分片，导致拼接错误。
 */
function createProxyLoader(sourceUrl: string, headers?: Record<string, string>,
  options: { noProxyFallback?: boolean; liveDirect?: boolean; directTimeoutMs?: number } = {}) {
  const BaseLoader = Hls.DefaultConfig.loader
  const logicalUrl = logicalConnectionUrl
  const transportUrl = connectionUrl
  const apiBase = logicalUrl(getApiUrl())
  const initialProxySource = readHlsProxySource(logicalUrl(sourceUrl), apiBase)
  let proxyFallback = false

  return class ProxyLoader extends BaseLoader {
    private fallbackLoader: InstanceType<typeof BaseLoader> | null = null
    private hlsConfig: any
    private cancelled = false

    constructor(hlsConfig: any) {
      super(hlsConfig)
      this.hlsConfig = hlsConfig
    }

    abort(): void {
      this.cancelled = true
      if (this.fallbackLoader) this.fallbackLoader.abort()
      else super.abort()
    }

    destroy(): void {
      this.cancelled = true
      super.destroy()
      this.fallbackLoader?.destroy()
      this.fallbackLoader = null
    }

    getCacheAge = (): number | null => this.fallbackLoader
      ? this.fallbackLoader.getCacheAge?.() ?? null
      : BaseLoader.prototype.getCacheAge?.call(this) ?? null

    getResponseHeader = (name: string): string | null => this.fallbackLoader
      ? this.fallbackLoader.getResponseHeader?.(name) ?? null
      : BaseLoader.prototype.getResponseHeader?.call(this, name) ?? null

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    load(context: any, config: any, callbacks: any): void {
      const originalUrl = context.url
      const logical = logicalUrl(originalUrl)
      const proxySource = initialProxySource
      const proxyRequest = readHlsProxySource(logical, apiBase)
      const manifestBaseUrl = proxyRequest?.url ?? logical
      let allowFallback = false
      if (isServerApiUrl(logical, apiBase) || isLocalUrl(logical) || isRelativeUrl(logical)) {
        // Includes Kazumi/AniSubs proxies: never proxy our own authenticated API.
        context.url = transportUrl(originalUrl)
      } else if (proxySource) {
        // Child playlists, segments, maps and keys inherit the same proxy headers.
        context.url = transportUrl(buildHlsProxyRequest(manifestBaseUrl, proxySource))
      } else {
        const route = resolveMediaRoute(originalUrl, headers, 'hls', options)
        allowFallback = route.allowFallback && options.noProxyFallback !== true && !proxyFallback
        // After the manifest falls back, every child resource must proxy its
        // own resolved URL (playlist, key, segment, map), not the manifest
        // URL. hls.js resolves these against the restored original base.
        context.url = proxyFallback && route.allowFallback ? buildProxyUrl(originalUrl) : route.url
      }
      let changingRoute = false
      const loadOnce = (requestUrl: string, canFallback: boolean) => {
        context.url = appendAuthToken(requestUrl)
        const restoreBase = !!proxyRequest || logicalUrl(context.url) !== manifestBaseUrl
        const retry = () => {
          if (!canFallback) return false
          canFallback = false
          changingRoute = true
          super.abort()
          changingRoute = false
          proxyFallback = true
          // hls.js loaders are single-use. A new delegate owns the retry's
          // stats, cancellation and response headers instead of reusing one.
          this.fallbackLoader = new BaseLoader(this.hlsConfig)
          this.stats = this.fallbackLoader.stats
          loadOnce(buildProxyUrl(manifestBaseUrl), false)
          return true
        }
        // Leave time for the proxy within the attach budget; do not retry the
        // same failed direct request internally before trying the other route.
        const budget = options.directTimeoutMs ?? 6000
        const requestConfig = canFallback && config.loadPolicy ? {
          ...config,
          loadPolicy: {
            ...config.loadPolicy,
            maxTimeToFirstByteMs: Math.min(config.loadPolicy.maxTimeToFirstByteMs || budget, budget),
            maxLoadTimeMs: Math.min(config.loadPolicy.maxLoadTimeMs, budget),
            errorRetry: null, timeoutRetry: null,
          },
        } : config
        const requestCallbacks = {
          ...callbacks,
          onSuccess: (response: any, stats: any, ctx: any, networkDetails: any) => {
            // Proxy URLs must not become relative playlist bases. Direct loads
            // retain response.url so HTTP redirects resolve resources correctly.
            const complete = () => {
              if (this.cancelled) return
              if (restoreBase || readLibraryHlsRoute(logical, apiBase)) {
                if (response) response.url = manifestBaseUrl
                if (ctx) ctx.url = manifestBaseUrl
              }
              callbacks.onSuccess(response, stats, ctx, networkDetails)
            }
            const data = response?.data
            if (readLibraryHlsRoute(logical, apiBase) && typeof data === 'string' && data.trimStart().startsWith('#EXTM3U')) {
              try {
                const normalized = normalizeLibraryHlsManifest(data, logical, apiBase)
                response.data = normalized
                complete()
              } catch (error) {
                callbacks.onError?.({ code: 0, text: error instanceof Error ? error.message : '媒体库 HLS 资源路由无效' }, ctx, networkDetails, stats)
              }
            } else complete()
          },
          onError: (response: any, ...args: any[]) => {
            if (retry()) return
            if (!this.cancelled && response?.code === 403 && isServerApiUrl(logical, apiBase)) {
              try {
                const network = args[1]
                const raw = network?.response
                let text = typeof raw === 'string' ? raw : raw?.byteLength != null ? new TextDecoder().decode(raw) : ''
                if (!text) text = network?.responseText || response.text
                notifyRoomAccessDenied(logical, JSON.parse(text).message)
              } catch { /* Other 403 errors retain their own business meaning. */ }
            }
            callbacks.onError?.(response, ...args)
          },
          onTimeout: (...args: any[]) => { if (!retry()) callbacks.onTimeout?.(...args) },
          // Internal route changes must not look like a user cancellation.
          onAbort: (...args: any[]) => { if (!changingRoute) callbacks.onAbort?.(...args) },
        }
        if (this.fallbackLoader) this.fallbackLoader.load(context, requestConfig, {
          ...requestCallbacks, onAbort: callbacks.onAbort,
        })
        else super.load(context, requestConfig, requestCallbacks)
      }
      loadOnce(context.url, allowFallback)
    }
  }
}

/**
 * hls.js 配置：直播与点播的缓冲策略分开（对齐服务端 v5.4.5）
 *
 * - 直播起播位置由 liveSyncDurationCount 决定（离直播边缘几个分片）。
 *   Twitch / B站 都是 2s 分片，默认 3 片要多等一片、延迟也多 2s；降到 2 片，
 *   用 liveMaxLatencyDurationCount 兜住抖动（超出 6 片才跳回边缘）。
 * - 点播保持前向 30s / 硬上限 120s / 已播 90s：hls.js 默认
 *   maxMaxBufferLength=600s、backBufferLength=Infinity，长片会把 MSE 攒到 GB 级。
 *
 * startFragPrefetch 对两者都是纯收益：不等 level 解析完就先取首个分片。
 * startPosition 保留客户端行为：恢复进度时先加载目标位置所在分片
 * （ArkWeb 在 HAVE_METADATA 时提前 seek 可能一直停在 seeking）。
 */
function buildHlsConfig(
  isLive: boolean,
  opts: { loader: HlsConfig['loader']; startPosition: number }
): Partial<HlsConfig> {
  return {
    enableWorker: true,
    // Twitch 不是 LL-HLS，lowLatencyMode 只改变追播策略；延迟交给 liveSyncDurationCount
    lowLatencyMode: false,
    loader: opts.loader,
    startPosition: isLive ? -1 : opts.startPosition,
    startFragPrefetch: true,
    // Twitch VOD 的分片比直播长，先用较低码率缩短首片下载时间。
    abrEwmaDefaultEstimate: isLive ? 1_500_000 : 900_000,
    ...(isLive
      ? {
          liveSyncDurationCount: 2,
          liveMaxLatencyDurationCount: 6,
          // 追到边缘时最多 1.5 倍速，避免直接跳帧
          maxLiveSyncPlaybackRate: 1.5,
          maxBufferLength: 20,
          maxMaxBufferLength: 60,
          backBufferLength: 30,
          // 直播清单拿得慢意味着线路有问题，早点失败好回退
          manifestLoadingTimeOut: 8000,
        }
      : {
          maxBufferLength: 30,
          maxMaxBufferLength: 120,
          backBufferLength: 90,
        }),
  }
}

/** 等待 hls.js 加载 m3u8 清单完成或失败，带超时 */
function waitForHlsReady(hls: Hls, timeoutMs = 15000, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    let settled = false

    const onManifestParsed = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }

    const onError = (
      _event: string,
      data: { type: string; details: string; fatal: boolean; url?: string; response?: { code?: number; text?: string } }
    ) => {
      if (settled) return
      // 非致命错误不reject，让hls.js自行恢复
      if (!data.fatal) return
      settled = true
      cleanup()
      reject(
        new Error(
          data.response?.text && /^(媒体库 HLS|无效的媒体库)/.test(data.response.text)
            ? data.response.text
            : `HLS加载失败: type=${data.type} details=${data.details} status=${data.response?.code ?? 'unknown'}`
        )
      )
    }

    const onTimeout = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`HLS加载超时(${timeoutMs}ms)`))
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new DOMException('HLS attach cancelled', 'AbortError'))
    }

    function cleanup() {
      hls.off(Hls.Events.MANIFEST_PARSED, onManifestParsed)
      hls.off(Hls.Events.ERROR, onError)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    hls.on(Hls.Events.MANIFEST_PARSED, onManifestParsed)
    hls.on(Hls.Events.ERROR, onError)
    const timer = setTimeout(onTimeout, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const hlsEngine: PlayerEngine = {
  type: 'hls',

  async attach(
    video: HTMLVideoElement,
    source: PlayerSource
  ): Promise<EngineAttachResult> {
    source.signal?.throwIfAborted()
    resetVideoElement(video)

    const targetUrl = resolveProxyUrl(source.url, source.headers, source.format, {
      noProxyFallback: source.noProxyFallback === true,
      liveDirect: source.isLive === true && source.liveDirect === true,
    })
    console.log('[hls-engine] attach start', {
      originalUrl: source.url?.slice(0, 80),
      resolvedUrl: targetUrl?.slice(0, 80),
      format: source.format,
    })

    // 优先使用 hls.js：支持 MSE 的浏览器（Chrome/Firefox/Edge）通过 hls.js 附加，
    // 可利用 ProxyLoader 拦截跨域请求。仅当 hls.js 不支持时（如 iOS Safari
    // 不支持 MSE）才回退到原生 HLS。
    if (Hls.isSupported()) {
      // v4.6.4 owns the manifest and every child resource. Never resolve private
      // upstream metadata or wrap the dedicated library route in a generic proxy.
      source.signal?.throwIfAborted()
      const hls = new Hls(buildHlsConfig(source.isLive === true, {
        // Load the fragment containing the restored position before seeking the
        // media element; ArkWeb can otherwise remain seeking at HAVE_METADATA.
        startPosition: source.startTime ?? -1,
        loader: createProxyLoader(targetUrl, source.headers, {
          noProxyFallback: source.noProxyFallback === true,
          liveDirect: source.isLive === true && source.liveDirect === true,
          directTimeoutMs: Math.max(1, Math.min(6000, (source.attachTimeoutMs ?? 15000) / 2)),
        }),
      }))

      // 先注册事件监听器，再调用 attachMedia
      hls.once(Hls.Events.MEDIA_ATTACHED, () => {
        console.log('[hls-engine] MEDIA_ATTACHED, calling loadSource')
        hls.loadSource(targetUrl)
      })
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        console.log('[hls-engine] MANIFEST_PARSED')
      })
      let attached = false
      let networkRetries = 0
      let mediaRetries = 0
      let retryTimer: ReturnType<typeof setTimeout> | undefined
      let notified = false
      const dispose = () => {
        attached = false
        clearTimeout(retryTimer)
        hls.destroy()
      }
      hls.on(Hls.Events.ERROR, (_event, data) => {
        console.error('[hls-engine] hls.js error', {
          type: data.type,
          details: data.details,
          fatal: data.fatal,
          url: data.url?.slice(0, 80),
          response: data.response
            ? {
                code: data.response.code,
                text: data.response.text?.slice(0, 100),
              }
            : null,
        })
        if (!data.fatal || !attached || source.signal?.aborted || notified) return
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
          if (retryTimer === undefined) {
            networkRetries += 1
            retryTimer = setTimeout(() => {
              retryTimer = undefined
              if (attached && !source.signal?.aborted) hls.startLoad()
            }, 800 * networkRetries)
          }
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
          mediaRetries += 1
          hls.recoverMediaError()
          return
        }
        clearTimeout(retryTimer)
        notified = true
        message.error(data.type === Hls.ErrorTypes.NETWORK_ERROR
          ? '视频流加载失败：媒体源连接不上或响应超时，请切换线路后重试'
          : '视频播放失败，请重载视频或切换线路后重试')
      })

      const ready = waitForHlsReady(hls, source.attachTimeoutMs ?? 15000, source.signal)
      hls.attachMedia(video)

      try {
        // 使用事件驱动等待替代 waitForMetadata，避免永久阻塞
        await ready
        // HAVE_METADATA alone is not enough on ArkWeb: a second early seek
        // during decoder startup can remain pending despite buffered data.
        await waitForMetadata(video, source.attachTimeoutMs ?? 15000, source.signal, 2)
        attached = true
      } catch (err) {
        try {
          dispose()
        } catch {
          /* ignore */
        }
        throw err
      }

      return {
        cleanup: () => {
          try {
            dispose()
          } catch {
            /* ignore */
          }
        },
      }
    }

    // 回退：原生 HLS（Safari/iOS），无法拦截 ts 分片请求
    if (canPlayNativeHls(video)) {
      console.log('[hls-engine] using native HLS (Safari fallback)')
      video.src = targetUrl
      video.load()
      await waitForMetadata(video, source.attachTimeoutMs ?? 30000, source.signal)
      return {
        cleanup: () => {
          try {
            video.pause()
          } catch {
            /* ignore */
          }
          video.removeAttribute('src')
          video.load()
        },
      }
    }

    throw new Error('当前浏览器不支持 HLS 播放且 hls.js 不可用')
  },
}
