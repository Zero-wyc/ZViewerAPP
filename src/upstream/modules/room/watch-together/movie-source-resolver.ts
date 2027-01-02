import { resolveCmsEpisode, buildCmsProxyUrl } from '@/modules/cms/api'
import { resolveKazumiEpisode, buildKazumiProxyUrl } from '@/modules/kazumi'
import { resolveAnichEpisode, buildAnichProxyUrl } from '@/modules/anich'
import { resolveHghubEpisode, buildHghubProxyUrl } from '@/modules/hghub/api'
/**
 * 影片播放源解析器（从 useWatchTogether.loadMovie 抽取）。
 *
 * 将「影片记录 → 可 attach 的播放源字段」的决策逻辑收敛为纯数据函数：
 * - B站 源：在线解析 playurl（带解析进度回调）；
 * - 房主刷新恢复（recovery）且旧 URL 可用：优先复用旧 URL，
 *   标记 reusedRecoveryUrl，attach 失败时由调用方回退到在线解析；
 * - 其他源（webdav / ftp / url 等）：直接使用影片记录字段。
 *
 * 本模块不触碰 React 状态 / store / message，所有副作用留在调用方。
 */
import type { Movie } from '@/store/roomStore'
import { useRoomStore } from '@/store/roomStore'
import { detectMediaFormat, type MediaFormat } from '@/lib/mediaFormat'
import { resolveBilibiliWithOptions, resolveBilibiliLive } from '@/modules/bilibili/bilibiliApi'
import { extractBvid, extractBangumiId, registerCliCandidates, resolveBangumiViaCli, resolveBilibiliViaCli } from '@/modules/bilibili/cliApi'
import { normalizeBilibiliInput, isBilibiliShortLink } from '@/modules/bilibili/input'
import { extractLiveRoomId } from '@/modules/bilibili/live'
import { resolveMovieTargetCid, resolveMovieTargetPage } from '@/modules/bilibili/resolve-target'
import { resolveTwitchLive } from '@/modules/twitch/api'
import { useCliAgentStore } from '@/store/cliAgentStore'
import { getBilibiliParseOptions } from '@/modules/bilibili/parseOptions'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'
import type { QualityOption } from './resolveSource'
import { buildServerFileProxyUrl } from '@/modules/server-files/serverFilesApi'
import { resolveMovieDirectUrl } from '@/modules/direct-link/directLinkApi'
import { getEmbyApiMovieSource } from '@/modules/emby/embyApi'
import { getEmbyMediaSourceId } from '@/modules/emby/playbackMode'
import { getEmbeddedProxyStatus, isEmbeddedBilibiliHost, subscribeEmbeddedProxy } from '../../../../platform/bilibiliProxy'
import { getBilibiliResolveSource } from '../../../../platform/bilibiliResolvePreference'
import { getNativeQualityPolicy, getWebViewCapabilities, nativeQualityCacheKey, recordNativeQuality } from '@/modules/bilibili/nativeQualityPolicy'
import { hasFreshBilibiliSource } from '@/modules/bilibili/sourceValidity'
import { usesDirectMedia } from '@/modules/movie-source/media-policy'
import {
  resolveAniSubsEpisode,
  buildAniSubsProxyUrl,
} from '@/modules/anisubs'

/** 房主刷新恢复时由后端返回的最近一次播放状态（源相关子集） */
export interface RecoverySourceInfo {
  currentTime: number
  playbackRate: number
  isPlaying: boolean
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
}

/** 解析出的播放源字段（供构建 WatchTogetherState） */
export interface ResolvedMovieSource {
  isHdr?: boolean
  hdrType?: 'hlg' | 'dolby-vision'
  videoCodecid?: number
  epId?: number
  seasonId?: number
  seasonTitle?: string
  preview?: boolean

  sourceUrl: string
  audioUrl?: string
  format?: MediaFormat
  videoCodec?: string
  audioCodec?: string
  cid?: number
  duration: number
  currentQn?: number
  acceptQuality?: QualityOption[]
  headers?: Record<string, string>
  /**
   * true 表示本次复用了 recovery 中的旧 URL（未在线解析）。
   * attach 失败（通常 403/404 deadline 过期）时调用方应回退到
   * resolveBilibiliOnline 重新解析后重试。
   */
  reusedRecoveryUrl: boolean
  /**
   * 影片级浏览器播放引擎（playsvideo）开关（添加影片时设置）。
   * false 时强制原生直连播放（唯一门控，原生失败不回退管线）。
   */
  playsvideoEnabled?: boolean
  /**
   * 挂载直链模式（movie.directLink）：直连失败不回退服务器代理，
   * 直接向用户提示错误，保持"源站直传、服务器零媒体流量"的直链语义。
   */
  noProxyFallback?: boolean
  /**
   * 直播源标记（B站 直播间）：sourceUrl 是直播 FLV/HLS 长连接，
   * duration 恒为 0，一起看侧按直播处理（不 seek、不做进度校正）。
   */
  isLive?: boolean
  /**
   * 直播线路直链（movie.serverProxy !== true）：浏览器直接拉 B站 直播 CDN，
   * 不经服务器中转。观众数越多省下的服务器出口带宽越多。
   */
  liveDirect?: boolean
}

