import type { CmsSourceMeta } from '@/modules/cms/types'
import { getEmbeddedProxyStatus } from '../../platform/bilibiliProxy'
import { create } from 'zustand'
import { unwrapCliProxyUrl } from '@/modules/bilibili/cliApi'
import { reconcilePlaybackPolicies, moviePlaybackPolicy, type MovieSettingsOperation } from '@/modules/room/watch-together/runtime-settings'
import { getEmbyApiMovieSource } from '@/modules/emby/embyApi'
import { canSwitchEmbyPlayback, getEmbyMediaSourceId, embyPlaybackUpdate } from '@/modules/emby/playbackMode'
import { beginMediaLibraryChange } from '@/modules/emby/mediaLibraryOperation'
import { useAuthStore } from './authStore'
import { apiFetch, safeJson, getApiUrl } from '@/lib/api'
import type {
  ResolvedSource,
  QualityOption,
} from '@/modules/room/watch-together/resolveSource'
import type { BilibiliVideoPage } from '@/modules/bilibili/types'
import type { MediaFormat } from '@/lib/mediaFormat'
import type { WatchTogetherState } from '@/modules/sync-playback/types'
import type { AniSubsEpisode } from '@/modules/anisubs/types'
import { useMusicStore } from '@/modules/music/store'
import {
  DEFAULT_MOVIE_PERMISSION,
  type MoviePermission,
} from './moviePermission'

/**
 * ani-subs 番剧源元数据。
 *
 * 存储 sourceId 和 episode 信息，用于播放时重新解析播放地址。
 * 仅 sourceType='anime' 时有值。
 * ani-subs 的视频地址通常带 token/signature，短期有效，
 * 刷新后需要通过 sourceMeta 重新解析，而非使用过期的 URL。
 */
export interface AniSubsSourceMeta {
  sourceId: string
  episode: AniSubsEpisode
  originalTitle: string
}

/**
 * 爬虫引擎搜索到的影片元数据。
 *
 * 播放地址由站点规则实时解析，通常带时效签名；播放时必须用 pageUrl
 * 重新解析，不能依赖落库的直链（几分钟后就可能 402/失效）。
 */
export interface CrawlerSourceMeta {
  kind: 'crawler'
  /** 后端 sourceMeta 校验要求该字段存在，这里复用详情页地址 */
  sourceId: string
  /** 搜索结果里的详情页/播放页地址，用于重新解析 */
  pageUrl: string
  site?: string
  ruleId?: string
  title?: string
  /** 解析时引擎返回的请求头（Referer/UA 等），重解析失败时兜底 */
  headers?: Record<string, string>
  /** 站点支持的清晰度档位名（规则返回 qualities 时才有；供播放器下拉选择） */
  qualities?: string[]
  /** 当前选中的清晰度档位名；缺省表示站点只有一档或未选择 */
  quality?: string
}

/** AniCh 源元数据：播放时按 playbackParams 里的番剧 id 和集数重新解析线路 */
export interface AnichSourceMeta extends AniSubsSourceMeta {
  kind: 'anich'
}

/** HPP 插件条目需要带上插件与分集身份重新取流。 */
export interface HghubSourceMeta {
  kind: 'hghub'
  plugin: string
  mediaId: string
  episodeId: string
  playlistId?: string
  serverId?: string
  originalTitle?: string
}

/** 影片元数据联合类型（ani-subs（含 Kazumi）/ AniCh / CMS / HGhub / 爬虫引擎） */
export type MovieSourceMeta =
  AniSubsSourceMeta | AnichSourceMeta | CmsSourceMeta | CrawlerSourceMeta | HghubSourceMeta

function jsonHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json' }
}

export interface Viewer {
  socketId: string
  userId?: number
  /** 游客身份：逐人点片权限对游客按它记账（登录用户为空） */
  guestId?: string
  username?: string
  // socket.data.role: 'root' | 'admin' | 'user' | 'guest'
  role?: string
  // 是否被禁言（由房主端基于 mutedViewerIds 计算）
  muted?: boolean
}

export type RoomMode = 'screen-share' | 'watch-together' | 'listen-together'
export type ShareMethod = 'webrtc' | 'stream-push'

/** OBS 推流状态 */
export type StreamStatus = 'live' | 'offline' | 'unknown'

export interface RoomSettings {
  password: string | null
  maxViewers: number | null
  requireApproval: boolean
}

export type MovieSourceType =
  'bilibili' | 'mp4' | 'webdav' | 'ftp' | 'openlist' | 'smb' | string

