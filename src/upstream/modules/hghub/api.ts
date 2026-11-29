import { apiFetch, getApiUrl } from '@/lib/api'
import { buildAntileechProxyUrl } from '@/lib/antileech-proxy-url'
import type { MediaFormat } from '@/lib/mediaFormat'
import type { AniSubsEpisode } from '@/modules/anisubs/types'
import type {
  HghubDetail,
  HghubEpisode,
  HghubPlaybackParams,
  HghubPlugin,
  HghubResolvedSource,
  HghubSearchResult,
  HghubStream,
} from './types'

const getBaseUrl = () => `${getApiUrl()}/api/stream/hghub`

interface ErrorPayload {
  success?: boolean
  message?: string
  code?: string
}

function toError(data: ErrorPayload, fallback: string): Error {
  const error = new Error(data.message || fallback)
  if (data.code) (error as Error & { code?: string }).code = data.code
  return error
}

export async function getHghubSources(): Promise<Pick<HghubPlugin, 'id' | 'name'>[]> {
  const res = await apiFetch(`${getBaseUrl()}/sources`)
  const data = (await res.json()) as ErrorPayload & {
    sources?: Pick<HghubPlugin, 'id' | 'name'>[]
  }
  if (!res.ok || !data.success || !Array.isArray(data.sources)) {
    throw toError(data, '获取插件列表失败')
  }
  return data.sources
}

export async function searchHghub(plugin: string, keyword: string): Promise<HghubSearchResult[]> {
  const res = await apiFetch(
    `${getBaseUrl()}/search?plugin=${encodeURIComponent(plugin)}&keyword=${encodeURIComponent(keyword)}`
  )
  type WireResult = Omit<HghubSearchResult, 'source' | 'sourceName'> & {
    plugin: string
    pluginName?: string
  }
  const data = (await res.json()) as ErrorPayload & { results?: WireResult[] }
  if (!res.ok || !data.success || !Array.isArray(data.results)) {
    throw toError(data, '搜索失败')
  }
  // 条目 id 只在插件内唯一，选集按结果携带的插件路由。
  return data.results.map(({ plugin, pluginName, ...item }) => ({
    ...item,
    source: plugin,
    sourceName: pluginName,
  }))
}

async function getHghubDetail(plugin: string, mediaId: string): Promise<HghubDetail> {
  const res = await apiFetch(
    `${getBaseUrl()}/detail?plugin=${encodeURIComponent(plugin)}&id=${encodeURIComponent(mediaId)}`
  )
  const data = (await res.json()) as ErrorPayload & { detail?: HghubDetail }
  if (!res.ok || !data.success || !data.detail) {
    throw toError(data, '获取详情失败')
  }
  return data.detail
}

async function listHghubEpisodes(plugin: string, mediaId: string, playlistId: string, cursor: string) {
  const params = new URLSearchParams({ plugin, mediaId, playlistId, cursor })
  const res = await apiFetch(`${getBaseUrl()}/episodes?${params}`)
  const data = (await res.json()) as ErrorPayload & { episodes?: HghubEpisode[]; next?: string }
  if (!res.ok || !data.success) {
    throw toError(data, '获取分集失败')
  }
  return { episodes: data.episodes || [], next: data.next || '' }
}

const MAX_EPISODE_PAGES = 10

export async function getHghubEpisodes(plugin: string, mediaId: string): Promise<AniSubsEpisode[]> {
  const detail = await getHghubDetail(plugin, mediaId)
  const playlists = detail.playlists || []
  const items: AniSubsEpisode[] = []
  for (const playlist of playlists) {
    let episodes = playlist.episodes || []
    let cursor = playlist.next || ''
    for (let page = 0; cursor && page < MAX_EPISODE_PAGES; page += 1) {
      const result = await listHghubEpisodes(plugin, mediaId, playlist.id, cursor)
      episodes = episodes.concat(result.episodes)
      cursor = result.next
    }
    for (const episode of episodes) {
      const label = episode.label || episode.title || String(episode.index)
      items.push({
        id: `${playlist.id}::${episode.id}`,
        title: playlists.length > 1 && playlist.label ? `${playlist.label} ${label}` : label,
        episodeNumber: episode.episodeNumber ?? episode.index,
        playbackParams: { mediaId, playlistId: playlist.id, episodeId: episode.id },
      })
    }
  }
  return items
}

function toMediaFormat(format?: string): MediaFormat {
  switch (format) {
    case 'progressive':
      return 'mp4'
    case 'hls':
    case 'dash':
    case 'mp4':
    case 'flv':
    case 'mkv':
    case 'webm':
      return format
    default:
      return 'unknown'
  }
}

/** 插件返回的请求头键名大小写不固定（HTTP 字段名不区分大小写），统一成代理构造器认的写法。 */
const PROXY_HEADER_NAMES: Record<string, string> = { referer: 'Referer', 'user-agent': 'User-Agent', origin: 'Origin', cookie: 'Cookie' }

export function buildHghubProxyUrl(url: string, headers?: Record<string, string>, force = true): string {
  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    const name = PROXY_HEADER_NAMES[key.toLowerCase()]
    if (name && typeof value === 'string') normalized[name] = value
  }
  return buildAntileechProxyUrl('hghub', url, normalized, { force, relative: true })
}

export async function resolveHghubEpisode(
  plugin: string,
  params: HghubPlaybackParams,
  reason: 'play' | 'preload' | 'refresh' = 'play'
): Promise<HghubResolvedSource> {
  const res = await apiFetch(`${getBaseUrl()}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      plugin,
      mediaId: params.mediaId,
      episodeId: params.episodeId,
      playlistId: params.playlistId,
      serverId: params.serverId,
      reason,
    }),
  })
  const data = (await res.json()) as ErrorPayload & { streams?: HghubStream[] }
  if (!res.ok || !data.success || !Array.isArray(data.streams)) {
    throw toError(data, '解析播放地址失败')
  }
  const playable = data.streams.filter((stream) => stream.kind !== 'external')
  const stream = playable.find((stream) => (stream.kind || 'media') === 'media') || playable[0]
  if (!stream) throw new Error('该来源没有返回可播放地址')
  return { url: stream.url, headers: stream.headers, format: toMediaFormat(stream.format), streams: data.streams }
}