export interface ResolveMovieSourceOptions {
  movie: Movie
  /** 归一化后的源类型（movie.sourceType 中 'mp4' 已映射为 'url'） */
  sourceType: string
  /** 恢复信息；仅当 currentMovieId 与影片匹配时由调用方传入 */
  recovery?: RecoverySourceInfo | null
  refreshDirectUrl?: boolean
  /** B站 在线解析进度回调 */
  onProgress?: (step: string, message: string) => void
}

/**
 * 将 CLI 代理 URL 归一化为本地 127.0.0.1 地址。
 *
 * 本地 CLI 的 HTTP 服务始终运行在当前机器上，浏览器应直接请求 127.0.0.1。
 * 某些旧版 CLI 或网络环境下，后端下发的 proxyUrl 可能携带公网/内网 host，
 * 统一替换 hostname 为 127.0.0.1 可防止浏览器跨域拦截。
 */
function normalizeLocalCliProxyUrl(proxyUrl: string): string {
  try {
    const url = new URL(proxyUrl)
    url.hostname = '127.0.0.1'
    return url.toString()
  } catch {
    return proxyUrl
  }
}

/**
 * 获取当前可用的 CLI 代理 URL。
 *
 * CLI 代理在服务器上全局注册（不绑定房间）：cliAgentStore.agents 由
 * useCliAgent 订阅 socket 全局广播填充，并已按用户名过滤归属，此处直接
 * 取第一个即可。不再强制要求 localOnline（本地健康检查通过）：健康检查
 * 可能因 CORS、网络抖动或浏览器安全策略暂时失败，但 CLI 的 HTTP 服务
 * 实际可用。如果 HTTP 服务确实不可用，resolveBilibiliViaCli 的 fetch
 * 会失败并报错。
 */
export function getActiveCliProxyUrl(options?: { allowLoggedOut?: boolean }): string | null {
  if (isEmbeddedBilibiliHost()) {
    const local = getEmbeddedProxyStatus()
    return local.ready && (local.loggedIn || options?.allowLoggedOut === true)
      ? local.proxyUrl
      : null
  }
  const { agents } = useCliAgentStore.getState()
  if (agents.length === 0) return null
  return normalizeLocalCliProxyUrl(agents[0].proxyUrl)
}

/** Playback and recovery must agree on who supplies the Bilibili identity. */
export function getPlaybackCliProxyUrl() {
  return getActiveCliProxyUrl({ allowLoggedOut: getBilibiliResolveSource() === 'host' })
}

/** Adding/previewing content follows the same account boundary as playback. */
export function getBilibiliInputResolvePolicy(input: string): { proxyUrl: string | null; cliOnly: boolean } {
  const cliOnly = !!extractBangumiId(input) && useSystemSettingsStore.getState().bilibiliPgcDefaultMode === 'cliOnly'
  const proxyUrl = getActiveCliProxyUrl()
  if (cliOnly && !proxyUrl) throw new Error('该内容仅允许本机代理，请先登录本机 B站账号后重试')
  return { proxyUrl, cliOnly }
}

/**
 * 判断影片是否为 B站 PGC 内容（番剧 / 影视）。
 *
 * PGC 影片的 url 为 bangumi ep/ss 链接，或分集列表（pages）带 epId
 * （UGC 普通 UP 主视频的分 P 无 epId 字段）。用于「仅允许 CLI 模式」
 * 开关的显示与执行范围限定——UGC MP4 直链免防盗链可直连，不存在
 * PGC 强制 B站 Referer 防盗链导致的必然代理问题。
 */
export function isBilibiliPgcMovie(
  movie: Pick<Movie, 'url' | 'pages'> | null | undefined
): boolean {
  if (!movie) return false
  if (/^(ep|ss)[1-9]\d*$|bangumi\/play\/(ep|ss)\d+|ep_id=\d+/i.test(movie.url)) return true
  return !!movie.pages?.some((p) => p.epId != null)
}

/**
 * 获取影片实际生效的 MP4 偏好（感知 CLI 连接状态与系统默认参数）。
 *
 * CLI 已启用且本地代理已连接：强制 DASH 高画质代理路径（preferMp4=false）。
 * CLI 已启用但本地代理未连接：回退服务器 MP4 直链（preferMp4=true），
 * 不抛错也不回退服务器 DASH（用户指定语义：CLI 未连接就回退 MP4）。
 *
 * CLI 未启用时：服务器端 DASH 被禁用（dashDisabled）强制 MP4；
 * 影片已有显式解析配置按配置走；未显式配置时回退管理员基础设置的
 * 默认解析参数（普通视频 bilibiliDefaultParseMode / 番剧影视
 * bilibiliPgcDefaultMode，经 public-settings 下发，观众端同样生效）。
 */
