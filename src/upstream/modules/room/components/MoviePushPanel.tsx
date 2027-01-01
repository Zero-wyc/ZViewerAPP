import { extractLiveRoomId, mapBilibiliLiveSource } from '@/modules/bilibili/live'
import { CmsSelector } from '@/modules/cms/CmsSelector'
import { HghubSelector } from '@/modules/hghub/HghubSelector'
import { buildHghubProxyUrl, resolveHghubEpisode, type HghubPlaybackParams } from '@/modules/hghub'
import { enumerateSeriesPages } from '@/modules/emby/seriesPages'
import { logicalConnectionUrl } from '../../../../platform/connectionTransport'
import { BiliSearchModal } from './BiliSearchModal'
import { TwitchSearchModal } from './TwitchSearchModal'
import { addTwitchMovie } from './twitch-submit'
import { EpisodeCard } from '@/components/EpisodeCard'
import { useFullMediaNames } from '@/hooks/useFullMediaNames'
import { episodeGridColumns, useEpisodeViewMode } from '@/hooks/useEpisodeViewMode'
import { isEmbeddedBilibiliHost, useEmbeddedProxyStatus } from '../../../../platform/bilibiliProxy'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Sheet } from '../../../../mobile/miuix/layers'
import { detectLinkSource, type LinkSource } from '../../../../mobile/miuix/media/linkSource'
import { EpisodeViewButton, NameMenu } from '../../../../mobile/miuix/media/DisplayMenu'
import { SearchBar } from '../../../../mobile/miuix/media/SearchBar'
import { SheetFoot } from '../../../../mobile/miuix/media/SheetFoot'
import { Loading } from '../../../../mobile/miuix/media/States'
import { Btn, Card, Note, PickRow, PillBtn, Row, SmallTitle, Spinner, SwitchRow, TextField } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { useRoomStore, type HghubSourceMeta } from '@/store/roomStore'
import { AniSubsSelector } from '@/modules/anisubs/AniSubsSelector'
import type { AniSubsEpisode } from '@/modules/anisubs'
import { KazumiSelector } from '@/modules/kazumi/KazumiSelector'
import {
  resolveBilibili,
  resolveFTP,
  buildBilibiliImageProxyUrl,
  getBilibiliQrCode,
  pollBilibiliQrCode,
  getBilibiliLoginStatus,
  getBilibiliUserInfo,
  logoutBilibili,
  type BilibiliUserInfo,
  type ResolvedSource,
  type FTPParams,
} from '@/modules/room/watch-together/resolveSource'
import {
  resolveBilibiliLive,
  resolveBilibiliWithOptions,
  filterQualitiesByVip,
} from '@/modules/bilibili/bilibiliApi'
import { setBilibiliParseOptions } from '@/modules/bilibili/parseOptions'
import { normalizeBilibiliInput, isBilibiliShortLink } from '@/modules/bilibili/input'
import {
  extractBvid,
  extractBilibiliPage,
  extractBangumiId,
  resolveBilibiliViaCli,
  resolveBangumiViaCli,
  CliConnectionError,
  CliResolveError,
} from '@/modules/bilibili/cliApi'
import {
  getBilibiliInputResolvePolicy,
  isBilibiliPgcMovie,
} from '@/modules/room/watch-together/movie-source-resolver'
import { CrawlerSearchModal } from './CrawlerSearchModal'
import {
  resolveOpenList,
  fetchOpenListDirectUrl,
} from '@/modules/openlist/openlistApi'
import { isInternalOpenListServer } from '@/modules/openlist/isInternal'
import OpenListBrowser from '@/modules/openlist/OpenListBrowser'
import {
  resolveEmby,
  browseEmbyMount,
  buildEmbyImageUrl,
} from '@/modules/emby/embyApi'
import type { EmbyDirectoryEntry } from '@/modules/emby/types'
import {
  resolveJellyfin,
  browseJellyfinMount,
} from '@/modules/jellyfin/jellyfinApi'
import { resolveWebDAV, fetchWebDAVDirectUrl } from '@/modules/webdav/webdavApi'
import MountBrowser from '@/modules/mounts/MountBrowser'
import WebDAVBrowser from '@/modules/webdav/WebDAVBrowser'
import { resolveFTP as resolveFTPNew } from '@/modules/ftp/ftpApi'
import ServerFilesBrowser from '@/modules/server-files/ServerFilesBrowser'
import {
  resolveServerFile,
  buildServerFileProxyUrl,
} from '@/modules/server-files/serverFilesApi'
import { detectMediaFormat, type MediaFormat } from '@/lib/mediaFormat'
import {
  fetchAllMounts,
  MountFormModal,
  MountManager,
  type UnionMount,
  type MountType,
} from '@/modules/mounts'
import { useAuthStore } from '@/store/authStore'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'

/** 搜索类片源：点一行直接打开对应的搜索页 */
type SearchSource =
  | 'bilibili'
  | 'crawler'
  | 'anime'
  | 'kazumi'
  | 'cms'
  | 'hghub'
  // Twitch 直播与往期直播：频道链接一步解析入库（无清晰度中间态）
  | 'twitch'
/** 文件类片源：先进一页选挂载、路径和播放方式 */
type FileSource = MountType | 'server-files'
type SourceType = SearchSource | FileSource | LinkSource

// Twitch 直播与服务端 v5.4.3 一致按 Beta 功能门控（国内需域前置直连，稳定性仍在观察）
const BETA_ONLY_OPTIONS = new Set(['anime', 'kazumi', 'cms', 'hghub', 'twitch', 'crawler'] as SearchSource[])

const CRAWL_GROUP_SOURCES = new Set<string>([
  'crawler',
  'anime',
  'kazumi',
  'cms',
  'hghub',
])

const SEARCH_SOURCES: { value: SearchSource; label: string; sub?: string }[] = [
  { value: 'bilibili', label: '哔哩哔哩' },
  { value: 'crawler', label: '全网搜片', sub: '按房间可用的站点规则搜索' },
  { value: 'anime', label: 'AniSubs 番剧源' },
  { value: 'kazumi', label: 'Kazumi 番剧源' },
  { value: 'cms', label: 'TVBox 采集源' },
  { value: 'hghub', label: 'HGhub 插件源' },
  { value: 'twitch', label: 'Twitch 直播' },
]

const LINK_LABELS: Record<LinkSource, string> = {
  bilibili: '哔哩哔哩',
  twitch: 'Twitch',
  mp4: '视频直链',
}

const MOUNT_LABELS: Record<MountType, string> = {
  emby: 'Emby',
  jellyfin: 'Jellyfin',
  webdav: 'WebDAV',
  ftp: 'FTP',
  openlist: 'OpenList',
}
const MOUNT_TYPES = Object.keys(MOUNT_LABELS) as MountType[]

async function resolveHghubSelection(plugin: string, episode: AniSubsEpisode, title: string, serverProxy: boolean) {
  const raw = episode.playbackParams as Partial<HghubPlaybackParams> | null
  if (!raw || typeof raw.mediaId !== 'string' || typeof raw.episodeId !== 'string') {
    throw new Error('插件源影片元数据缺失，请重新添加该影片')
  }
  const params = {
    mediaId: raw.mediaId,
    episodeId: raw.episodeId,
    playlistId: typeof raw.playlistId === 'string' ? raw.playlistId : undefined,
  }
  const resolved = await resolveHghubEpisode(plugin, params)
  const sourceMeta: HghubSourceMeta = { kind: 'hghub', plugin, ...params, originalTitle: title }
  return {
    url: serverProxy ? buildHghubProxyUrl(resolved.url, resolved.headers) : resolved.url,
    title,
    source: 'hghub',
    format: resolved.format,
    serverProxy,
    sourceMeta,
  }
}

function extractTitleFromUrl(url: string) {
  try {
    const pathname = new URL(url).pathname
    const filename = pathname.split('/').pop() || url
    return decodeURIComponent(filename)
  } catch {
    return url
  }
}