export interface Movie {
  id: number
  sourceType: MovieSourceType
  title: string
  url: string
  cover?: string | null
  order?: number
  createdAt: string
  updatedAt?: string
  // 源类型特有参数
  serverUrl?: string | null
  path?: string | null
  username?: string | null
  serverProxy?: boolean
  sourceMountId?: number | null
  directLink?: boolean
  /** 影片级浏览器播放引擎（playsvideo）开关：false 时强制原生直连播放 */
  playsvideoEnabled?: boolean
  /** 仅允许 CLI 模式（B站 番剧/影视）：全房间必须各自连接 CLI 观看，服务器零媒体流量 */
  cliOnly?: boolean
  /** Emby/Jellyfin 专属：是否存在多版本；false 时影片卡不渲染清晰度选择框 */
  multiVersion?: boolean
  // 以下为前端解析得到的临时字段（不持久化到后端）
  cid?: number
  duration?: number
  videoUrl?: string
  audioUrl?: string
  videoCodec?: string
  audioCodec?: string
  /** 媒体容器格式。FTP/WebDAV/OpenList 可能返回 mkv/avi 等浏览器不支持的格式。 */
  format?: MediaFormat
  quality?: string
  // 持久化的清晰度信息
  currentQn?: number
  acceptQuality?: { id: number; label: string; resolution?: string }[]
  /** 多 P 视频的分集列表（单 P 视频为 undefined） */
  pages?: BilibiliVideoPage[]
  /** 当前播放的分集序号（从 1 开始，默认 1） */
  currentPage?: number
  /**
   * ani-subs 番剧源元数据。
   * 仅 sourceType='anime' 时有值，用于播放时重新解析播放地址。
   */
  sourceMeta?: MovieSourceMeta | null
}

export interface MovieDto {
  id: number
  roomId: string
  url: string
  title: string
  cover: string | null
  source: string | null
  audioUrl: string | null
  format: string | null
  videoCodec: string | null
  audioCodec: string | null
  duration: number | null
  cid: number | null
  currentQn: number | null
  acceptQuality: { id: number; label: string; resolution?: string }[] | null
  pages:
    | {
        page: number
        cid: number
        part: string
        duration: number
        epId?: number
        badge?: string
        /** Emby/Jellyfin 剧集卡：分集 itemId（切集解析用） */
        path?: string
        /** Emby/Jellyfin 剧集卡：分集所属挂载 ID */
        mountId?: number
      }[]
    | null
  currentPage: number | null
  serverUrl: string | null
  path: string | null
  username: string | null
  serverProxy?: boolean
  sourceMountId?: number | null
  directLink: boolean
  /** 影片级浏览器播放引擎（playsvideo）开关 */
  playsvideoEnabled?: boolean
  /** 仅允许 CLI 模式（B站 番剧/影视）：全房间必须各自连接 CLI 观看 */
  cliOnly?: boolean
  /** Emby/Jellyfin 专属：是否存在多版本；false 时不渲染清晰度选择框 */
  multiVersion?: boolean
  /** ani-subs 番剧源元数据（仅 source='anime' 时有值） */
  sourceMeta: MovieSourceMeta | null
  order: number
  createdAt: string
  updatedAt: string
}