export function getEffectivePreferMp4(movieId: number): boolean {
  const parsePrefs = getBilibiliParseOptions(movieId)
  const { preferMp4, cliEnabled } = parsePrefs
  const moviePolicy = useRoomStore.getState().movies.find(m => m.id === movieId)
  if (moviePolicy?.cliOnly === true) return false
  if (cliEnabled) {
    // CLI 已启用：已连接走 CLI DASH，未连接回退服务器 MP4
    return getPlaybackCliProxyUrl()
      ? false
      : true
  }
  // CLI 未启用：检查服务器端是否禁用了 DASH
  const settings = useSystemSettingsStore.getState()
  if (settings.dashDisabled) {
    return true
  }
  // 影片已有显式解析配置：按配置走
  if (parsePrefs.configured) {
    return preferMp4
  }
  // 未显式配置：按管理员基础设置的默认解析参数兜底
  // （PGC 走番剧/影视默认模式，普通视频走普通默认模式；
  // cliOnly 在此处仅映射 preferMp4=true——实际媒体路径由
  // Movie.cliOnly 物化后的强制 CLI 分支决定，不经过本函数）
  const movie = useRoomStore.getState().movies.find((m) => m.id === movieId)
  const defaultMode = isBilibiliPgcMovie(movie)
    ? settings.bilibiliPgcDefaultMode
    : settings.bilibiliDefaultParseMode
  return defaultMode !== 'dash'
}

function mapResolvedSourceToMovieSource(
  resolved: {
    isHdr?: boolean
    hdrType?: 'hlg' | 'dolby-vision'
    videoCodecid?: number
    epId?: number
    seasonId?: number
    seasonTitle?: string
    preview?: boolean
    videoUrl: string
    audioUrl?: string
    format?: MediaFormat
    videoCodec?: string
    audioCodec?: string
    cid?: number
    duration?: number
    currentQn?: number
    acceptQuality?: QualityOption[]
    isLive?: boolean
  },
  movie: Movie
): ResolvedMovieSource {
  if (!resolved.videoUrl) {
    throw new Error('未获取到对应清晰度的播放地址')
  }
  return {
    isHdr: resolved.isHdr, hdrType: resolved.hdrType, videoCodecid: resolved.videoCodecid,
    epId: resolved.epId, seasonId: resolved.seasonId, seasonTitle: resolved.seasonTitle, preview: resolved.preview,
    noProxyFallback: movie.cliOnly === true,
    sourceUrl: resolved.videoUrl,
    audioUrl: resolved.audioUrl,
    format: resolved.format,
    videoCodec: resolved.videoCodec,
    audioCodec: resolved.audioCodec,
    cid: resolved.cid,
    duration: resolved.duration ?? movie.duration ?? 0,
    currentQn: resolved.currentQn ?? movie.currentQn,
    acceptQuality: resolved.acceptQuality ?? movie.acceptQuality,
    headers: undefined,
    reusedRecoveryUrl: false,
    isLive: resolved.isLive === true,
  }
}

/**
 * B站 解析结果短 TTL 缓存。
 *
 * B站 playurl 解析涉及上游多跳请求，房主反复重载 / 观众加入 / 清晰度重试
 * 都会触发全量解析。B站 CDN URL 官方有效期约 2-3 小时，分钟级缓存完全安全。
 * 缓存 key 含 qn / preferMp4 / CLI 代理地址，任一维度变化自动失效。
 */
const BILIBILI_RESOLVE_CACHE_TTL_MS = 5 * 60 * 1000
const bilibiliResolveCache = new Map<
  string,
  {
    resolved: ResolvedMovieSource
    expiresAt: number
  }
>()

function buildBilibiliResolveCacheKey(
  movieId: number,
  qn: number | null | undefined,
  preferMp4: boolean,
  cliProxyUrl: string | null,
  useHostCookie: boolean,
  page: number | null | undefined,
  hostResolve: boolean
): string {
  return `${movieId}|${qn ?? '-'}|${preferMp4 ? 'mp4' : 'dash'}|${
    cliProxyUrl ?? 'server'
  }|${useHostCookie ? 'host' : 'self'}|p${page ?? '-'}|${hostResolve ? 'clihost' : 'clilocal'}`
}

/** 强制绕过缓存时（旧 URL 已失败），清掉该影片的全部缓存条目避免膨胀 */
function purgeBilibiliResolveCache(movieId: number): void {
  const prefix = `${movieId}|`
  for (const key of Array.from(bilibiliResolveCache.keys())) {
    if (key.startsWith(prefix)) bilibiliResolveCache.delete(key)
  }
}

/**
 * 在线解析 B站 视频 playurl。
 * 独立导出供「复用旧 URL 失败后的回退重新解析」复用。
 *
 * 若该影片启用了 CLI 代理且本地 CLI 在线，则通过 CLI 使用用户自己的 Cookie
 * 解析高画质地址；否则回退到服务端解析。
 *
 * CLI 已启用但本地未连接时：不抛错中断播放，回退服务器端 MP4 直链解析
 * （getEffectivePreferMp4 已按连接状态返回 true），一起看/一起听同语义。
 *
 * 结果带 5 分钟 TTL 缓存；forceRefresh 为 true 时绕过缓存并清空旧条目
 * （用于复用旧 URL 失败后的强制重新解析——缓存的正是刚失败的 URL）。
 */