function normalizeMountPath(path: string): string {
  if (!path) return path
  return path.trim().replace(/^\/+/, '/')
}

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return ''
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${m}:${String(s).padStart(2, '0')}`
}

interface MoviePushPanelProps {
  isHost: boolean
  open: boolean
  onClose: () => void
}

export function MoviePushPanel({ isHost, open, onClose }: MoviePushPanelProps) {
  const localBilibiliProxy = useEmbeddedProxyStatus()
  const { showFullNames } = useFullMediaNames()
  const { episodeViewMode } = useEpisodeViewMode()
  const userRole = useAuthStore((state) => state.user?.role)
  const { betaFeaturesEnabled, fetchSettings } = useSystemSettingsStore()
  const addMovieStore = useRoomStore((state) => state.addMovie)
  const fetchMovies = useRoomStore((state) => state.fetchMovies)

  const roomId = useRoomStore((state) => state.roomId)
  const [url, setUrl] = useState('')
  /** 正在使用的搜索页、文件页；都没有时是首页的链接输入框 */
  const [search, setSearch] = useState<SearchSource | null>(null)
  const [page, setPage] = useState<FileSource | null>(null)
  const [linkChoice, setLinkChoice] = useState<LinkSource | 'auto'>('auto')
  const detectedLink = detectLinkSource(url, betaFeaturesEnabled)
  const linkSource: LinkSource = linkChoice === 'auto' || (linkChoice === 'twitch' && !betaFeaturesEnabled) ? detectedLink : linkChoice
  const sourceType: SourceType = search ?? page ?? linkSource
  const [loading, setLoading] = useState(false)
  const [qualityLoading, setQualityLoading] = useState(false)
  // 影片级浏览器播放引擎（playsvideo）开关：默认关闭——强制原生直连播放
  // （不兼容编码将无声），需要 MKV/DTS 等非常规格式重封装/转码时手动开启。
  // 与系统级开关两级门控。
  const [serverProxy, setServerProxy] = useState(false)
  const selectedMountRef = useRef<number | null>(null)
  const [playsvideoEnabled, setPlaysvideoEnabled] = useState(false)
  // 包装 store 的 addMovie：为本面板全部添加路径统一注入 playsvideoEnabled，
  // 调用点无需逐个传参。roomId 已在闭包内固定，保持原调用签名不变。
  // B站 源保持启用：开关本就不显示（解析出的 MP4/DASH 必定原生可播），
  // 且保留原生失败时的 playsvideo 管线回退保险；其余源跟随面板开关。
  const addMovie = useCallback(
    (
      _roomId: string,
      payload: Omit<Parameters<typeof addMovieStore>[1], 'playsvideoEnabled'>
    ) =>
      addMovieStore(_roomId, {
        ...payload,
        sourceMountId: ['webdav', 'ftp', 'openlist', 'emby', 'jellyfin'].includes(payload.source ?? '') ? (payload.sourceMountId ?? selectedMountRef.current) : undefined,
        directLink: payload.source === 'mp4' ? true : payload.directLink,
        serverProxy: ['anime', 'kazumi', 'cms', 'hghub'].includes(payload.source || '') ? serverProxy : payload.serverProxy,
        // Twitch 只有 HLS（H.264/AAC），由 hls.js 原生播放，不进浏览器转码管线
        playsvideoEnabled:
          payload.source === 'bilibili' ? true : payload.source === 'twitch' ? false : playsvideoEnabled,
      }),
    [addMovieStore, playsvideoEnabled, serverProxy]
  )
  const [resolvedMovie, setResolvedMovie] = useState<ResolvedSource | null>(
    null
  )
  // 最近一次 B站 解析实际使用的路径（true=CLI 代理，false=服务器端）。
  // 添加影片后据此持久化新影片的解析偏好，对齐预览与正式播放的解析语义，
  // 消除「预览 DASH（videojs10-dash）→ 正式播放 MP4（videojs10）」的引擎翻转。
  const resolvedViaCliRef = useRef(false)
  // B站 解析进度：在推送面板也展示后台解析过程
  const [resolveProgress, setResolveProgress] = useState<string>('')

  // WebDAV / FTP / OpenList 表单状态
  const [webdav, setWebdav] = useState<{
    serverUrl: string
    path: string
  }>({
    serverUrl: '',
    path: '',
  })
  const [webdavDirectLink, setWebdavDirectLink] = useState(false)
  const [openlistDirectLink, setOpenlistDirectLink] = useState(false)
  const [embyDirectLink, setEmbyDirectLink] = useState(false)
  const [jellyfinDirectLink, setJellyfinDirectLink] = useState(false)
  const [ftp, setFtp] = useState<FTPParams>({
    serverUrl: '',
    path: '',
    port: 21,
    username: '',
    password: '',
  })
  const [openlist, setOpenlist] = useState<{
    serverUrl: string
    path: string
  }>({
    serverUrl: '',
    path: '',
  })
  // OpenList 内网地址检测：浏览器无法直连内网 raw_url，必须强制使用服务器转发
  const isOpenlistInternal = isInternalOpenListServer(openlist.serverUrl)
  // WebDAV 内网地址检测：浏览器无法直连内网服务器，必须强制使用服务器转发
  const isWebdavInternal = isInternalOpenListServer(webdav.serverUrl)

  // 已保存挂载
  const [mounts, setMounts] = useState<UnionMount[]>([])
  const [selectedMountId, setSelectedMountId] = useState<string>('')
  selectedMountRef.current = Number(selectedMountId) || null
  const [browsingMount, setBrowsingMount] = useState<UnionMount | null>(null)

  const [bilibiliLoggedIn, setBilibiliLoggedIn] = useState(false)
  const [bilibiliUser, setBilibiliUser] = useState<BilibiliUserInfo | null>(
    null
  )
  const [avatarError, setAvatarError] = useState(false)
  const [serverFilesBrowserOpen, setServerFilesBrowserOpen] = useState(false)
  const [serverFilePath, setServerFilePath] = useState('')
  const [qrModalOpen, setQrModalOpen] = useState(false)
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [qrStatus, setQrStatus] = useState(0)
  const [qrMessage, setQrMessage] = useState('请使用哔哩哔哩 App 扫码登录')
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isPollingRef = useRef(false)
  const qrRetryCountRef = useRef(0)
  // 多 P 视频分集选择弹窗
  const [showPageSelector, setShowPageSelector] = useState(false)
  const [pageSelectLoading, setPageSelectLoading] = useState(false)
  const [managerOpen, setManagerOpen] = useState(false)
  const [mountForm, setMountForm] = useState<MountType | null>(null)
  const lastMountForm = useRef<MountType>('webdav')
  if (mountForm) lastMountForm.current = mountForm

  useEffect(() => {
    if (open) void fetchSettings()
    else {
      // 断线、权限被收回时从外面关闭，上面叠着的各层也要一起关；搜索页自己保留上次的结果
      setPage(null)
      setSearch(null)
      setBrowsingMount(null)
      setServerFilesBrowserOpen(false)
      setShowPageSelector(false)
      setManagerOpen(false)
      setMountForm(null)
    }
  }, [open, fetchSettings])

  useEffect(() => {
    if (
      !betaFeaturesEnabled &&
      (CRAWL_GROUP_SOURCES.has(sourceType) || sourceType === 'twitch')
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 仅在 betaFeaturesEnabled 切换时回退一次，非每次渲染触发
      setSearch(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [betaFeaturesEnabled])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sourceType 变化时重置状态
    setResolvedMovie(null)
    setOpenlist({ serverUrl: '', path: '' })
    setSelectedMountId('')
  }, [sourceType])

  useEffect(() => {
    if (!open) return
    getBilibiliLoginStatus().then((loggedIn) => {
      setBilibiliLoggedIn(loggedIn)
      if (loggedIn) {
        getBilibiliUserInfo().then((info) => {
          if (info) setBilibiliUser(info)
        })
      } else {
        setBilibiliUser(null)
      }
    })
  }, [open])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 头像变化时重置错误状态
    setAvatarError(false)
  }, [bilibiliUser?.avatar])

  const stopQrPolling = useCallback(() => {
    isPollingRef.current = false
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const startQrPolling = useCallback(
    (key: string) => {
      if (isPollingRef.current) return
      isPollingRef.current = true
      qrRetryCountRef.current = 0

      const poll = async () => {
        if (!isPollingRef.current) return
        try {
          const result = await pollBilibiliQrCode(key)
          qrRetryCountRef.current = 0
          setQrStatus(result.status)
          if (result.status === 0) {
            setQrMessage('请使用哔哩哔哩 App 扫码登录')
          } else if (result.status === 1) {
            setQrMessage('已扫码，请在 App 中确认登录')
          } else if (result.status === 2) {
            setQrMessage('登录成功')
            setBilibiliLoggedIn(true)
            const info = await getBilibiliUserInfo()
            if (info) setBilibiliUser(info)
            setQrModalOpen(false)
            message.success('B站 登录成功')
            stopQrPolling()
            return
          } else if (result.status === 3) {
            setQrMessage('二维码已过期，请重新获取')
            stopQrPolling()
            return
          }
          pollTimerRef.current = setTimeout(poll, 2000)
        } catch (err) {
          console.error('[MoviePushPanel] QR poll error:', err)
          qrRetryCountRef.current += 1
          if (qrRetryCountRef.current <= 2) {
            setQrMessage('轮询状态失败，正在重试…')
            pollTimerRef.current = setTimeout(poll, 2000)
          } else {
            setQrMessage('轮询状态失败，请重新获取')
            stopQrPolling()
          }
        }
      }

      void poll()
    },
    [stopQrPolling]
  )

  const handleOpenQrModal = useCallback(async () => {
    stopQrPolling()
    setQrStatus(0)
    setQrMessage('请使用哔哩哔哩 App 扫码登录')
    setQrModalOpen(true)
    try {
      const data = await getBilibiliQrCode()
      setQrDataUrl(data.qrDataUrl)
      startQrPolling(data.qrcodeKey)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '获取二维码失败')
      setQrModalOpen(false)
    }
  }, [stopQrPolling, startQrPolling])

  const handleCloseQrModal = useCallback(() => {
    stopQrPolling()
    setQrModalOpen(false)
  }, [stopQrPolling])

  const handleLogoutBilibili = useCallback(async () => {
    try {
      await logoutBilibili()
      setBilibiliLoggedIn(false)
      setBilibiliUser(null)
      message.success('已退出 B站 登录')
    } catch {
      message.error('退出登录失败')
    }
  }, [])

  const handleSelectHghubEpisode = useCallback(
    async (plugin: string, episode: AniSubsEpisode, title: string): Promise<string[]> => {
      if (!isHost || !roomId) {
        if (!isHost) message.info('只有房主可以播放影片')
        else message.error('未连接房间')
        return []
      }
      const revision = useRoomStore.getState().roomSessionRevision
      setLoading(true)
      try {
        const payload = await resolveHghubSelection(plugin, episode, title, serverProxy)
        if (useRoomStore.getState().roomSessionRevision !== revision) return []
        useRoomStore.getState().setPendingPreviewPlay({
          url: payload.url,
          title,
          sourceType: 'hghub',
          format: payload.format,
          playsvideoEnabled,
          noProxyFallback: !serverProxy,
        })
        await addMovie(roomId, payload)
        if (useRoomStore.getState().roomSessionRevision !== revision) return []
        message.success('已开始播放并加入列表')
        void fetchMovies(roomId).catch((err) => {
          console.error('[MoviePushPanel] fetchMovies after hghub preview failed:', err)
        })
        return [episode.id]
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载番剧集数失败')
        return []
      } finally {
        setLoading(false)
      }
    },
    [addMovie, fetchMovies, isHost, playsvideoEnabled, roomId, serverProxy]
  )

  const handleSelectAnimeEpisodes = useCallback(
    async (
      kind: 'anime' | 'kazumi' | 'cms' | 'hghub',
      items: { sourceId: string; episode: AniSubsEpisode; title: string }[]
    ): Promise<string[]> => {
      if (!isHost || !roomId) {
        message.error(!isHost ? '没有添加影片权限' : '未连接房间')
        return []
      }
      const revision = useRoomStore.getState().roomSessionRevision
      const current = () => useRoomStore.getState().roomSessionRevision === revision && useRoomStore.getState().roomId === roomId
      const added: string[] = []
      setLoading(true)
      try {
        for (const [index, item] of items.entries()) {
          if (!current()) break
          setResolveProgress(`正在添加 ${index + 1}/${items.length} 集...`)
          try {
            if (kind === 'anime') {
              await addMovie(roomId, {
                url: `anisubs://${item.sourceId}/${item.episode.id}`,
                title: item.title,
                source: 'anime',
                sourceMeta: {
                  sourceId: item.sourceId,
                  episode: item.episode,
                  originalTitle: item.title,
                },
              })
            } else if (kind === 'hghub') {
              const payload = await resolveHghubSelection(item.sourceId, item.episode, item.title, serverProxy)
              if (!current()) break
              await addMovie(roomId, payload)
            } else if (kind === 'cms') {
              const params = item.episode.playbackParams
              await addMovie(roomId, {
                url: 'cms://' + item.sourceId + '/' + params.vodId,
                title: item.title, source: 'cms',
                sourceMeta: { sourceId: item.sourceId, vodId: String(params.vodId), vodTitle: item.title,
                  playFromIndex: Number(params.playFromIndex), episodeIndex: Number(params.episodeIndex), episodeTitle: item.episode.title },
              })
            } else {
              await addMovie(roomId, { url: 'kazumi://' + item.sourceId + '/' + item.episode.id,
                title: item.title, source: 'kazumi',
                sourceMeta: { sourceId: item.sourceId, episode: item.episode, originalTitle: item.title } })
            }
            added.push(item.episode.id)
          } catch (err) {
            console.error(
              '[MoviePushPanel] batch add anime episode failed:',
              item.title,
              err
            )
          }
        }
        if (!current()) return added
        if (added.length === items.length) {
          message.success(`已添加 ${added.length} 集`)
        } else {
          message.warning(
            `已添加 ${added.length} 集，${items.length - added.length} 集失败，可重试`
          )
        }
        await fetchMovies(roomId)
      } catch (err) {
        message.error(err instanceof Error ? err.message : '刷新影片列表失败')
      } finally {
        setLoading(false)
        setResolveProgress('')
      }
      return added
    },
    [isHost, roomId, addMovie, fetchMovies, serverProxy]
  )

  const [mountsState, setMountsState] = useState<'loading' | 'ready' | 'error'>('loading')
  const loadMounts = useCallback(
    () =>
      fetchAllMounts()
        .then((data) => {
          setMounts(data)
          setMountsState('ready')
        })
        .catch((err) => {
          console.error('[MoviePushPanel] fetch mounts error:', err)
          setMountsState('error')
        }),
    []
  )
  useEffect(() => {
    if (open) void loadMounts()
  }, [open, loadMounts])

  useEffect(() => {
    return () => {
      stopQrPolling()
    }
  }, [stopQrPolling])

  const handleMountSelect = (value: string) => {
    setSelectedMountId(value)
    const id = Number(value)
    if (!id) return
    const mount = mounts.find((m) => m.type === sourceType && m.id === id)
    if (!mount) return
    if (sourceType === 'webdav') {
      setWebdav({
        serverUrl: mount.serverUrl || '',
        path: normalizeMountPath('path' in mount ? mount.path || '' : ''),
      })
      // 内网挂载强制使用服务器转发（后端已保证 directLink=false，前端双重保险）
      const rawDirectLink = 'directLink' in mount ? mount.directLink : false
      setWebdavDirectLink(
        rawDirectLink && !isInternalOpenListServer(mount.serverUrl || '')
          ? true
          : false
      )
    } else if (sourceType === 'ftp') {
      setFtp((prev) => ({
        ...prev,
        serverUrl: mount.serverUrl || '',
        port: 'port' in mount && mount.port ? mount.port : 21,
        path: normalizeMountPath('path' in mount ? mount.path || '' : ''),
        username: mount.username || '',
        // 密码由后端挂载配置内部管理，列表接口不返回密码
        password: '',
      }))
    } else if (sourceType === 'openlist') {
      setOpenlist({
        serverUrl: mount.serverUrl || '',
        path: normalizeMountPath('path' in mount ? mount.path || '' : ''),
      })
      // 内网挂载强制使用服务器转发（后端已保证 directLink=false，前端双重保险）
      const rawDirectLink = 'directLink' in mount ? mount.directLink : false
      setOpenlistDirectLink(
        rawDirectLink && !isInternalOpenListServer(mount.serverUrl || '')
          ? true
          : false
      )
    } else if (sourceType === 'emby') {
      // emby 使用挂载自带的 API Key / 账号配置，无需回填表单字段
      setEmbyDirectLink('directLink' in mount ? mount.directLink : false)
    } else if (sourceType === 'jellyfin') {
      setJellyfinDirectLink('directLink' in mount ? mount.directLink : false)
    }
  }

  // 切换到挂载型来源（或挂载列表加载完成）时，自动预选该类型的第一个挂载；
  // 当前选中项不属于该类型时同样重选，避免下拉框显示空值。
  // 选「手动填写」后不强制回弹（selectedMountId 不在依赖里，仅随类型/列表变化触发）
  useEffect(() => {
    const mountTypes: SourceType[] = [
      'webdav',
      'ftp',
      'openlist',
      'emby',
      'jellyfin',
    ]
    if (!mountTypes.includes(sourceType)) return
    const current = mounts.find((m) => String(m.id) === selectedMountId)
    if (current && current.type === sourceType) return
    const first = mounts.find((m) => m.type === (sourceType as MountType))
    if (first) {
      // React Compiler 严格规则误报：预选挂载需同步多个关联 state（表单回填）
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 类型切换时的挂载预选
      handleMountSelect(String(first.id))
    } else if (selectedMountId) {
      setSelectedMountId('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceType, mounts])

  /**
   * 剧集整卡添加：枚举剧集全部分集（逐季 browse），解析第一集作为初始播放源，
   * 生成单张剧集卡——pages 存分集列表（{page, part, path, mountId, duration}），
   * 播放列表卡片内切换分集时按 path 重新解析并更新 movie.path。
   * 传入 Season 条目时等价于「添加整季」（该目录下枚举到的 Episode 全部入列）。
   */
  const mediaAddBusy = useRef(false)
  const addEmbySeriesCard = useCallback(
    async (
      api: 'emby' | 'jellyfin',
      seriesMountId: number,
      series: EmbyDirectoryEntry
    ) => {
      const revision = useRoomStore.getState().roomSessionRevision
      const current = () => useRoomStore.getState().roomId === roomId && useRoomStore.getState().roomSessionRevision === revision
      const browse = api === 'emby' ? browseEmbyMount : browseJellyfinMount
      const resolveFn = api === 'emby' ? resolveEmby : resolveJellyfin
      const directLink = api === 'emby' ? embyDirectLink : jellyfinDirectLink

      setResolveProgress(`正在枚举《${series.name}》的分集...`)
      // 逐季枚举分集：Series 下为 Season（目录），Season 下为 Episode（file）
      const episodes = await enumerateSeriesPages(seriesMountId, series, browse, current)
      if (!current()) return
      if (episodes.length === 0) {
        throw new Error(`《${series.name}》下没有可播放的分集`)
      }

      // 解析第一集作为初始播放源（代理模式 url 会被后端重写为 stream URL）
      setResolveProgress(
        `正在解析《${series.name}》第 1 集（共 ${episodes.length} 集）...`
      )
      const firstPath = episodes[0].path
      if (!firstPath) throw new Error('分集缺少条目 ID')
      const first = await resolveFn(seriesMountId, firstPath)
      if (!current()) return
      const mount = mounts.find((m) => m.type === api && m.id === seriesMountId)
      await addMovie(roomId!, {
        url: directLink && first.directUrl ? first.directUrl : first.videoUrl,
        title: series.name,
        cover: logicalConnectionUrl(buildEmbyImageUrl(
          seriesMountId,
          series.path,
          series.imageTag,
          api,
          300
        ) || ""),
        source: api,
        format: first.format,
        duration: first.duration,
        serverUrl: mount?.serverUrl ?? undefined,
        path: episodes[0].path,
        sourceMountId: seriesMountId,
        directLink,
        multiVersion: first.multiVersion,
        pages: episodes,
        currentPage: 1,
      })
    },
    [embyDirectLink, jellyfinDirectLink, mounts, roomId, addMovie]
  )

  /** 一键添加整部影片（海报墙/列表条目快捷按钮）：Series=整部剧，Season=整季 */
  const handleQuickAddSeries = useCallback(
    async (entry: EmbyDirectoryEntry) => {
      if (!isHost) {
        message.info('没有添加影片权限')
        return
      }
      if (!roomId) {
        message.error('未连接房间')
        return
      }
      const mountId = Number(selectedMountId)
      if (!mountId) {
        message.warning('请选择已保存的挂载')
        return
      }
      if (sourceType !== 'emby' && sourceType !== 'jellyfin') return
      if (mediaAddBusy.current) return
      mediaAddBusy.current = true
      const revision = useRoomStore.getState().roomSessionRevision
      setLoading(true)
      try {
        await addEmbySeriesCard(sourceType, mountId, entry)
        if (revision === useRoomStore.getState().roomSessionRevision) message.success(`已添加《${entry.name}》`)
      } catch (err) {
        console.error('[MoviePushPanel] quick add series error:', err)
        message.error(err instanceof Error ? err.message : '添加整部影片失败')
      } finally {
        mediaAddBusy.current = false
        setLoading(false)
        setResolveProgress('')
      }
    },
    [isHost, roomId, selectedMountId, sourceType, addEmbySeriesCard]
  )

  const handleSelectFilesFromMount = useCallback(
    async (paths: string[], entries?: EmbyDirectoryEntry[]) => {
      if (!isHost) {
        message.info('没有添加影片权限')
        return
      }
      if (!roomId) {
        message.error('未连接房间')
        return
      }

      const mountId = Number(selectedMountId)
      if (!mountId) {
        message.warning('请选择已保存的挂载')
        return
      }

      if (mediaAddBusy.current) return []
      mediaAddBusy.current = true
      const revision = useRoomStore.getState().roomSessionRevision
      const current = () => useRoomStore.getState().roomSessionRevision === revision && useRoomStore.getState().roomId === roomId
      const addedPaths: string[] = []
      setLoading(true)
      setResolveProgress(`正在批量解析 ${paths.length} 个文件...`)
      try {
        let added = 0
        for (const path of paths) {
          if (!current()) break
          try {
          const normalizedPath = normalizeMountPath(path)
          if (sourceType === 'webdav' || sourceType === 'openlist') {
            // WebDAV 与 OpenList 共用同一套协议逻辑，仅 API 前缀与直链获取不同
            // 内网地址强制使用服务器转发（浏览器无法直连内网服务器）
            const isDirect =
              sourceType === 'webdav'
                ? isWebdavInternal
                  ? false
                  : webdavDirectLink
                : isOpenlistInternal
                  ? false
                  : openlistDirectLink
            const serverUrl =
              (sourceType === 'webdav'
                ? webdav.serverUrl
                : openlist.serverUrl
              ).trim() || undefined
            const resolveMount =
              sourceType === 'webdav' ? resolveWebDAV : resolveOpenList
            const fetchDirect =
              sourceType === 'webdav'
                ? fetchWebDAVDirectUrl
                : fetchOpenListDirectUrl

            if (isDirect) {
              // 直链模式：后端通过挂载凭证获取直链 URL（OpenList 为 AList 签名直链，WebDAV 为拼接）
              const movieUrl = await fetchDirect(mountId, normalizedPath)
              const title = extractTitleFromUrl(normalizedPath)
              if (!current()) break
            await addMovie(roomId, {
                url: movieUrl,
                title,
                source: sourceType,
                sourceMountId: mountId,
                serverUrl,
                path: normalizedPath,
                directLink: true,
              })
            } else {
              // 代理模式：resolve 返回相对 proxy URL，后端随后用 movieId 重写为 stream URL
              const resolved = await resolveMount(mountId, normalizedPath)
              const title =
                resolved.title || extractTitleFromUrl(normalizedPath)
              if (!current()) break
            await addMovie(roomId, {
                url: resolved.videoUrl,
                title,
                source: sourceType,
                format: resolved.format,
                duration: resolved.duration,
                serverUrl,
                path: normalizedPath,
                directLink: false,
              })
            }
            added++
          } else if (sourceType === 'ftp') {
            const resolved = await resolveFTPNew(mountId, normalizedPath)
            const title = resolved.title || extractTitleFromUrl(normalizedPath)
            if (!current()) break
            await addMovie(roomId, {
              url: resolved.videoUrl,
              title,
              source: 'ftp',
              format: resolved.format,
              sourceMountId: mountId,
          serverUrl: ftp.serverUrl.trim(),
              path: normalizedPath,
              username: ftp.username || undefined,
              password: ftp.password || undefined,
            })
            added++
          } else if (sourceType === 'emby') {
            // Emby：解析播放信息，支持服务器转发（默认）或直链直连
            const resolved = await resolveEmby(mountId, normalizedPath)
            const title = resolved.title || extractTitleFromUrl(normalizedPath)
            const mount = mounts.find((m) => m.type === 'emby' && m.id === mountId)
            if (!current()) break
            await addMovie(roomId, {
              url:
                embyDirectLink && resolved.directUrl
                  ? resolved.directUrl
                  : resolved.videoUrl,
              title,
              cover: (() => { const entry = entries?.find(item => item.path === normalizedPath); return logicalConnectionUrl(buildEmbyImageUrl(mountId, normalizedPath, entry?.imageTag, 'emby') || '') })(),
              source: 'emby',
              format: resolved.format,
              duration: resolved.duration,
              sourceMountId: mountId,
              serverUrl: mount?.serverUrl ?? undefined,
              path: normalizedPath,
              directLink: embyDirectLink,
              multiVersion: resolved.multiVersion,
            })
            added++
          } else if (sourceType === 'jellyfin') {
            const resolved = await resolveJellyfin(mountId, normalizedPath)
            const title = resolved.title || extractTitleFromUrl(normalizedPath)
            const mount = mounts.find((m) => m.type === 'jellyfin' && m.id === mountId)
            if (!current()) break
            await addMovie(roomId, {
              url:
                jellyfinDirectLink && resolved.directUrl
                  ? resolved.directUrl
                  : resolved.videoUrl,
              title,
              cover: (() => { const entry = entries?.find(item => item.path === normalizedPath); return logicalConnectionUrl(buildEmbyImageUrl(mountId, normalizedPath, entry?.imageTag, 'jellyfin') || '') })(),
              source: 'jellyfin',
              format: resolved.format,
              duration: resolved.duration,
              serverUrl: mount?.serverUrl ?? undefined,
              path: normalizedPath,
              directLink: jellyfinDirectLink,
              multiVersion: resolved.multiVersion,
            })
            added++
          }
          addedPaths.push(path)
          } catch (error) { console.error("[MoviePushPanel] item add failed:", error) }
        }
        if (!current()) return addedPaths
        if (addedPaths.length !== paths.length) message.warning(`已添加 ${addedPaths.length} 部，${paths.length - addedPaths.length} 部失败，可重试`)
        else message.success(`已添加 ${added} 部影片`)
      } catch (err) {
        console.error('[MoviePushPanel] batch add error:', err)
        message.error(err instanceof Error ? err.message : '批量添加失败')
      } finally {
        mediaAddBusy.current = false
        setLoading(false)
        setResolveProgress('')
      }
      return addedPaths
    },
    [
      isHost,
      roomId,
      selectedMountId,
      sourceType,
      addEmbySeriesCard,
      webdav.serverUrl,
      webdavDirectLink,
      isWebdavInternal,
      ftp.serverUrl,
      ftp.username,
      ftp.password,
      openlist.serverUrl,
      openlistDirectLink,
      isOpenlistInternal,
      embyDirectLink,
      jellyfinDirectLink,
      mounts,
      addMovie,
    ]
  )

  // 本地服务器文件批量添加：与挂载浏览（handleSelectFilesFromMount）行为对齐，
  // 浏览选中后直接逐个 resolve + addMovie，不再回填路径输入框
  const handleSelectFilesFromServer = useCallback(
    async (paths: string[]) => {
      if (!isHost) {
        message.info('没有添加影片权限')
        return
      }
      if (!roomId) {
        message.error('未连接房间')
        return
      }

      setLoading(true)
      setResolveProgress(`正在批量解析 ${paths.length} 个文件...`)
      try {
        let added = 0
        for (const path of paths) {
          const normalizedPath = path.trim()
          const resolved = await resolveServerFile(normalizedPath)
          const movieUrl = buildServerFileProxyUrl(normalizedPath)
          await addMovie(roomId, {
            url: movieUrl,
            title: resolved.title,
            source: 'server-files',
            format: resolved.format as MediaFormat,
            path: normalizedPath,
            duration: resolved.duration ?? undefined,
            audioCodec: resolved.audioCodec ?? undefined,
          })
          added++
        }
        message.success(`已添加 ${added} 部影片`)
      } catch (err) {
        console.error('[MoviePushPanel] batch add server files error:', err)
        message.error(err instanceof Error ? err.message : '批量添加失败')
      } finally {
        setLoading(false)
        setResolveProgress('')
      }
    },
    [isHost, roomId, addMovie]
  )

  const resetForm = () => {
    setUrl('')
    setResolvedMovie(null)
    setSelectedMountId('')
    setWebdav({ serverUrl: '', path: '' })
    setWebdavDirectLink(false)
    setOpenlistDirectLink(false)
    setEmbyDirectLink(false)
    setJellyfinDirectLink(false)
    setFtp({ serverUrl: '', path: '', port: 21, username: '', password: '' })
    setOpenlist({ serverUrl: '', path: '' })
    setServerFilePath('')
    setLinkChoice('auto')
    // 还在挂载页时保持当前挂载，可以接着添加下一部
    if (page && selectedMountId) handleMountSelect(selectedMountId)
  }

  // 仅 bilibili 需要 handleResolve：解析后显示清晰度选择器，再点"添加"
  // webdav/ftp/openlist/mp4 的 resolve+add 已合并到 handleAddMovie
  const handleResolve = async (selectedUrl?: string) => {
    if (!isHost) {
      message.info('没有添加影片权限')
      return
    }
    if (!roomId) {
      message.error('未连接房间')
      return
    }
    if (sourceType !== 'bilibili') return
    const inputUrl = normalizeBilibiliInput(selectedUrl ?? url)
    if (!inputUrl) {
      message.warning('请输入视频地址')
      return
    }

    setLoading(true)
    setResolveProgress('正在初始化解析...')
    try {
      if (extractLiveRoomId(inputUrl) > 0) {
        setResolveProgress('正在解析直播间...')
        const live = await resolveBilibiliLive(inputUrl)
        resolvedViaCliRef.current = false
        setResolvedMovie(mapBilibiliLiveSource(live))
        if (live.liveStatus !== 1) message.warning('主播当前未开播，仍可添加到影片列表')
        return
      }
      const bvid = extractBvid(inputUrl)
      const shortLink = isBilibiliShortLink(inputUrl)
      // PGC（番剧 ep/ss 链接）：CLI 分支按 epId 走番剧解析
      const bangumiId = extractBangumiId(inputUrl)
      const pinnedPage = bangumiId ? undefined : extractBilibiliPage(inputUrl)

      let resolved: ResolvedSource | undefined
      // CLI 已连接时优先使用本地 CLI 代理解析（使用用户自己的 B站 Cookie，可获取高画质）
      const { proxyUrl: cliProxyUrl, cliOnly } = getBilibiliInputResolvePolicy(inputUrl)
      if (cliProxyUrl && bangumiId) {
        try {
          setResolveProgress('正在通过 CLI 代理解析番剧...')
          resolved = await resolveBangumiViaCli(
            cliProxyUrl,
            bangumiId.epId ?? 0,
            undefined,
            undefined,
            false,
            true,
            { seasonId: bangumiId?.seasonId }
          )
          resolvedViaCliRef.current = true
        } catch (cliErr) {
          if (isEmbeddedBilibiliHost() || cliOnly) throw cliErr
          resolvedViaCliRef.current = false
          if (cliErr instanceof CliConnectionError) {
            console.warn(
              '[MoviePushPanel] CLI 代理连接失败，回退到服务器端解析'
            )
          } else if (cliErr instanceof CliResolveError) {
            message.warning(`${cliErr.message}，已回退到服务器端解析`)
          }
        }
      } else if (cliProxyUrl && (bvid || shortLink)) {
        try {
          setResolveProgress('正在通过 CLI 代理解析...')
          resolved = await resolveBilibiliViaCli(
            cliProxyUrl,
            isEmbeddedBilibiliHost() ? inputUrl : bvid || inputUrl,
            undefined,
            undefined,
            false,
            true,
            { page: pinnedPage }
          )
          resolvedViaCliRef.current = true
        } catch (cliErr) {
          if (isEmbeddedBilibiliHost() || cliOnly) throw cliErr
          // CLI 代理解析失败：连接失败或后端返回错误，自动回退到服务器端解析
          resolvedViaCliRef.current = false
          if (cliErr instanceof CliConnectionError) {
            console.warn(
              '[MoviePushPanel] CLI 代理连接失败，回退到服务器端解析'
            )
          } else if (cliErr instanceof CliResolveError) {
            message.warning(`${cliErr.message}，已回退到服务器端解析`)
          }
          // resolved 保持 undefined，下方走服务器端解析
        }
      }

      if (!resolved) {
        setResolveProgress('正在通过服务器解析...')
        resolvedViaCliRef.current = false
        resolved = await resolveBilibili(
          inputUrl,
          undefined,
          (_step, msg) => setResolveProgress(msg),
          pinnedPage != null ? { page: pinnedPage } : undefined
        )
      }

      const pinnedPart = pinnedPage != null ? resolved.pages?.find(part => part.page === pinnedPage) : undefined
      if (pinnedPage != null && resolved.pages?.length && (!pinnedPart || resolved.cid && pinnedPart.cid !== resolved.cid)) {
        throw new Error(`未能解析指定的 P${pinnedPage}，请重新选择分P`)
      }
      const resolvedPinned = pinnedPage != null && resolved.currentPage !== pinnedPage
        ? { ...resolved, currentPage: pinnedPage }
        : resolved
      setResolvedMovie(resolvedPinned)
      // PGC 试看提示：会员专享集 + 非大会员账号时后端只返回试看片段
      if (resolved.preview) {
        message.info(
          `当前返回试看片段（约 ${Math.round((resolved.duration || 0) / 60)} 分钟）；完整播放取决于当前解析账号的内容授权`
        )
      }
      // 自动检测多 P 视频：若有多 P，弹出分集选择界面
      setShowPageSelector(pinnedPage == null && Boolean(resolved.pages && resolved.pages.length > 1))
    } catch (err) {
      console.error('[MoviePushPanel] resolve error:', err)
      message.error(err instanceof Error ? err.message : '解析失败')
    } finally {
      setLoading(false)
      setResolveProgress('')
    }
  }

  const handleQualityChange = async (selectedQn: string) => {
    if (!resolvedMovie || !url.trim()) return
    const qn = Number(selectedQn)
    if (!Number.isFinite(qn)) return

    setQualityLoading(true)
    setResolveProgress('正在切换清晰度...')
    try {
      const inputUrl = normalizeBilibiliInput(resolvedMovie.resolvedUrl || url)
      if (resolvedMovie.isLive === true) {
        const live = await resolveBilibiliLive(inputUrl, { qn })
        setResolvedMovie(mapBilibiliLiveSource(live))
        return
      }
      const bvid = extractBvid(inputUrl)
      const bangumiId = extractBangumiId(inputUrl)
      const page = bangumiId ? undefined : resolvedMovie.currentPage ?? extractBilibiliPage(inputUrl)

      let resolved: ResolvedSource | undefined
      // CLI 已连接时通过本地 CLI 代理切换清晰度（使用用户自己的 B站 Cookie）
      const { proxyUrl: cliProxyUrl, cliOnly } = getBilibiliInputResolvePolicy(inputUrl)
      if (cliProxyUrl && bangumiId) {
        try {
          setResolveProgress('正在通过 CLI 代理切换清晰度...')
          resolved = await resolveBangumiViaCli(
            cliProxyUrl,
            bangumiId.epId ?? 0,
            resolvedMovie.cid,
            qn,
            false,
            true,
            { seasonId: bangumiId?.seasonId }
          )
          resolvedViaCliRef.current = true
        } catch (cliErr) {
          if (isEmbeddedBilibiliHost() || cliOnly) throw cliErr
          resolvedViaCliRef.current = false
          if (cliErr instanceof CliConnectionError) {
            console.warn(
              '[MoviePushPanel] CLI 代理连接失败，回退到服务器端解析'
            )
          } else if (cliErr instanceof CliResolveError) {
            message.warning(`${cliErr.message}，已回退到服务器端解析`)
          }
        }
      } else if (cliProxyUrl && (bvid || isBilibiliShortLink(inputUrl))) {
        try {
          setResolveProgress('正在通过 CLI 代理切换清晰度...')
          resolved = await resolveBilibiliViaCli(
            cliProxyUrl,
            bvid || inputUrl,
            resolvedMovie.cid,
            qn,
            false,
            true,
            { page }
          )
          resolvedViaCliRef.current = true
        } catch (cliErr) {
          if (isEmbeddedBilibiliHost() || cliOnly) throw cliErr
          resolvedViaCliRef.current = false
          if (cliErr instanceof CliConnectionError) {
            console.warn(
              '[MoviePushPanel] CLI 代理连接失败，回退到服务器端解析'
            )
          } else if (cliErr instanceof CliResolveError) {
            message.warning(`${cliErr.message}，已回退到服务器端解析`)
          }
        }
      }

      if (!resolved) {
        setResolveProgress('正在通过服务器切换清晰度...')
        resolvedViaCliRef.current = false
        resolved = await resolveBilibiliWithOptions(
          inputUrl,
          qn,
          (_step, msg) => setResolveProgress(msg),
          bangumiId ? undefined : { page, cid: resolvedMovie.cid }
        )
      }
      setResolvedMovie(resolved)
    } catch (err) {
      console.error('[MoviePushPanel] switch quality error:', err)
      message.error(err instanceof Error ? err.message : '切换清晰度失败')
    } finally {
      setQualityLoading(false)
      setResolveProgress('')
    }
  }

  // 选择分 P：用目标 page 的 cid 重新解析视频流
  const handlePageSelect = async (page: number) => {
    if (!url.trim() || !resolvedMovie) return
    const targetPage = resolvedMovie.pages?.find((p) => p.page === page)
    if (!targetPage) return

    setShowPageSelector(false)
    setPageSelectLoading(true)

    // PGC（番剧分集，page 带 epId）：按目标集 ep 链接/epId 重解析
    if (targetPage.epId) {
      const epUrl = `https://www.bilibili.com/bangumi/play/ep${targetPage.epId}`
      setResolveProgress(`正在解析第 ${page} 集 ${targetPage.part}...`)
      try {
        let resolved: ResolvedSource | undefined
        const { proxyUrl: cliProxyUrl, cliOnly } = getBilibiliInputResolvePolicy(epUrl)
        if (cliProxyUrl) {
          try {
            setResolveProgress(`正在通过 CLI 代理解析第 ${page} 集...`)
            resolved = await resolveBangumiViaCli(
              cliProxyUrl,
              targetPage.epId,
              targetPage.cid,
              resolvedMovie.currentQn,
              false,
              true
            )
            resolvedViaCliRef.current = true
          } catch (cliErr) {
            if (isEmbeddedBilibiliHost() || cliOnly) throw cliErr
            resolvedViaCliRef.current = false
            if (cliErr instanceof CliConnectionError) {
              console.warn(
                '[MoviePushPanel] CLI 代理连接失败，回退到服务器端解析'
              )
            } else if (cliErr instanceof CliResolveError) {
              message.warning(`${cliErr.message}，已回退到服务器端解析`)
            }
          }
        }
        if (!resolved) {
          setResolveProgress(`正在通过服务器解析第 ${page} 集...`)
          resolvedViaCliRef.current = false
          resolved = await resolveBilibiliWithOptions(
            epUrl,
            resolvedMovie.currentQn,
            (_step, msg) => setResolveProgress(msg)
          )
        }
        setResolvedMovie(resolved)
        if (resolved.preview) {
          message.info(
            `当前返回试看片段（约 ${Math.round((resolved.duration || 0) / 60)} 分钟）；完整播放取决于当前解析账号的内容授权`
          )
        }
      } catch (err) {
        console.error('[MoviePushPanel] page select error:', err)
        message.error(err instanceof Error ? err.message : '切换分集失败')
      } finally {
        setPageSelectLoading(false)
        setResolveProgress('')
      }
      return
    }

    setResolveProgress(`正在解析 P${page} ${targetPage.part}...`)
    try {
      const inputUrl = normalizeBilibiliInput(resolvedMovie.resolvedUrl || url)
      const bvid = extractBvid(inputUrl)

      let resolved: ResolvedSource | undefined
      // CLI 已连接时通过本地 CLI 代理切换分P（使用用户自己的 B站 Cookie）
      const { proxyUrl: cliProxyUrl, cliOnly } = getBilibiliInputResolvePolicy(inputUrl)
      if (cliProxyUrl && (bvid || isBilibiliShortLink(inputUrl))) {
        try {
          setResolveProgress(`正在通过 CLI 代理解析 P${page}...`)
          resolved = await resolveBilibiliViaCli(
            cliProxyUrl,
            bvid || inputUrl,
            targetPage.cid,
            resolvedMovie.currentQn,
            false,
            true
          )
          resolvedViaCliRef.current = true
        } catch (cliErr) {
          if (isEmbeddedBilibiliHost() || cliOnly) throw cliErr
          resolvedViaCliRef.current = false
          if (cliErr instanceof CliConnectionError) {
            console.warn(
              '[MoviePushPanel] CLI 代理连接失败，回退到服务器端解析'
            )
          } else if (cliErr instanceof CliResolveError) {
            message.warning(`${cliErr.message}，已回退到服务器端解析`)
          }
        }
      }

      if (!resolved) {
        setResolveProgress(`正在通过服务器解析 P${page}...`)
        resolvedViaCliRef.current = false
        resolved = await resolveBilibiliWithOptions(
          inputUrl,
          resolvedMovie.currentQn,
          (_step, msg) => setResolveProgress(msg),
          { page, cid: targetPage.cid }
        )
      }
      setResolvedMovie(resolved)
    } catch (err) {
      console.error('[MoviePushPanel] page select error:', err)
      message.error(err instanceof Error ? err.message : '切换分P失败')
    } finally {
      setPageSelectLoading(false)
      setResolveProgress('')
    }
  }

  // 统一添加影片：对 webdav/ftp/openlist/mp4 合并 resolve+add 为单步操作
  // bilibili 仍走两步：先 handleResolve 解析 → 选清晰度 → handleAddMovie 添加
  const handleAddMovie = async (overrideUrl?: string) => {
    if (!isHost) {
      message.info('没有添加影片权限')
      return
    }
    if (!roomId) {
      message.error('未连接房间')
      return
    }

    setLoading(true)
    setResolveProgress('正在添加影片...')
    try {
      if (sourceType === 'twitch') {
        // 搜索弹窗选中后直接添加：此时 url 状态尚未提交，用回传的链接
        const added = await addTwitchMovie({
          roomId,
          input: overrideUrl ?? url,
          addMovie,
          setResolveProgress,
        })
        if (added) {
          resetForm()
          message.success('影片已添加')
        }
      } else if (sourceType === 'bilibili' && resolvedMovie) {
        const title = resolvedMovie.title || url.trim()
        // 存展开后的完整地址：短链（b23.tv 等）由后端解析时 302 展开，
        // 下游 BV 号提取 / 分 P 解析 / 弹幕匹配不再依赖短链可达性
        const movieUrl = resolvedMovie.resolvedUrl || url.trim()
        const added = await addMovie(roomId, {
          url: movieUrl,
          title,
          source: 'bilibili',
          ...(resolvedMovie.isLive ? { cover: resolvedMovie.cover, serverProxy: true } : {}),
          cliOnly: !!extractBangumiId(movieUrl) && useSystemSettingsStore.getState().bilibiliPgcDefaultMode === 'cliOnly',
          audioUrl: resolvedMovie.audioUrl,
          format: resolvedMovie.format,
          videoCodec: resolvedMovie.videoCodec,
          audioCodec: resolvedMovie.audioCodec,
          duration: resolvedMovie.duration,
          cid: resolvedMovie.cid,
          currentQn: resolvedMovie.currentQn,
          acceptQuality: resolvedMovie.acceptQuality,
          pages: resolvedMovie.pages,
          currentPage: resolvedMovie.currentPage ?? 1,
        })
        // 对齐预览与正式播放的解析语义，消除引擎翻转：
        // 添加时的解析（CLI 连接=CLI DASH，未连接=服务器默认 DASH）
        // 与播放时的重新解析若偏好不一致，引擎会在 videojs10-dash 与
        // videojs10 间翻转。此处按实际解析路径持久化偏好：
        // - CLI 路径：启用 CLI 锁定 DASH（与一起看 cliPrevPreferMp4 同语义）
        // - 服务器路径：按管理员基础设置的默认解析参数物化
        //   （普通视频走「默认解析模式」，番剧/影视走「番剧/影视默认模式」）
        // 均可在影片的解析设置中手动更改。
        if (added && !resolvedMovie.isLive) {
          const sysSettings = useSystemSettingsStore.getState()
          const pgc = isBilibiliPgcMovie(added)
          // 番剧/影视默认模式为「仅 CLI」时物化 Movie.cliOnly：
          // 全体成员必须连接本机 ZViewer CLI 观看，服务器仅做同步信令
          const pgcCliOnly =
            pgc && sysSettings.bilibiliPgcDefaultMode === 'cliOnly'

          if (pgcCliOnly || resolvedViaCliRef.current) {
            setBilibiliParseOptions(added.id, {
              cliEnabled: true,
              preferMp4: false,
            })
          } else {
            const defaultMode = pgc
              ? sysSettings.bilibiliPgcDefaultMode
              : sysSettings.bilibiliDefaultParseMode
            setBilibiliParseOptions(added.id, {
              preferMp4: defaultMode !== 'dash',
            })
          }
        }
        resetForm()
        message.success('影片已添加')
      } else if (sourceType === 'mp4') {
        if (!url.trim()) {
          message.warning('请输入视频地址')
          return
        }
        const movieUrl = url.trim()
        const title = extractTitleFromUrl(movieUrl)
        // 自动检测媒体格式：m3u8 -> hls，mp4/mkv/webm -> 对应格式
        // 后端存储 format 字段，播放时据此选择 HLS/Direct 引擎
        const detectedFormat = detectMediaFormat(movieUrl)
        await addMovie(roomId, {
          url: movieUrl,
          title,
          source: 'mp4',
          format: detectedFormat !== 'unknown' ? detectedFormat : undefined,
        })
        resetForm()
        message.success('影片已添加')
      } else if (sourceType === 'webdav' || sourceType === 'openlist') {
        // WebDAV 与 OpenList 共用同一套协议逻辑，仅 API 前缀与直链获取不同
        // 内网地址强制使用服务器转发（浏览器无法直连内网服务器）
        const isDirect =
          sourceType === 'webdav'
            ? isWebdavInternal
              ? false
              : webdavDirectLink
            : isOpenlistInternal
              ? false
              : openlistDirectLink
        const mountPath = (
          sourceType === 'webdav' ? webdav.path : openlist.path
        ).trim()
        const mountServerUrl =
          (sourceType === 'webdav'
            ? webdav.serverUrl
            : openlist.serverUrl
          ).trim() || undefined
        const label = sourceType === 'webdav' ? 'WebDAV' : 'OpenList'
        const resolveMount =
          sourceType === 'webdav' ? resolveWebDAV : resolveOpenList
        const fetchDirect =
          sourceType === 'webdav'
            ? fetchWebDAVDirectUrl
            : fetchOpenListDirectUrl

        if (!mountPath) {
          message.warning('请填写文件路径')
          return
        }
        const mountId = Number(selectedMountId)
        if (!mountId) {
          message.warning(`请选择已保存的 ${label} 挂载`)
          return
        }
        let title: string
        let movieUrl: string
        let format: MediaFormat = 'mp4'
        let duration: number | undefined

        if (isDirect) {
          // 直链模式：后端通过挂载凭证获取直链 URL（OpenList 为 AList 签名直链，WebDAV 为拼接）
          setResolveProgress(`正在获取 ${label} 直链...`)
          movieUrl = await fetchDirect(mountId, mountPath)
          title = extractTitleFromUrl(mountPath)
        } else {
          // 代理模式：resolve 返回相对 proxy URL，后端随后用 movieId 重写为 stream URL
          setResolveProgress(`正在解析 ${label} 文件...`)
          const resolved = await resolveMount(mountId, mountPath)
          title = resolved.title || extractTitleFromUrl(mountPath)
          movieUrl = resolved.videoUrl
          format = resolved.format
          duration = resolved.duration
        }
        await addMovie(roomId, {
          url: movieUrl,
          title,
          source: sourceType,
          format,
          duration,
          sourceMountId: mountId,
          serverUrl: mountServerUrl,
          path: mountPath,
          directLink: isDirect,
        })
        resetForm()
        message.success('影片已添加')
      } else if (sourceType === 'ftp') {
        if (!ftp.serverUrl.trim() || !ftp.path.trim()) {
          message.warning('请填写服务器地址与路径')
          return
        }
        setResolveProgress('正在解析 FTP 文件...')
        // 优先使用已保存挂载的新 API；手动填写时回退到旧 API
        const mountId = Number(selectedMountId)
        let title: string
        let movieUrl: string
        let format: MediaFormat = 'mp4'

        if (mountId) {
          const resolved = await resolveFTPNew(mountId, ftp.path.trim())
          title = resolved.title || extractTitleFromUrl(ftp.path.trim())
          movieUrl = resolved.videoUrl
          format = resolved.format
        } else {
          const resolved = await resolveFTP({
            serverUrl: ftp.serverUrl.trim(),
            path: ftp.path.trim(),
            port: ftp.port,
            username: ftp.username || undefined,
            password: ftp.password || undefined,
          })
          title = resolved.title || extractTitleFromUrl(ftp.path.trim())
          movieUrl = resolved.videoUrl
          format = resolved.format
        }
        await addMovie(roomId, {
          url: movieUrl,
          title,
          source: 'ftp',
          format,
          serverUrl: ftp.serverUrl.trim(),
          path: ftp.path.trim(),
          username: ftp.username || undefined,
          password: ftp.password || undefined,
        })
        resetForm()
        message.success('影片已添加')
      } else if (sourceType === 'server-files') {
        if (!serverFilePath.trim()) {
          message.warning('请选择服务器文件')
          return
        }
        setResolveProgress('正在解析服务器文件...')
        const resolved = await resolveServerFile(serverFilePath.trim())
        const movieUrl = buildServerFileProxyUrl(serverFilePath.trim())
        // 音轨编码来自后端 resolve（ffprobe），仅作元数据存储：playsvideo
        // 的启用由播放时的 shouldUsePlaysVideo 依据容器与音轨自行判定，
        // 添加影片时不再需要前端补探测。
        await addMovie(roomId, {
          url: movieUrl,
          title: resolved.title,
          source: 'server-files',
          format: resolved.format as MediaFormat,
          path: serverFilePath.trim(),
          duration: resolved.duration ?? undefined,
          audioCodec: resolved.audioCodec ?? undefined,
        })
        resetForm()
        message.success('影片已添加')
      }
    } catch (err) {
      console.error('[MoviePushPanel] add movie error:', err)
      message.error(err instanceof Error ? err.message : '添加影片失败')
    } finally {
      setLoading(false)
      setResolveProgress('')
    }
  }

  const closeSearch = () => setSearch(null)
  const pickUrl = (selectedUrl: string) => {
    setUrl(selectedUrl)
    setLinkChoice('auto')
  }
  const busy = loading || qualityLoading || pageSelectLoading
  const progress = resolveProgress && (
    <div className="md-progress" role="status"><Spinner />{resolveProgress}</div>
  )
  const searchSources = SEARCH_SOURCES.filter((item) => betaFeaturesEnabled || !BETA_ONLY_OPTIONS.has(item.value))
  const transcodeRow = (sub: string) => (
    <SwitchRow title="浏览器转码" sub={sub} checked={playsvideoEnabled} disabled={!isHost} onChange={(event) => setPlaysvideoEnabled(event.target.checked)} />
  )

  /** 首页上解析好的哔哩哔哩影片：选清晰度、分集，再添加 */
  const renderResolved = () => {
    if (sourceType !== 'bilibili' || !resolvedMovie) return null
    const qualities = resolvedMovie.acceptQuality?.length
      ? (resolvedMovie.isLive ? resolvedMovie.acceptQuality : filterQualitiesByVip(
          resolvedMovie.acceptQuality,
          bilibiliUser?.vipStatus === 1 ||
            resolvedMovie.vipStatus === 1
        ))
      : []
    const pages = resolvedMovie.pages && resolvedMovie.pages.length > 1 ? resolvedMovie.pages : null
    return (
      <>
        <Card>
          <Row title={resolvedMovie.title || url} sub={resolvedMovie.isLive ? '直播' : formatDuration(resolvedMovie.duration ?? 0) || undefined} />
          {qualities.length > 0 && (
            <PickRow
              title="清晰度"
              value={String(
                resolvedMovie.currentQn ??
                  resolvedMovie.acceptQuality![0]?.id
              )}
              options={qualities.map((q) => ({ value: String(q.id), label: q.label, sub: q.resolution }))}
              disabled={busy || !isHost}
              onPick={(value) => void handleQualityChange(value)}
            />
          )}
          {pages && (
            <Row
              title="分集"
              value={`P${resolvedMovie.currentPage ?? 1}，共 ${pages.length} 集`}
              sub={pages.find((p) => p.page === (resolvedMovie.currentPage ?? 1))?.part}
              arrow
              disabled={busy || !isHost}
              onClick={() => setShowPageSelector(true)}
            />
          )}
        </Card>
        <div className="mx-actions">
          <Btn primary disabled={!isHost || busy} onClick={() => void handleAddMovie()}>添加到片单</Btn>
        </div>
      </>
    )
  }

  const mountValue = (type: MountType) => {
    const list = mounts.filter((mount) => mount.type === type)
    if (mountsState !== 'ready' && list.length === 0) return mountsState === 'loading' ? '正在读取' : '读取失败'
    return list.length === 0 ? '未添加' : list.length === 1 ? list[0].name : `${list.length} 个挂载`
  }
  const openMountType = (type: MountType) => {
    // FTP 可以不用挂载，直接填地址；其余类型没有挂载时先添加
    if (type !== 'ftp' && !mounts.some((mount) => mount.type === type)) setMountForm(type)
    else setPage(type)
  }

  const renderHome = () => (
    <>
      <SearchBar
        icon="link"
        value={url}
        placeholder={betaFeaturesEnabled ? '链接、BV 号、Twitch 频道' : '视频链接或 BV 号'}
        action={linkSource === 'bilibili' ? '解析' : '添加'}
        busy={busy && !search}
        disabled={!isHost || !url.trim()}
        onChange={(value) => {
          setUrl(value)
          // 链接改了，之前解析的结果就不再对应
          setResolvedMovie(null)
          if (!value.trim()) setLinkChoice('auto')
        }}
        onSearch={() => void (linkSource === 'bilibili' ? handleResolve() : handleAddMovie())}
      />
      {url.trim() && !resolvedMovie && (
        <Card>
          <PickRow<LinkSource | 'auto'>
            title="链接类型"
            value={linkChoice}
            options={[
              { value: 'auto', label: `自动，${LINK_LABELS[detectedLink]}` },
              { value: 'bilibili', label: '哔哩哔哩' },
              ...(betaFeaturesEnabled ? [{ value: 'twitch' as const, label: 'Twitch' }] : []),
              { value: 'mp4', label: '视频直链' },
            ]}
            onPick={setLinkChoice}
          />
        </Card>
      )}
      {renderResolved()}

      <SmallTitle>搜索</SmallTitle>
      <Card>
        {searchSources.map((item) => (
          <Row key={item.value} title={item.label} sub={item.sub} arrow disabled={!isHost || busy} onClick={() => setSearch(item.value)} />
        ))}
      </Card>
      {!betaFeaturesEnabled && <Note>全网搜片、番剧源、采集源、插件源和 Twitch 需要管理员在服务端开启测试功能。</Note>}

      <SmallTitle>文件</SmallTitle>
      <Card>
        {userRole === 'root' && <Row title="服务器文件" arrow onClick={() => setPage('server-files')} />}
        {MOUNT_TYPES.map((type) => (
          <Row key={type} title={MOUNT_LABELS[type]} value={mountValue(type)} arrow disabled={mountsState === 'loading' && mounts.length === 0} onClick={() => mountsState === 'error' && mounts.length === 0 ? void loadMounts() : openMountType(type)} />
        ))}
        <Row title="管理挂载" sub="添加、编辑、测试和删除" primary onClick={() => setManagerOpen(true)} />
      </Card>

      <SmallTitle>添加时的选项</SmallTitle>
      <Card>
        {betaFeaturesEnabled && (
          <SwitchRow
            title="服务器中转"
            sub="用于番剧源、采集源和插件源。带防盗链的源要打开才能播放，会占用服务器流量"
            checked={serverProxy}
            disabled={!isHost}
            onChange={(event) => setServerProxy(event.target.checked)}
          />
        )}
        {transcodeRow('MKV、DTS 等格式在本机转码播放；关闭时不兼容的音轨会没有声音。不影响哔哩哔哩、Twitch')}
      </Card>

      <SmallTitle>服务端哔哩哔哩账号</SmallTitle>
      <Card>
        {bilibiliLoggedIn && bilibiliUser ? (
          <Row
            pre={
              <span className="mx-av" aria-hidden="true">
                {avatarError || !bilibiliUser.avatar
                  ? [...bilibiliUser.name][0]
                  : <img src={buildBilibiliImageProxyUrl(bilibiliUser.avatar)} alt="" onError={() => setAvatarError(true)} />}
              </span>
            }
            title={bilibiliUser.name}
            sub={bilibiliUser.vipStatus === 1 ? '大会员，可解析 4K 和 1080P 高码率' : '普通账号，画质取决于账号权限'}
            end={<PillBtn onClick={() => void handleLogoutBilibili()}>退出</PillBtn>}
          />
        ) : (
          <Row title="扫码登录" sub="没有登录时可能只能解析低画质或试看片段" arrow onClick={() => void handleOpenQrModal()} />
        )}
        {isEmbeddedBilibiliHost() && (
          <Row
            title="本机账号"
            value={localBilibiliProxy.loggedIn ? '已登录' : '未登录'}
            sub={localBilibiliProxy.ready && localBilibiliProxy.loggedIn
              ? '当前优先使用本机账号解析'
              : '普通视频用服务端账号解析；只能用本机代理的内容要先登录本机账号'}
          />
        )}
      </Card>
    </>
  )

  const playModeRow = (direct: boolean, internal: boolean, onPick: (direct: boolean) => void) => (
    <PickRow<'proxy' | 'direct'>
      title="播放方式"
      value={direct && !internal ? 'direct' : 'proxy'}
      sub={internal ? '内网地址只能由服务器转发' : undefined}
      options={[
        { value: 'proxy', label: '服务器转发' },
        { value: 'direct', label: '直链直连', disabled: internal },
      ]}
      onPick={(value) => onPick(value === 'direct')}
    />
  )

  const renderFilePage = (type: FileSource) => {
    if (type === 'server-files') return (
      <>
        <Card><Row title="浏览服务器文件" sub="可以一次选多个" arrow disabled={busy} onClick={() => setServerFilesBrowserOpen(true)} /></Card>
        <TextField label="或者填写路径" placeholder="uploads:/电影/影片.mp4" value={serverFilePath} onChange={(event) => setServerFilePath(event.target.value)} />
        <Card>{transcodeRow('MKV、DTS 等格式在本机转码播放')}</Card>
      </>
    )
    const list = mounts.filter((mount) => mount.type === type)
    const mount = list.find((item) => String(item.id) === selectedMountId)
    const library = type === 'emby' || type === 'jellyfin'
    const browse = () => { if (mount) setBrowsingMount(mount) }
    return (
      <>
        <Card>
          <PickRow
            title="挂载"
            value={selectedMountId}
            options={[
              ...list.map((item) => ({ value: String(item.id), label: item.name })),
              ...(type === 'ftp' ? [{ value: '', label: '手动填写' }] : []),
            ]}
            disabled={busy || list.length === 0}
            onPick={handleMountSelect}
          />
          {list.length === 0 && type !== 'ftp' && <Row title="添加挂载" primary onClick={() => setMountForm(type)} />}
          {mount && <Row title={library ? '浏览媒体库' : '浏览文件'} sub={library ? '选电影、剧集或单集，可以多选' : '可以一次选多个'} primary disabled={busy} onClick={browse} />}
        </Card>
        {type === 'ftp' && !mount && (
          <>
            <TextField label="服务器地址" placeholder="ftp.example.com" inputMode="url" value={ftp.serverUrl} onChange={(event) => setFtp((prev) => ({ ...prev, serverUrl: event.target.value }))} />
            <TextField label="端口" placeholder="21" inputMode="numeric" value={String(ftp.port)} onChange={(event) => setFtp((prev) => ({ ...prev, port: Number(event.target.value) || 21 }))} />
            <TextField label="用户名" placeholder="可选" value={ftp.username} onChange={(event) => setFtp((prev) => ({ ...prev, username: event.target.value }))} />
            <TextField label="密码" placeholder="可选" secret value={ftp.password} onChange={(event) => setFtp((prev) => ({ ...prev, password: event.target.value }))} />
          </>
        )}
        {type === 'ftp' && <TextField label={mount ? '或者填写文件路径' : '文件路径'} placeholder="/movies/video.mp4" value={ftp.path} onChange={(event) => setFtp((prev) => ({ ...prev, path: normalizeMountPath(event.target.value) }))} />}
        {type === 'webdav' && <TextField label="或者填写文件路径" placeholder="/movies/video.mp4" value={webdav.path} onChange={(event) => setWebdav((prev) => ({ ...prev, path: normalizeMountPath(event.target.value) }))} />}
        {type === 'openlist' && <TextField label="或者填写文件路径" placeholder="/movies/video.mp4" value={openlist.path} onChange={(event) => setOpenlist((prev) => ({ ...prev, path: normalizeMountPath(event.target.value) }))} />}
        <Card>
          {type === 'webdav' && playModeRow(webdavDirectLink, isWebdavInternal, setWebdavDirectLink)}
          {type === 'openlist' && playModeRow(openlistDirectLink, isOpenlistInternal, setOpenlistDirectLink)}
          {type === 'emby' && playModeRow(embyDirectLink, false, setEmbyDirectLink)}
          {type === 'jellyfin' && playModeRow(jellyfinDirectLink, false, setJellyfinDirectLink)}
          {transcodeRow('MKV、DTS 等格式在本机转码播放')}
        </Card>
      </>
    )
  }

  return (
    <>
      <Sheet
        open={open}
        title={page === 'server-files' ? '服务器文件' : page ? MOUNT_LABELS[page] : '添加影片'}
        page={page ?? ''}
        height="88%"
        onClose={onClose}
        onBack={page ? () => setPage(null) : undefined}
        top={progress}
        foot={page && page !== 'emby' && page !== 'jellyfin' && (
          <SheetFoot>
            <Btn primary busy={loading} disabled={!isHost || busy} onClick={() => void handleAddMovie()}>添加</Btn>
          </SheetFoot>
        )}
      >
        {page ? renderFilePage(page) : renderHome()}
      </Sheet>

      <BiliSearchModal
        open={search === 'bilibili'}
        onClose={closeSearch}
        onSelect={(selectedUrl) => {
          if (!isHost || loading) { message.info('当前无法添加影片'); return }
          pickUrl(selectedUrl)
          setResolvedMovie(null)
          void handleResolve(selectedUrl)
        }}
      />
      <TwitchSearchModal
        open={search === 'twitch'}
        onClose={closeSearch}
        onSelect={(pickedUrl) => {
          if (!isHost || loading) { message.info('当前无法添加影片'); return }
          pickUrl(pickedUrl)
          void handleAddMovie(pickedUrl)
        }}
      />
      <CrawlerSearchModal open={search === 'crawler'} onClose={closeSearch} />
      <CmsSelector
        open={search === 'cms'}
        onOpenChange={closeSearch}
        onSelectEpisodes={(items) => handleSelectAnimeEpisodes('cms', items)}
        disabled={!isHost || loading}
        status={resolveProgress}
      />
      <HghubSelector
        open={search === 'hghub'}
        onOpenChange={closeSearch}
        onSelectEpisodes={(items) => {
          const [item] = items
          return items.length === 1 && item
            ? handleSelectHghubEpisode(item.sourceId, item.episode, item.title)
            : handleSelectAnimeEpisodes('hghub', items)
        }}
        disabled={!isHost || loading}
        status={resolveProgress}
      />
      <AniSubsSelector
        open={search === 'anime'}
        onOpenChange={closeSearch}
        onSelectEpisodes={(items) =>
          handleSelectAnimeEpisodes('anime', items)
        }
        disabled={!isHost || loading}
        status={resolveProgress}
      />
      <KazumiSelector
        open={search === 'kazumi'}
        onOpenChange={closeSearch}
        onSelectEpisodes={(items) =>
          handleSelectAnimeEpisodes('kazumi', items)
        }
        disabled={!isHost || loading}
        status={resolveProgress}
      />

      <Sheet open={qrModalOpen} title="登录服务端哔哩哔哩账号" onClose={handleCloseQrModal}>
        {qrDataUrl ? <img className="mx-qr" data-off={qrStatus === 3 ? '1' : undefined} src={qrDataUrl} alt="哔哩哔哩登录二维码" /> : <Loading>正在生成二维码</Loading>}
        <Note center role="status">{qrMessage}</Note>
        {qrStatus === 3 && <div className="mx-actions"><Btn primary onClick={() => void handleOpenQrModal()}>重新获取二维码</Btn></div>}
        <Note>登录信息保存在服务器上，用来解析房间里的哔哩哔哩影片。</Note>
      </Sheet>

      {browsingMount?.type === 'webdav' ? (
        <WebDAVBrowser
          mountId={browsingMount.id}
          open={!!browsingMount}
          onClose={() => setBrowsingMount(null)}
          onSelectFiles={handleSelectFilesFromMount}
          selectable
        />
      ) : browsingMount?.type === 'openlist' ? (
        <OpenListBrowser
          mountId={browsingMount.id}
          open={!!browsingMount}
          onClose={() => setBrowsingMount(null)}
          onSelectFiles={handleSelectFilesFromMount}
          selectable
        />
      ) : (
        <MountBrowser
          mount={browsingMount}
          open={!!browsingMount}
          onClose={() => setBrowsingMount(null)}
          onSelectFiles={handleSelectFilesFromMount}
          onQuickAddSeries={handleQuickAddSeries}
          disabled={loading}
          status={resolveProgress}
          selectable
        />
      )}

      <ServerFilesBrowser
        open={serverFilesBrowserOpen}
        onClose={() => setServerFilesBrowserOpen(false)}
        onConfirm={handleSelectFilesFromServer}
      />

      <MountManager open={managerOpen} onClose={() => setManagerOpen(false)} onChange={() => void loadMounts()} />
      <MountFormModal
        open={mountForm !== null}
        onClose={() => setMountForm(null)}
        onSuccess={(type) => { setPage(type); void loadMounts() }}
        editingMount={null}
        initialType={lastMountForm.current}
      />

      <Sheet
        open={showPageSelector && !!resolvedMovie?.pages}
        title="选择分集"
        height="88%"
        onClose={() => setShowPageSelector(false)}
        top={<div className="md-crumbs"><p>{`共 ${resolvedMovie?.pages?.length ?? 0} 集`}</p><EpisodeViewButton /><NameMenu /></div>}
        foot={<SheetFoot><Btn onClick={() => setShowPageSelector(false)}>使用当前分集</Btn></SheetFoot>}
      >
        <div
          className="md-eps"
          style={{ gridTemplateColumns: episodeGridColumns(episodeViewMode) }}
          data-episode-view={episodeViewMode}
        >
          {resolvedMovie?.pages?.map((item) => (
            <EpisodeCard
              key={item.page}
              title={item.part ? `P${item.page} · ${item.part}` : `P${item.page}`}
              mode={episodeViewMode}
              showFullName={showFullNames}
              selected={item.page === (resolvedMovie.currentPage ?? 1)}
              onClick={() => void handlePageSelect(item.page)}
            >
              {(item.duration > 0 || item.badge) && [item.duration > 0 ? formatDuration(item.duration) : '', item.badge].filter(Boolean).join(' · ')}
            </EpisodeCard>
          ))}
        </div>
      </Sheet>
    </>
  )
}