export function mapDtoToMovie(dto: MovieDto): Movie {
  const sourceType = (dto.source as MovieSourceType) || 'mp4'
  return {
    id: dto.id,
    sourceType,
    title: dto.title,
    url: dto.url,
    cover: dto.cover,
    order: dto.order,
    serverUrl: dto.serverUrl,
    path: dto.path,
    username: dto.username,
    directLink: dto.directLink,
    serverProxy: dto.serverProxy === true,
    sourceMountId: dto.sourceMountId ?? null,
    playsvideoEnabled: dto.playsvideoEnabled !== false,
    cliOnly: dto.cliOnly === true,
    multiVersion: dto.multiVersion === true,
    audioUrl: dto.audioUrl ?? undefined,
    format: (dto.format as Movie['format']) ?? undefined,
    videoCodec: dto.videoCodec ?? undefined,
    audioCodec: dto.audioCodec ?? undefined,
    duration: dto.duration ?? undefined,
    cid: dto.cid ?? undefined,
    currentQn: dto.currentQn ?? undefined,
    acceptQuality: dto.acceptQuality ?? undefined,
    pages: dto.pages ?? undefined,
    currentPage: dto.currentPage ?? undefined,
    sourceMeta: dto.sourceMeta ?? null,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  const data = await safeJson<T>(res, {} as T)
  return data
}

// WatchTogetherState 的唯一权威定义在 sync-playback/types.ts，
// 此处 re-export 以保持向后兼容的导入路径（`import type { WatchTogetherState } from '@/store/roomStore'`）。
export type { WatchTogetherState }

/**
 * 预览播放请求：由 MoviePushPanel 等外部组件写入 store，
 * useWatchTogether 通过 effect 监听并调用内部 previewPlay 方法执行实际加载。
 * 用于解耦 UI 触发点与 useWatchTogether（后者在 WatchTogetherPanel 内部调用）。
 */
export interface PreviewPlayRequest {
  url: string
  title?: string
  sourceType?: string
  format?: MediaFormat
  audioUrl?: string
  videoCodec?: string
  audioCodec?: string
  headers?: Record<string, string>
  duration?: number
  /** 影片级浏览器播放引擎（playsvideo）开关：false 时强制原生直连播放 */
  playsvideoEnabled?: boolean
  /** true 禁止任何服务器媒体中转回退；缺省兼容旧预览发送端。 */
  noProxyFallback?: boolean
}

interface RoomState {
  /** Verified by register-host, or the server's explicit ownership transfer. */
  roomOwnerUserId: number | null
  setRoomOwnerUserId: (id: number | null) => void
  mediaAttachProgress: string
  setMediaAttachProgress: (text: string) => void
  hostOffline: boolean
  setHostOffline: (offline: boolean) => void
  roomId: string
  roomName: string
  password: string
  maxViewers: number | null
  mode: RoomMode
  /**
   * 当前活跃房间 ID。
   * - 用户进入房间时设置（房主创建/观众加入）
   * - 用户导航到非房间页面（如个人中心）时保留，RoomPage 卸载但不清除
   * - 用户明确退出房间（点击返回按钮）时清除为 null
   * 前端据此在非房间页面右上角显示"回到房间"浮动入口。
   */
  activeRoomId: string | null
  setActiveRoomId: (id: string | null) => void
  // 投屏模式（mode === 'screen-share'）下的子模式
  shareMethod: ShareMethod
  viewers: Viewer[]
  // 被禁言观众 userId 列表（仅房主维护，观众端不展示）
  mutedViewerIds: number[]
  /**
   * 房管（协管员）userId 列表（全员同步）。
   * 观众进入房间时由服务器推送初始列表（moderators-changed 事件），
   * 房主任命/撤销时广播增量更新。房管可执行影片管理、成员管理
   * （禁言/踢出，含语音），不可转交房主/修改房间设置。
   */
  moderators: number[]
  setModerators: (moderators: number[]) => void
  /**
   * 游客房管的 socketId 列表（全员同步）。
   *
   * 游客没有 userId（恒为 0），后端把游客房管按连接身份记在内存里，
   * 随 moderators-changed 事件用 guestModerators 字段一起下发；
   * 游客离开房间 / 断线即失效。前端判定房管要同时看两份名单。
   */
  guestModerators: string[]
  setGuestModerators: (socketIds: string[]) => void
  // 房间运行时设置（密码/上限/审批开关）
  roomSettings: RoomSettings
  /** 一起看「允许成员点片」房间级权限（房主设置，全员同步） */
  moviePermission: MoviePermission
  isSharing: boolean
  isPaused: boolean
  watchTogether: WatchTogetherState
  movies: Movie[]
  currentMovieId: number | null
  pendingQualityChange: { movieId: number; resolved: ResolvedSource; sessionVersion?: number } | null
  /**
   * 观众端通过本地 CLI 自主切换的清晰度解析结果。
   * 仅影响当前客户端播放，不写入影片列表也不广播给房主/其他观众。
   */
  viewerCliResolvedSource: { movieId: number; resolved: ResolvedSource; sessionVersion?: number } | null
  setViewerCliResolvedSource: (
    value: { movieId: number; resolved: ResolvedSource; sessionVersion?: number } | null
  ) => void
  /**
   * 观众端「仅允许CLI模式」未满足标记（当前影片 cliOnly 且本机 CLI 未连接）。
   * 非空时播放器不挂载源并显示 CLI 安装引导，避免回退服务器转发或黑屏。
   */
  viewerCliRequiredMovieId: number | null
  setViewerCliRequiredMovieId: (movieId: number | null) => void
  /** 待处理的预览播放请求（由 MoviePushPanel 触发，useWatchTogether 消费） */
  pendingPreviewPlay: PreviewPlayRequest | null
  /**
   * 待处理的 B站 重新解析请求计数器（由 BilibiliParseSettings 触发，useWatchTogether 消费）。
   * 使用计数器而非布尔值，确保连续多次触发都能被消费（每次 set 都会使值变化）。
   */
  pendingReloadBilibili: number
  /**
   * 观众端待处理的源重载计数器（由 BilibiliParseSettings 触发，useWatchTogether 消费）。
   * 观众切换 CLI 等仅影响本客户端的代理设置后，需要重新 attach 当前源以生效。
   */
  pendingViewerSourceReload: number
  /**
   * MSE 流重新加载（seek 到未缓冲区域）状态。
   * - isReloading=true 期间进度条显示 reloadTargetTime 而非 video.currentTime（避免归零）
   * - 同时在播放器上展示加载动画
   * 纯 UI 状态，不广播到后端。房主与观众端各自独立维护。
   */
  isReloading: boolean
  reloadTargetTime: number | null
  /**
   * 缓冲模式下载进度（房主/观众共享）。
   * - 非空时表示正在下载 m4s 流到 IndexedDB
   * - 完成或失败后置为 null
   * 由 useWatchTogether（房主）和 useViewerStateSync（观众）共同写入，
   * UI 从此读取以显示缓冲进度覆盖层。
   */
  bufferProgress: {
    downloaded: number
    total: number
    title: string
  } | null
  setBufferProgress: (
    progress: { downloaded: number; total: number; title: string } | null
  ) => void
  /**
   * 房主端「自动通过申请」开关。
   * 开启后，seek / 暂停 / 继续播放 申请自动通过，无需手动确认。
   * 放在 roomStore 中，方便 RoomInfoPanel 与 WatchTogetherPanel 共享。
   */
  autoApproveRequests: boolean
  /** OBS 推流状态（stream-push 子模式专用）。
   * - live：NMS 已收到推流
   * - offline：NMS 未收到推流或推流已结束
   * - unknown：初始状态，尚未收到 stream-status 事件
   * 放在 roomStore 中实现单一数据源，供 SharePage、WatchPage、StreamStatusPanel 等组件共享。
   */
  streamStatus: StreamStatus
  setStreamStatus: (status: StreamStatus) => void
  /**
   * OBS 推流密钥（stream-push 子模式专用）。
   * 与 roomId 分离，用于 OBS 推流码和 HTTP-FLV 拉流 URL。
   */
  streamKey: string | null
  setStreamKey: (key: string | null) => void
  setReloadingState: (isReloading: boolean, targetTime: number | null) => void
  toggleAutoApproveRequests: () => void
  /**
   * 退出房间：清除 activeRoomId 并重置全部房间状态。
   * 用于用户明确离开房间（点击返回按钮）时调用，
   * 与"导航到其他页面但保留房间"的场景区分。
   */
  exitRoom: () => void
  setRoomId: (id: string) => void
  setRoomName: (name: string) => void
  setPassword: (password: string) => void
  setMaxViewers: (max: number | null) => void
  setMode: (mode: RoomMode) => void
  setShareMethod: (method: ShareMethod) => void
  addViewer: (viewer: Viewer) => void
  removeViewer: (viewerSocketId: string) => void
  /** 观众在房间内改了昵称：就地更新显示名（不新增/不重排） */
  renameViewer: (viewerSocketId: string, username: string) => void
  setViewers: (viewers: Viewer[]) => void
  setMutedViewerIds: (ids: number[]) => void
  addMutedViewer: (userId: number) => void
  removeMutedViewer: (userId: number) => void
  setRoomSettings: (settings: Partial<RoomSettings>) => void
  setMoviePermission: (permission: MoviePermission) => void
  setIsSharing: (value: boolean) => void
  setIsPaused: (value: boolean) => void
  setWatchTogether: (state: Partial<WatchTogetherState>) => void
  setMovies: (movies: Movie[]) => void
  setCurrentMovieId: (id: number | null) => void
  setPendingQualityChange: (
    value: { movieId: number; resolved: ResolvedSource; sessionVersion?: number } | null
  ) => void
  setPendingPreviewPlay: (value: PreviewPlayRequest | null) => void
  /** 触发一次 B站 重新解析（计数器递增） */
  triggerReloadBilibili: () => void
  /** 触发观众端重新 attach 当前源（计数器递增） */
  triggerViewerSourceReload: () => void
  reset: () => void
  // REST API
  fetchMovies: (roomId: string) => Promise<void>
  addMovie: (
    roomId: string,
    payload: {
      url: string
      title: string
      cover?: string
      source?: string
      audioUrl?: string
      format?: string
      videoCodec?: string
      audioCodec?: string
      duration?: number
      cid?: number
      currentQn?: number
      acceptQuality?: { id: number; label: string; resolution?: string }[]
      pages?:
        | {
            page: number
            cid: number
            part: string
            duration: number
            epId?: number
            badge?: string
            /** Emby/Jellyfin 剧集卡：分集 itemId（切集解析用） */
            path?: string
            /** Emby/Jellyfin 剧集卡：分集所属挂载 ID */
            mountId?: number
          }[]
        | null
      currentPage?: number
      serverUrl?: string
      path?: string
      username?: string
      password?: string
  serverProxy?: boolean
  sourceMountId?: number | null
  directLink?: boolean
      /** Emby/Jellyfin 专属：是否存在多版本；false 时不渲染清晰度选择框 */
      multiVersion?: boolean
      /** 影片级浏览器播放引擎（playsvideo）开关：false 时强制原生直连播放 */
      playsvideoEnabled?: boolean
      sourceMeta?: MovieSourceMeta | null
      cliOnly?: boolean
    }
  ) => Promise<ReturnType<typeof mapDtoToMovie> | undefined>
  updateMovie: (
    roomId: string,
    movieId: number,
    payload: {
      url?: string
      title?: string
      cover?: string | null
      order?: number
      audioUrl?: string
      format?: string
      videoCodec?: string
      audioCodec?: string
      duration?: number
      cid?: number
      currentQn?: number
      acceptQuality?: QualityOption[]
      pages?:
        | {
            page: number
            cid: number
            part: string
            duration: number
            epId?: number
            badge?: string
            /** Emby/Jellyfin 剧集卡：分集 itemId（切集解析用） */
            path?: string
            /** Emby/Jellyfin 剧集卡：分集所属挂载 ID */
            mountId?: number
          }[]
        | null
      currentPage?: number
      serverUrl?: string
      path?: string
      username?: string
      password?: string
  playsvideoEnabled?: boolean
  serverProxy?: boolean
  sourceMountId?: number | null
  directLink?: boolean
      sourceMeta?: MovieSourceMeta | null
      /** 仅允许 CLI 模式（B站 番剧/影视） */
      cliOnly?: boolean
      multiVersion?: boolean
    }
  ) => Promise<Movie | undefined>
  movieSettingsOperations: Record<number, MovieSettingsOperation>
  saveMoviePlaybackSettings: (movieId: number, payload: { serverProxy?: boolean; playsvideoEnabled?: boolean }) => Promise<void>
  finishMoviePlaybackSettings: (movieId: number, token: number, error?: string) => void
  removeMovie: (roomId: string, movieId: number) => Promise<void>
  clearMovies: (roomId: string) => Promise<void>
  roomSessionRevision: number
  autoContinueRevision: number
  autoContinueEnabled: boolean
  setAutoContinueEnabled: (enabled: boolean) => void
  reorderMovies: (roomId: string, orderedIds: number[]) => Promise<void>
}

let movieSettingsToken = 0
let movieFetchSequence = 0
let policyRefreshPending = false

const defaultState = {
  movieSettingsOperations: {} as Record<number, MovieSettingsOperation>,
  roomOwnerUserId: null as number | null,
  hostOffline: false,
  mediaAttachProgress: '',
  roomSessionRevision: 0,
  autoContinueRevision: 0,
  autoContinueEnabled: false,
  roomId: '',
  roomName: '',
  password: '',
  maxViewers: null as number | null,
  mode: 'watch-together' as RoomMode,
  activeRoomId: null as string | null,
  shareMethod: 'webrtc' as ShareMethod,
  viewers: [],
  mutedViewerIds: [] as number[],
  moderators: [] as number[],
  guestModerators: [] as string[],
  roomSettings: {
    password: null as string | null,
    maxViewers: null as number | null,
    requireApproval: true,
  } as RoomSettings,
  moviePermission: { ...DEFAULT_MOVIE_PERMISSION },
  isSharing: false,
  isPaused: false,
  watchTogether: {
    sourceUrl: '',
    sourceType: 'url' as const,
    isPlaying: false,
    currentTime: 0,
    playbackRate: 1,
    duration: 0,
  },
  movies: [],
  currentMovieId: null,
  pendingQualityChange: null,
  viewerCliResolvedSource: null,
  viewerCliRequiredMovieId: null,
  pendingPreviewPlay: null,
  pendingReloadBilibili: 0,
  pendingViewerSourceReload: 0,
  isReloading: false,
  reloadTargetTime: null,
  bufferProgress: null as {
    downloaded: number
    total: number
    title: string
  } | null,
  autoApproveRequests: true,
  streamStatus: 'unknown' as StreamStatus,
  streamKey: null,
}

export const useRoomStore = create<RoomState>((set, get) => ({
  setMediaAttachProgress: mediaAttachProgress => set({ mediaAttachProgress }),
  setHostOffline: hostOffline => set({ hostOffline }),
  ...defaultState,
  setRoomOwnerUserId: (roomOwnerUserId) => set({ roomOwnerUserId }),
  setAutoContinueEnabled: (enabled) => set(state => ({ autoContinueEnabled: enabled, autoContinueRevision: state.autoContinueRevision + 1 })),
  setRoomId: (id) => set({ roomId: id, movieSettingsOperations: {}, roomSessionRevision: get().roomSessionRevision + 1, ...(id !== get().roomId ? { autoContinueEnabled: false } : {}) }),
  setRoomName: (name) => set({ roomName: name }),
  setModerators: (moderators) => set({ moderators }),
  setGuestModerators: (guestModerators) => set({ guestModerators }),
  setPassword: (password) => set({ password }),
  setMaxViewers: (max) => set({ maxViewers: max }),
  setMode: (mode) => set({ mode, ...(mode !== get().mode ? { autoContinueEnabled: false } : {}) }),
  setShareMethod: (method) => set({ shareMethod: method }),
  setStreamStatus: (status) => set({ streamStatus: status }),
  setStreamKey: (key) => set({ streamKey: key }),
  addViewer: (viewer) =>
    set((state) => {
      if (state.viewers.some((v) => v.socketId === viewer.socketId)) {
        return {}
      }
      const muted =
        viewer.userId != null
          ? state.mutedViewerIds.includes(viewer.userId)
          : false
      return { viewers: [...state.viewers, { ...viewer, muted }] }
    }),
  removeViewer: (socketId) =>
    set((state) => ({
      viewers: state.viewers.filter((v) => v.socketId !== socketId),
    })),
  renameViewer: (socketId, username) =>
    set((state) => ({
      viewers: state.viewers.map((v) =>
        v.socketId === socketId ? { ...v, username } : v
      ),
    })),
  setViewers: (viewers) =>
    set((state) => ({
      viewers: viewers.map((v) => ({
        ...v,
        muted:
          v.userId != null ? state.mutedViewerIds.includes(v.userId) : false,
      })),
    })),
  setMutedViewerIds: (ids) =>
    set((state) => ({
      mutedViewerIds: ids,
      viewers: state.viewers.map((v) => ({
        ...v,
        muted: v.userId != null ? ids.includes(v.userId) : false,
      })),
    })),
  addMutedViewer: (userId) =>
    set((state) => {
      if (state.mutedViewerIds.includes(userId)) return {}
      const ids = [...state.mutedViewerIds, userId]
      return {
        mutedViewerIds: ids,
        viewers: state.viewers.map((v) => ({
          ...v,
          muted: v.userId != null ? ids.includes(v.userId) : false,
        })),
      }
    }),
  removeMutedViewer: (userId) =>
    set((state) => {
      if (!state.mutedViewerIds.includes(userId)) return {}
      const ids = state.mutedViewerIds.filter((id) => id !== userId)
      return {
        mutedViewerIds: ids,
        viewers: state.viewers.map((v) => ({
          ...v,
          muted: v.userId != null ? ids.includes(v.userId) : false,
        })),
      }
    }),
  setRoomSettings: (settings) =>
    set((state) => ({
      roomSettings: { ...state.roomSettings, ...settings },
      // 同步顶层 maxViewers/password 用于历史调用方
      ...(settings.maxViewers !== undefined
        ? { maxViewers: settings.maxViewers }
        : {}),
      ...(settings.password !== undefined
        ? { password: settings.password ?? '' }
        : {}),
    })),
  setMoviePermission: (permission) => set({ moviePermission: permission }),
  setIsSharing: (value) => set({ isSharing: value }),
  setIsPaused: (value) => set({ isPaused: value }),
  setWatchTogether: (updates) =>
    set((state) => ({
      watchTogether: { ...state.watchTogether, ...updates },
    })),
  setMovies: (incoming) => {
    const state = get()
    const { movies, conflict } = reconcilePlaybackPolicies(incoming, state.movies, state.movieSettingsOperations)
    set({ movies })
    if (conflict && state.roomId && !policyRefreshPending && !Object.values(state.movieSettingsOperations).some(item => item.status === 'saving')) {
      policyRefreshPending = true
      void get().fetchMovies(state.roomId).catch(() => {}).finally(() => { policyRefreshPending = false })
    }
  },
  setCurrentMovieId: (id) => set({ currentMovieId: id, viewerCliRequiredMovieId: null }),
  setPendingQualityChange: (value) => set({ pendingQualityChange: value }),
  setViewerCliResolvedSource: (value) =>
    set({ viewerCliResolvedSource: value ? { ...value, sessionVersion: getEmbeddedProxyStatus().sessionVersion } : null }),
  setViewerCliRequiredMovieId: (movieId) => set({ viewerCliRequiredMovieId: movieId }),
  setPendingPreviewPlay: (value) => set({ pendingPreviewPlay: value }),
  triggerReloadBilibili: () =>
    set((state) => ({
      pendingReloadBilibili: state.pendingReloadBilibili + 1,
    })),
  triggerViewerSourceReload: () =>
    set((state) => ({
      pendingViewerSourceReload: state.pendingViewerSourceReload + 1,
    })),
  setReloadingState: (isReloading, targetTime) =>
    set({ isReloading, reloadTargetTime: targetTime }),
  setBufferProgress: (progress) => set({ bufferProgress: progress }),
  toggleAutoApproveRequests: () =>
    set((state) => ({ autoApproveRequests: !state.autoApproveRequests })),
  setActiveRoomId: (id) => set({ activeRoomId: id }),
  exitRoom: () => {
    set({ ...defaultState, roomSessionRevision: get().roomSessionRevision + 1 })
    // 离开房间时同步重置一起听模块状态（队列/播放镜像/提示等），
    // 避免进入下一个房间时残留上一房间的音乐状态
    useMusicStore.getState().reset()
  },
  reset: () => {
    set({ ...defaultState, roomSessionRevision: get().roomSessionRevision + 1 })
    // 同上：roomStore 重置（切换房间/创建新房间）时联动清理音乐状态
    useMusicStore.getState().reset()
  },

  // REST API 调用：成功后由后端 socket 广播 movie-list 刷新本地 state；
  // 失败时抛出错误，调用方负责提示用户且不更新本地 state。
  fetchMovies: async (roomId) => {
    const fetchSequence = ++movieFetchSequence
    const revision = get().roomSessionRevision
    const server = getApiUrl()
    const policyRevision = JSON.stringify(Object.entries(get().movieSettingsOperations).map(([id, item]) => [id, item.token, item.status === 'saving']))
    const res = await apiFetch(
      `/api/rooms/${encodeURIComponent(roomId)}/movies`
    )
    const data = await parseResponse<{
      success: boolean
      message?: string
      movies?: MovieDto[]
    }>(res)
    if (!res.ok || !data.success || !Array.isArray(data.movies)) {
      throw new Error(data.message || '获取影片列表失败')
    }
    if (fetchSequence === movieFetchSequence && get().roomId === roomId && get().roomSessionRevision === revision && getApiUrl() === server &&
      policyRevision === JSON.stringify(Object.entries(get().movieSettingsOperations).map(([id, item]) => [id, item.token, item.status === 'saving']))) {
      const incoming = data.movies.map(mapDtoToMovie)
      const operations = { ...get().movieSettingsOperations }
      for (const movie of incoming) {
        const operation = operations[movie.id]
        if (operation && operation.status !== 'saving') operations[movie.id] = { ...operation,
          confirmed: moviePlaybackPolicy(movie) }
      }
      set({ movies: reconcilePlaybackPolicies(incoming, get().movies, operations).movies, movieSettingsOperations: operations })
    }
  },

  addMovie: async (roomId, payload) => {
    payload = { ...payload, url: unwrapCliProxyUrl(payload.url), audioUrl: payload.audioUrl ? unwrapCliProxyUrl(payload.audioUrl) : undefined }
    const context = get()
    const res = await apiFetch(
      `/api/rooms/${encodeURIComponent(roomId)}/movies`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(payload),
      }
    )
    const data = await parseResponse<{
      success: boolean
      message?: string
      movie?: MovieDto
    }>(res)
    if (!res.ok || !data.success) {
      throw new Error(data.message || '新增影片失败')
    }
    // 不直接更新本地 state，等待后端广播 movie-list 刷新。
    // 返回后端创建的影片（含 id）：添加流程需要即时拿到 id 持久化
    // 解析偏好（BilibiliParseSettings），对齐预览与正式播放的解析语义。
    return data.movie ? mapDtoToMovie(data.movie) : undefined
  },

  updateMovie: async (roomId, movieId, payload) => {
    const revision = get().roomSessionRevision
    const server = getApiUrl()
    payload = { ...payload, url: payload.url ? unwrapCliProxyUrl(payload.url) : undefined, audioUrl: payload.audioUrl ? unwrapCliProxyUrl(payload.audioUrl) : undefined }
    const res = await apiFetch(
      `/api/rooms/${encodeURIComponent(roomId)}/movies/${movieId}`,
      {
        method: 'PUT',
        headers: jsonHeaders(),
        body: JSON.stringify(payload),
      }
    )
    const data = await parseResponse<{ success: boolean; message?: string; movie?: MovieDto }>(
      res
    )
    if (!res.ok || !data.success) {
      throw new Error(data.message || '更新影片失败')
    }
    if (get().roomId !== roomId || get().roomSessionRevision !== revision || getApiUrl() !== server) return undefined
    return data.movie ? mapDtoToMovie(data.movie) : undefined
  },

  finishMoviePlaybackSettings: (movieId, token, error) => {
    const operation = get().movieSettingsOperations[movieId]
    if (!operation || operation.token !== token) return
    set({ movieSettingsOperations: { ...get().movieSettingsOperations, [movieId]: {
      ...operation, status: error ? 'error' : 'idle', error,
    } } })
  },

  saveMoviePlaybackSettings: async (movieId, payload) => {
    const context = get()
    const { roomId, roomSessionRevision: revision } = context
    const server = getApiUrl()
    const user = useAuthStore.getState().user
    const movie = context.movies.find(item => item.id === movieId)
    if (!roomId || !movie || movie.sourceType === 'bilibili' || context.mode === 'screen-share') return
    if (!user || (user.role !== 'root' && String(user.id) !== String(context.roomOwnerUserId))) throw new Error('没有影片编辑权限')
    const previous = context.movieSettingsOperations[movieId]
    if (previous?.status === 'saving' || previous?.status === 'applying') return
    const token = ++movieSettingsToken
    const mediaCurrent = beginMediaLibraryChange(movieId)
    const current = () => get().roomId === roomId && get().roomSessionRevision === revision && getApiUrl() === server &&
      get().movieSettingsOperations[movieId]?.token === token && get().movies.some(item => item.id === movieId)
    set({ movieSettingsOperations: { ...context.movieSettingsOperations, [movieId]: { token, status: 'saving', requested: payload } } })
    try {
      let update: Parameters<RoomState['updateMovie']>[2] = payload
      if ((movie.sourceType === 'emby' || movie.sourceType === 'jellyfin') && payload.serverProxy !== undefined) {
        if (!canSwitchEmbyPlayback(movie)) throw new Error('内网挂载仅支持服务器中转')
        const source = await getEmbyApiMovieSource(movie.sourceType, movieId, getEmbyMediaSourceId(movie.url))
        if (!current()) return
        if (!mediaCurrent()) throw new Error('影片版本已变更，请重试')
        const latestUser = useAuthStore.getState().user
        if (!latestUser || (latestUser.role !== 'root' && String(latestUser.id) !== String(get().roomOwnerUserId))) {
          throw new Error('播放权限已变更，请刷新片单')
        }
        const { serverProxy, ...enginePolicy } = payload
        update = { ...enginePolicy, ...embyPlaybackUpdate(source, !serverProxy) }
      }
      let confirmed = await get().updateMovie(roomId, movieId, update)
      if (!current()) return
      if (!confirmed) {
        // Old servers may omit the movie response. Confirm via REST, not Socket ordering.
        const res = await apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/movies`)
        const data = await parseResponse<{ success: boolean; movies?: MovieDto[]; message?: string }>(res)
        if (!res.ok || !data.success) throw new Error(data.message || '无法确认已保存的播放设置')
        const dto = data.movies?.find(item => item.id === movieId)
        if (!dto) throw new Error('影片已删除')
        confirmed = mapDtoToMovie(dto)
      }
      if (!current()) return
      const latestUser = useAuthStore.getState().user
      if (!latestUser || (latestUser.role !== 'root' && String(latestUser.id) !== String(get().roomOwnerUserId))) {
        get().finishMoviePlaybackSettings(movieId, token, '播放权限已变更，请刷新片单')
        return
      }
      set({ movies: get().movies.map(item => item.id === movieId ? confirmed! : item),
        movieSettingsOperations: { ...get().movieSettingsOperations, [movieId]: { token,
          status: get().currentMovieId === movieId ? 'applying' : 'idle',
          requested: payload,
          confirmed: moviePlaybackPolicy(confirmed) } } })
      void get().fetchMovies(roomId).catch(() => {})
    } catch (error) {
      if (!current()) return
      get().finishMoviePlaybackSettings(movieId, token, error instanceof Error ? error.message : '保存失败')
      // A timeout can occur after the server saved. Read the authority instead of inverse PUT.
      await get().fetchMovies(roomId).catch(() => {})
      throw error
    }
  },

  removeMovie: async (roomId, movieId) => {
    const revision = get().roomSessionRevision
    const res = await apiFetch(
      `/api/rooms/${encodeURIComponent(roomId)}/movies/${movieId}`,
      {
        method: 'DELETE',
      }
    )
    const data = await parseResponse<{ success: boolean; message?: string }>(
      res
    )
    if (!res.ok || !data.success) {
      throw new Error(data.message || '删除影片失败')
    }
    if (get().roomId === roomId && get().roomSessionRevision === revision && get().currentMovieId === movieId) set({ currentMovieId: null })
  },

  clearMovies: async (roomId) => {
    const revision = get().roomSessionRevision
    const res = await apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/movies`, { method: 'DELETE' })
    const data = await parseResponse<{ success: boolean; removed?: number; message?: string }>(res)
    if (!res.ok || !data.success) throw new Error(data.message || (res.status === 404 ? '当前服务端不支持清空片单，请升级服务端' : '清空影片失败'))
    if (get().roomId === roomId && get().roomSessionRevision === revision) {
      set({ movies: [], currentMovieId: null, pendingQualityChange: null, viewerCliResolvedSource: null, autoContinueRevision: get().autoContinueRevision + 1, watchTogether: { ...get().watchTogether, isPlaying: false, sourceUrl: '' } })
    }
  },

  reorderMovies: async (roomId, orderedIds) => {
    const res = await apiFetch(
      `/api/rooms/${encodeURIComponent(roomId)}/movies/reorder`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ orderedIds }),
      }
    )
    const data = await parseResponse<{ success: boolean; message?: string }>(
      res
    )
    if (!res.ok || !data.success) {
      throw new Error(data.message || '重排序失败')
    }
    // 不直接更新本地 state，等待后端广播 movie-list 刷新
  },
}))