export async function resolveBilibiliOnline(
  movie: Movie,
  onProgress?: (step: string, message: string) => void,
  options?: { preferMp4?: boolean; forceRefresh?: boolean; timeoutMs?: number; page?: number; qn?: number; useHostCookie?: boolean; signal?: AbortSignal }
): Promise<ResolvedMovieSource> {
  options?.signal?.throwIfAborted()
  // 直播间影片：URL 里只有房间号，走独立的直播取流接口。
  //
  // 不缓存解析结果：直播地址带签名有效期，且每次开播/换流都会变，
  // 复用旧地址只会让播放器对着已结束的流反复重连。
  const liveRoomId = extractLiveRoomId(movie.url)
  if (liveRoomId > 0) {
    const live = await resolveBilibiliLive(movie.url, {
      signal: options?.signal,
      qn: movie.currentQn,
      // 与点播同语义：用房主的 B站 身份取流（大会员能拿到原画）
      movieId: options?.useHostCookie !== false ? movie.id : undefined,
    })
    if (live.liveStatus !== 1 || !live.videoUrl) {
      throw new Error("主播当前未开播，请开播后再播放")
    }
    return {
      sourceUrl: live.videoUrl,
      format: live.format,
      duration: 0,
      currentQn: live.currentQn,
      acceptQuality: live.qualities,
      headers: undefined,
      reusedRecoveryUrl: false,
      isLive: true,
      // 线路由影片级开关决定（默认中转）：直播每个观众独立拉流，
      // 直链可让服务器出口带宽归零，但依赖 CDN 的 CORS/Referer 策略，
      // 因此默认仍走中转，由房主在影片卡片的设置里按需切换。
      liveDirect: movie.serverProxy !== true,
    }
  }

  options?.signal?.throwIfAborted()
  const parsePrefs = getBilibiliParseOptions(movie.id)
  const policy = getNativeQualityPolicy(movie.id)
  const qn = options?.qn ?? (isEmbeddedBilibiliHost() ? policy.qn : undefined)
  const cliOnly = movie.cliOnly === true
  const cliResolveSource = getBilibiliResolveSource()
  const proxyUrl = cliOnly || parsePrefs.cliEnabled
    ? getActiveCliProxyUrl({ allowLoggedOut: cliResolveSource === 'host' })
    : null
  if (cliOnly && !proxyUrl) throw new Error('该影片要求本机代理：请启动或连接本机 CLI 后重试')
  const hostResolve = !!proxyUrl && cliResolveSource === 'host' && options?.useHostCookie !== false
  const useHostCookie = options?.useHostCookie !== false
  // CLI 已启用：已连接走 CLI DASH；未连接由 getEffectivePreferMp4
  // 返回 true，回退服务器 MP4 直链
  const effectivePreferMp4 =
    options?.preferMp4 ?? getEffectivePreferMp4(movie.id)
  const forceDash = (parsePrefs.cliEnabled || cliOnly) && !!proxyUrl

  if (parsePrefs.cliEnabled && !proxyUrl) {
    console.warn(
      '[movie-source-resolver] CLI 已启用但本地代理未连接，回退服务器 MP4 解析'
    )
  }

  const forceRefresh = options?.forceRefresh === true
  const nativeSession = getEmbeddedProxyStatus().sessionVersion
  const capabilityKey = isEmbeddedBilibiliHost() && proxyUrl ? JSON.stringify(await getWebViewCapabilities()) : ''
  options?.signal?.throwIfAborted()
  const requestedQn = options?.qn ?? (isEmbeddedBilibiliHost() ? policy.qn ?? policy.fallbackQn : undefined)
  // 显式 page 优先，其次按当前 cid 定位；两者必须指向同一分 P，否则会解析到第 1 P
  const targetPage = resolveMovieTargetPage(movie, options?.page)
  const targetCid = resolveMovieTargetCid(movie, options?.page)
  const cacheKey = buildBilibiliResolveCacheKey(
    movie.id,
    requestedQn,
    effectivePreferMp4,
    proxyUrl,
    useHostCookie,
    targetPage ?? 1,
    hostResolve
  ) + `|${movie.url}|${targetCid ?? ''}|${isEmbeddedBilibiliHost() ? nativeQualityCacheKey(movie.id) : ''}|${capabilityKey}`
  if (!forceRefresh) {
    const cached = bilibiliResolveCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now() && hasFreshBilibiliSource({ videoUrl: cached.resolved.sourceUrl, audioUrl: cached.resolved.audioUrl })) {
      return cached.resolved
    }
  } else {
    purgeBilibiliResolveCache(movie.id)
  }

  let resolvedSource: ResolvedMovieSource
  if (hostResolve && proxyUrl) {
    const resolved = await resolveBilibiliWithOptions(
      movie.url,
      requestedQn,
      onProgress,
      {
        preferMp4: effectivePreferMp4,
        forceDash,
        movieId: movie.id,
        page: targetPage,
        cid: targetCid,
        cliHost: true,
        skipCdnCheck: !forceRefresh,
        signal: options?.signal,
      }
    )
    if (!isEmbeddedBilibiliHost()) registerCliCandidates(proxyUrl, resolved)
    resolvedSource = mapResolvedSourceToMovieSource(resolved, movie)
  } else if (proxyUrl) {
    const pgc = extractBangumiId(movie.url)
    const nativeOptions = { qualityMode: policy.mode, fallbackQn: policy.fallbackQn, timeoutMs: options?.timeoutMs, seasonId: pgc?.seasonId, signal: options?.signal }
    if (pgc) {
      const resolved = await resolveBangumiViaCli(proxyUrl, pgc.epId ?? 0, targetCid, requestedQn, effectivePreferMp4, forceDash, nativeOptions)
      resolvedSource = mapResolvedSourceToMovieSource(resolved, movie)
    } else {
    const input = normalizeBilibiliInput(movie.url)
    const bvid = extractBvid(input)
    if (bvid || isBilibiliShortLink(input) && isEmbeddedBilibiliHost()) {
      const resolved = await resolveBilibiliViaCli(
        proxyUrl,
        isEmbeddedBilibiliHost() ? input : bvid || input,
        targetCid,
        qn,
        effectivePreferMp4,
        forceDash,
        isEmbeddedBilibiliHost() ? { qualityMode: policy.mode, fallbackQn: policy.fallbackQn, timeoutMs: options?.timeoutMs, page: targetPage, signal: options?.signal }
          : { page: targetPage, timeoutMs: options?.timeoutMs, signal: options?.signal }
      )
      resolvedSource = mapResolvedSourceToMovieSource(resolved, movie)
    } else {
      if (cliOnly) throw new Error('该影片要求本机解析，当前链接无法识别；请使用 BV / ep / ss 完整链接')
      const resolved = await resolveBilibiliWithOptions(
        movie.url,
        requestedQn,
        onProgress,
        {
          preferMp4: effectivePreferMp4,
          // PGC ep 链接无法走 CLI 的 bvid 分支，服务器 fallback 同样锚定房主
          movieId: useHostCookie ? movie.id : undefined,
          // UGC 多 P：按目标分 P 解析（切 P 后 movie.url 不变）
          page: targetPage,
          cid: targetCid,
        }
      )
      resolvedSource = mapResolvedSourceToMovieSource(resolved, movie)
    }
    }
  } else {
    const resolved = await resolveBilibiliWithOptions(
      movie.url,
      requestedQn,
      onProgress,
      {
        preferMp4: effectivePreferMp4,
        movieId: useHostCookie ? movie.id : undefined,
        page: targetPage,
        cid: targetCid,
      }
    )
    resolvedSource = mapResolvedSourceToMovieSource(resolved, movie)
  }

  options?.signal?.throwIfAborted()
  if (isEmbeddedBilibiliHost() && nativeSession !== getEmbeddedProxyStatus().sessionVersion) throw new Error('账号已切换，请重新解析')
  bilibiliResolveCache.set(cacheKey, {
    resolved: resolvedSource,
    expiresAt: Date.now() + BILIBILI_RESOLVE_CACHE_TTL_MS,
  })
  if (isEmbeddedBilibiliHost() && resolvedSource.currentQn) recordNativeQuality(movie.id, resolvedSource.currentQn, resolvedSource.acceptQuality ?? [])
  return resolvedSource
}

