import type { MediaFormat } from '@/lib/mediaFormat'

export interface HghubPlugin {
  id: string
  name: string
  version: string
  kind: 'source' | 'resolver'
  enabled: boolean
}

export interface HghubSearchResult {
  id: string
  title: string
  cover?: string
  description?: string
  type?: string
  year?: number
  source: string
  sourceName?: string
}

export interface HghubEpisode {
  id: string
  index: number
  label?: string
  title?: string
  season?: number
  episodeNumber?: number
  locked?: boolean
  lockReason?: string
}

export interface HghubPlaylist {
  id: string
  label?: string
  kind?: string
  episodes: HghubEpisode[]
  next?: string
}

export interface HghubDetail {
  id: string
  title: string
  type?: string
  cover?: string
  backdrop?: string
  description?: string
  year?: number
  playlists: HghubPlaylist[]
  plugin?: string
  pluginName?: string
}

export interface HghubStream {
  url: string
  kind?: 'media' | 'page' | 'external'
  format?: string
  codec?: string
  label?: string
  height?: number
  live?: boolean
  headers?: Record<string, string>
  resolverId?: string
}

export interface HghubResolvedSource {
  url: string
  headers?: Record<string, string>
  format?: MediaFormat
  streams: HghubStream[]
}

export interface HghubPlaybackParams {
  mediaId: string
  episodeId: string
  playlistId?: string
  serverId?: string
}
