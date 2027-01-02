/** AniCh API 客户端，对接后端 /api/stream/anich/* 路由（服务端 v5.6.2 起提供） */

import { buildAntileechProxyUrl } from '@/lib/antileech-proxy-url'
import { apiFetch, getApiUrl } from '@/lib/api'
import type {
  AnichSource,
  AnichSearchResult,
  AnichEpisode,
  AnichResolvedSource,
} from './types'

const getBaseUrl = () => `${getApiUrl()}/api/stream/anich`

/** 列出可用数据源 */
export async function getAnichSources(): Promise<AnichSource[]> {
  const res = await apiFetch(`${getBaseUrl()}/sources`)
  const data = (await res.json().catch(() => null)) as {
    success: boolean
    message?: string
    sources?: AnichSource[]
  } | null
  // 旧服务端没有这组路由：返回 404，或被网页兜底成 HTML
  if (res.status === 404 || (res.ok && !data)) {
    throw new Error('当前服务器不支持 AniCh，需要服务端 v5.6.2 或更高版本')
  }
  if (!res.ok || !data?.success || !Array.isArray(data.sources)) {
    throw new Error(data?.message || '获取数据源失败')
  }
  return data.sources
}

/** 搜索番剧 */
export async function searchAnich(
  source: string,
  keyword: string
): Promise<AnichSearchResult[]> {
  const res = await apiFetch(
    `${getBaseUrl()}/search?source=${encodeURIComponent(source)}&keyword=${encodeURIComponent(keyword)}`
  )
  const data = (await res.json()) as {
    success: boolean
    message?: string
    results?: AnichSearchResult[]
  }
  if (!res.ok || !data.success || !Array.isArray(data.results)) {
    throw new Error(data.message || '搜索失败')
  }
  return data.results
}

/** 获取集数列表 */
export async function getAnichEpisodes(
  source: string,
  identifier: string
): Promise<AnichEpisode[]> {
  const res = await apiFetch(
    `${getBaseUrl()}/episodes?source=${encodeURIComponent(source)}&identifier=${encodeURIComponent(identifier)}`
  )
  const data = (await res.json()) as {
    success: boolean
    message?: string
    episodes?: AnichEpisode[]
  }
  if (!res.ok || !data.success || !Array.isArray(data.episodes)) {
    throw new Error(data.message || '获取集数失败')
  }
  return data.episodes
}

/** 解析播放地址 */
export async function resolveAnichEpisode(
  source: string,
  episode: AnichEpisode
): Promise<AnichResolvedSource> {
  const res = await apiFetch(`${getBaseUrl()}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, episode }),
  })
  const data = (await res.json()) as {
    success: boolean
    message?: string
    url?: string
    headers?: Record<string, string>
    format?: AnichResolvedSource['format']
  }
  if (!res.ok || !data.success || !data.url) {
    throw new Error(data.message || '解析播放地址失败')
  }
  return { url: data.url, headers: data.headers, format: data.format }
}

/**
 * 构建代理 URL。用相对路径，避免把添加者的服务器地址写进房间状态。
 *
 * @param force 服务器中转模式，无 headers 也强制包装
 */
export function buildAnichProxyUrl(
  url: string,
  headers?: Record<string, string>,
  force = false
): string {
  return buildAntileechProxyUrl('anich', url, headers, { force, relative: true })
}