subscribeEmbeddedProxy(() => bilibiliResolveCache.clear())

/**
 * 在线解析 ani-subs 番剧源播放地址。
 *
 * ani-subs 的视频地址通常带 token/signature，短期有效（几分钟到几小时）。
 * 每次播放（含刷新恢复）都通过 sourceMeta 重新解析，确保使用最新地址。
 *
 * 防盗链处理：若返回 headers（Referer/UA 等），构建后端代理 URL。
 * 浏览器无法为 video.src 设置 Referer/UA，必须走代理。
 *
 * @throws sourceMeta 缺失或解析失败时抛错
 */
export async function resolveAnimeOnline(
  movie: Movie
): Promise<ResolvedMovieSource> {
  if (!movie.sourceMeta || !('episode' in movie.sourceMeta)) {
    throw new Error('番剧源元数据缺失，请重新添加该番剧')
  }

  const { sourceId, episode } = movie.sourceMeta
  const resolved = await resolveAniSubsEpisode(sourceId, episode)

  // 防盗链处理：若返回 headers，走后端代理 URL
  const finalUrl = movie.serverProxy === true
    ? buildAniSubsProxyUrl(resolved.url, resolved.headers, true)
    : resolved.url

  return {
    sourceUrl: finalUrl,
    audioUrl: undefined,
    format: resolved.format as MediaFormat | undefined,
    videoCodec: undefined,
    audioCodec: undefined,
    duration: movie.duration ?? 0,
    headers: undefined,
    reusedRecoveryUrl: false,
    noProxyFallback: movie.serverProxy !== true,
    playsvideoEnabled: movie.playsvideoEnabled !== false,
  }
}

/** Unwrap saved module proxies without retaining another device's server or login token. */
function readModuleMediaUrl(
  module: 'kazumi' | 'anich',
  value: string
): { url: string; headers?: Record<string, string> } | null {
  let url = value
  const headers: Record<string, string> = {}
  for (let depth = 0; depth < 8; depth++) {
    let parsed: URL
    try { parsed = new URL(url, 'http://local.invalid') } catch { return null }
    if (parsed.pathname.endsWith(`/api/stream/${module}/proxy`)) {
      const inner = parsed.searchParams.get('url')
      if (!inner) return null
      for (const [query, name] of [
        ['referer', 'Referer'], ['userAgent', 'User-Agent'], ['origin', 'Origin'], ['cookie', 'Cookie'],
      ]) {
        const value = parsed.searchParams.get(query)
        if (value && !headers[name]) headers[name] = value
      }
      url = inner
      continue
    }
    // A kazumi:// or anich:// placeholder or an arbitrary local page is an identity, not media.
    if (!/^https?:\/\//i.test(url) || !['http:', 'https:'].includes(parsed.protocol)) return null
    return { url, headers: Object.keys(headers).length ? headers : undefined }
  }
  return null
}

const EPISODE_MODULES = {
  kazumi: { resolve: resolveKazumiEpisode, proxy: buildKazumiProxyUrl },
  anich: { resolve: resolveAnichEpisode, proxy: buildAnichProxyUrl },
}

/** Refresh new records; legacy records may only reuse a real media URL. */
async function resolveEpisodeOnline(
  module: 'kazumi' | 'anich',
  movie: Movie,
  recoverySourceUrl?: string
): Promise<ResolvedMovieSource> {
  const source = EPISODE_MODULES[module]
  let media: { url: string; headers?: Record<string, string>; format?: MediaFormat } | null = null
  let resolutionError: unknown
  const meta = movie.sourceMeta
  if (meta && 'episode' in meta && meta.sourceId && meta.episode) {
    try {
      const resolved = await source.resolve(meta.sourceId, meta.episode)
      const parsed = readModuleMediaUrl(module, resolved.url)
      if (!parsed) throw new Error('数据源未返回有效媒体地址')
      media = { ...parsed, headers: { ...parsed.headers, ...resolved.headers }, format: resolved.format as MediaFormat | undefined }
    } catch (error) {
      resolutionError = error
    }
  }
  if (!media) {
    // Recovery may contain a stale placeholder while the record still has valid media.
    media = [recoverySourceUrl, movie.url].flatMap(value => {
      const parsed = value ? readModuleMediaUrl(module, value) : null
      return parsed ? [parsed] : []
    })[0] ?? null
  }
  if (!media) {
    throw new Error(resolutionError instanceof Error
      ? `番剧源解析失败：${resolutionError.message}；请重试或重新添加影片`
      : '番剧源缺少有效媒体地址，请重新解析或重新添加影片')
  }
  return {
    sourceUrl: movie.serverProxy === true ? source.proxy(media.url, media.headers, true) : media.url,
    audioUrl: undefined,
    videoCodec: undefined,
    audioCodec: undefined,
    headers: undefined,
    format: media.format ?? movie.format ?? detectMediaFormat(media.url),
    duration: movie.duration ?? 0,
    reusedRecoveryUrl: false,
    noProxyFallback: movie.serverProxy !== true,
    playsvideoEnabled: movie.playsvideoEnabled !== false,
  }
}

export const resolveKazumiOnline = (movie: Movie, recoverySourceUrl?: string) =>
  resolveEpisodeOnline('kazumi', movie, recoverySourceUrl)

/** 线路会过期，中转开关也要即时生效，所以每次播放都重新解析（服务端 v5.6.2）。 */
export const resolveAnichOnline = (movie: Movie, recoverySourceUrl?: string) =>
  resolveEpisodeOnline('anich', movie, recoverySourceUrl)

/** 插件流短时有效，每次按插件和分集身份重新解析。 */
export async function resolveHghubOnline(movie: Movie): Promise<ResolvedMovieSource> {
  const meta = movie.sourceMeta
  if (!meta || !('kind' in meta) || meta.kind !== 'hghub' ||
      !meta.plugin || !meta.mediaId || !meta.episodeId) {
    throw new Error('插件源影片元数据缺失，请重新添加该影片')
  }
  const resolved = await resolveHghubEpisode(meta.plugin, {
    mediaId: meta.mediaId,
    episodeId: meta.episodeId,
    playlistId: meta.playlistId,
    serverId: meta.serverId,
  })
  return {
    sourceUrl: movie.serverProxy === true
      ? buildHghubProxyUrl(resolved.url, resolved.headers)
      : resolved.url,
    noProxyFallback: usesDirectMedia(movie),
    format: resolved.format ?? movie.format,
    duration: movie.duration ?? 0,
    reusedRecoveryUrl: false,
    playsvideoEnabled: movie.playsvideoEnabled !== false,
  }
}

/**
 * Twitch 直播与往期直播（对齐服务端 v5.4.3）：usher 地址带 sig/token 签名（约 4 小时），
 * 每次播放都重新解析，recovery 的旧地址一律不复用。
 *
 * liveDirect 只表达房间线路意图（movie.serverProxy === false 即 CLI），由
 * useVideoSource 按端决定：移动端内置代理只处理 B站，HLS 一律回退服务器中转；
 * 广播出去的 liveDirect 供已连接 CLI 的网页端直连。
 */
async function resolveTwitchOnline(movie: Movie): Promise<ResolvedMovieSource> {
  const live = await resolveTwitchLive(movie.url, { movieId: movie.id })
  const liveDirect = movie.serverProxy === false
  // 往期直播是点播：有时长、可 seek，isLive 必须为 false
  if (live.isVod) {
    if (!live.videoUrl) throw new Error(live.message || '往期直播解析失败')
    return { sourceUrl: live.videoUrl, format: 'hls', duration: live.duration ?? movie.duration ?? 0,
      headers: undefined, reusedRecoveryUrl: false, isLive: false, liveDirect,
      playsvideoEnabled: false }
  }
  if (live.liveStatus !== 1 || !live.videoUrl) {
    throw new Error(live.message || '主播当前未开播，请开播后再播放')
  }
  return { sourceUrl: live.videoUrl, format: 'hls', duration: 0, headers: undefined,
    reusedRecoveryUrl: false, isLive: true, liveDirect, playsvideoEnabled: false }
}

/** Playback broadcasts can precede movie-list in either relay direction. */
export async function resolveViewerMovieSource(
  movie: Movie,
  state: { sourceUrl?: string; noProxyFallback?: boolean; playsvideoEnabled?: boolean }
): Promise<ResolvedMovieSource> {
  const dataSource = ['anime', 'kazumi', 'anich', 'cms', 'hghub'].includes(movie.sourceType)
  const resolvingMovie = {
    ...movie,
    ...(dataSource && typeof state.noProxyFallback === 'boolean' ? { serverProxy: !state.noProxyFallback } : {}),
    ...((movie.sourceType === 'emby' || movie.sourceType === 'jellyfin') && typeof state.noProxyFallback === 'boolean'
      ? { directLink: state.noProxyFallback } : {}),
    ...(typeof state.playsvideoEnabled === 'boolean' ? { playsvideoEnabled: state.playsvideoEnabled } : {}),
  }
  if (movie.sourceType === 'kazumi') return resolveKazumiOnline(resolvingMovie, state.sourceUrl)
  if (movie.sourceType === 'anich') return resolveAnichOnline(resolvingMovie, state.sourceUrl)
  return resolveMovieSource({ movie: resolvingMovie, sourceType: movie.sourceType })
}

/**
 * 解析影片的播放源。
 *
 * - B站 源：在线解析 playurl（带解析进度回调）；
 * - ani-subs 番剧源和 HGhub 插件源：通过 sourceMeta 在线解析（URL 短期有效，每次重新解析）；
 * - 房主刷新恢复（recovery）且旧 URL 可用：优先复用旧 URL，
 *   标记 reusedRecoveryUrl，attach 失败时由调用方回退到在线解析；
 * - openlist/webdav 直链影片：播放时向后端实时解析新鲜直链
 *   （后端短 TTL 缓存），手动重试时可请求刷新；
 * - 其他源（webdav / ftp / url 等）：直接使用影片记录字段。
 *
 * @throws 在线解析失败且无旧 URL 可复用时抛错（调用方决定提示与重试策略）
 */
export async function resolveMovieSource({
  movie,
  sourceType,
  recovery,
  onProgress,
  refreshDirectUrl,
}: ResolveMovieSourceOptions): Promise<ResolvedMovieSource> {
  if (sourceType === 'bilibili') {
    if (extractLiveRoomId(movie.url) > 0) return resolveBilibiliOnline(movie, onProgress)
    // 恢复场景且旧 URL 可用：直接复用，跳过在线解析
    if (movie.cliOnly !== true && recovery?.sourceUrl && !isEmbeddedBilibiliHost()) {
      // B站 源的防盗链由服务器代理（m4s）或直连（MP4）处理，不需要前端 headers。
      // recovery.headers 可能来自旧的非 B站 源（如 anime），复用时必须清除，
      // 否则 resolveProxyUrl 会因 hasHeaders=true 将 MP4 直链包装为服务器代理 URL。
      if (recovery.headers && Object.keys(recovery.headers).length > 0) {
        console.warn(
          '[movie-source-resolver] B站 recovery 路径中清除非 B站 headers:',
          recovery.headers
        )
      }
      return {
        sourceUrl: recovery.sourceUrl,
        audioUrl: recovery.audioUrl,
        format: recovery.format,
        videoCodec: recovery.videoCodec,
        audioCodec: recovery.audioCodec,
        cid: recovery.cid,
        duration: recovery.duration ?? movie.duration ?? 0,
        currentQn: recovery.currentQn ?? movie.currentQn,
        acceptQuality: recovery.acceptQuality ?? movie.acceptQuality,
        headers: undefined,
        reusedRecoveryUrl: true,
      }
    }
    return resolveBilibiliOnline(movie, onProgress)
  }

  if (sourceType === 'kazumi') return resolveKazumiOnline(movie, recovery?.sourceUrl)

  if (sourceType === 'anich') return resolveAnichOnline(movie, recovery?.sourceUrl)

  if (sourceType === 'hghub') return resolveHghubOnline(movie)

  if (sourceType === 'twitch') return resolveTwitchOnline(movie)

  if (sourceType === 'cms') {
    const meta = movie.sourceMeta
    if (!meta) throw new Error('数据源元数据缺失，请重新添加影片')
    const resolved = 'vodId' in meta
      ? await resolveCmsEpisode(meta.sourceId, { vodId: meta.vodId, playFromIndex: meta.playFromIndex, episodeIndex: meta.episodeIndex })
      : null
    if (!resolved) throw new Error('数据源元数据不匹配，请重新添加影片')
    return { sourceUrl: movie.serverProxy === true ? buildCmsProxyUrl(resolved.url, resolved.headers, true) : resolved.url,
      audioUrl: undefined, videoCodec: undefined, audioCodec: undefined, headers: undefined,
      format: resolved.format as MediaFormat, duration: movie.duration ?? 0, reusedRecoveryUrl: false,
      noProxyFallback: movie.serverProxy !== true, playsvideoEnabled: movie.playsvideoEnabled !== false }
  }
  // Room members stream FTP through their own authentication; never reuse an owner's ticket.
  if (sourceType === 'ftp' && movie.path && movie.serverUrl) {
    return { sourceUrl: '/api/ftp/stream?movieId=' + movie.id, format: movie.format || detectMediaFormat(movie.path),
      duration: movie.duration ?? 0, reusedRecoveryUrl: false, playsvideoEnabled: movie.playsvideoEnabled !== false }
  }
  if (sourceType === 'anime') {
    // ani-subs 番剧源：URL 短期有效，每次播放都通过 sourceMeta 重新解析
    // recovery 场景下也强制重新解析，因为旧 URL 大概率已过期
    return resolveAnimeOnline(movie)
  }

  // 非 B站 源：直接使用影片记录字段（Movie 类型不含 headers，见 roomStore）
  // server-files 源按「当前客户端」重建代理 URL：旧记录可能存的是添加者的
  // 绝对 API 地址，外网/跨域观众无法访问；重建为相对路径后所有客户端都
  // 指向各自可达的同源后端（文件路径保存在 movie.path）。
  if (sourceType === 'server-files' && movie.path) {
    const format = movie.format || detectMediaFormat(movie.path)
    return {
      sourceUrl: buildServerFileProxyUrl(movie.path, movie.id),
      audioUrl: movie.audioUrl,
      format,
      videoCodec: movie.videoCodec,
      audioCodec: movie.audioCodec,
      cid: movie.cid,
      duration: movie.duration || 0,
      currentQn: movie.currentQn,
      acceptQuality: movie.acceptQuality,
      headers: undefined,
      reusedRecoveryUrl: false,
      playsvideoEnabled: movie.playsvideoEnabled !== false,
    }
  }

  // Refresh capabilities, credentials and legacy HLS formats on every playback.
  if (sourceType === 'emby' || sourceType === 'jellyfin') {
    const source = await getEmbyApiMovieSource(sourceType, movie.id,
      getEmbyMediaSourceId(movie.url), undefined, movie.directLink === true)
    const sourceUrl = movie.directLink === true
      ? source.resolvedDirectUrl || source.directUrl : source.streamUrl
    if (!sourceUrl) throw new Error('未取得影片播放地址')
    return { sourceUrl, format: source.format, audioCodec: source.audioCodec ?? undefined,
      duration: source.duration || movie.duration || 0, reusedRecoveryUrl: false,
      playsvideoEnabled: movie.playsvideoEnabled !== false, noProxyFallback: movie.directLink === true }
  }

  // 其余源（webdav / openlist / ftp / smb / url 等）：
  // format 兜底从 URL 扩展名自动推断。MKV 快速路径判定与 server-files
  // 一致：原生友好编码直通原生播放，跨域 URL 由 direct 引擎的代理策略
  // （直连失败回退服务器代理）兜底，原生失败再回退 playsvideo 管线。
  // 挂载直链模式（directLink）例外：直连失败不回退服务器代理，直接提示。
  //
  // openlist/webdav 直链影片：播放时向后端实时解析新鲜直链，不使用固化的
  // movie.url——签名直链会过期、源站地址/协议可能随时间变化（对齐 synctv
  // 的 play-time 解析语义；后端 5 分钟 TTL 缓存 + 单飞去重，附赠
  // upgradeDirectUrlValidated 的 https 活性校验）。解析失败保留业务错误并停止；
  // 禁止用过期签名或其他代理路径掩盖准入、凭证和挂载错误。
  let effectiveUrl = movie.url
  if (
    movie.directLink === true &&
    (sourceType === 'openlist' || sourceType === 'webdav')
  ) {
    effectiveUrl = await resolveMovieDirectUrl(movie.id, { force: refreshDirectUrl })
  }
  const inferredFormat = movie.format || detectMediaFormat(effectiveUrl)
  return {
    sourceUrl: effectiveUrl,
    audioUrl: movie.audioUrl,
    format: inferredFormat,
    videoCodec: movie.videoCodec,
    audioCodec: movie.audioCodec,
    cid: movie.cid,
    duration: movie.duration || 0,
    currentQn: movie.currentQn,
    acceptQuality: movie.acceptQuality,
    headers: undefined,
    reusedRecoveryUrl: false,
    playsvideoEnabled: movie.playsvideoEnabled !== false,
    noProxyFallback: movie.directLink === true,
  }
}
