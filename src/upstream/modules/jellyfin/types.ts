/**
 * Jellyfin 挂载类型定义
 *
 * Jellyfin 是 Emby 开源分支，同为媒体库型（itemId 树形结构）。
 * 认证方式二选一：API Key 或 账号密码。
 */
import type { MediaFormat } from '@/lib/mediaFormat'

export interface JellyfinMount {
  id: number
  type: 'jellyfin'
  name: string
  serverUrl: string | null
  apiKey: string | null
  username: string | null
  embyUserId: string | null
  directLink: boolean
  createdAt: string
  updatedAt: string
}

export interface JellyfinMountFormPayload {
  name: string
  serverUrl: string | null
  apiKey: string | null
  username: string | null
  /** 编辑时不带这个字段表示沿用已保存的密码；传 null 会清除 */
  password?: string | null
  directLink: boolean
}

export interface JellyfinTestResult {
  success: boolean
  userId?: string
  userName?: string
  serverId?: string
}

export interface JellyfinDirectoryEntry {
  name: string
  path: string
  /** file = 可播放条目（电影/单集），directory = 可继续浏览（媒体库/剧集/季） */
  type: 'file' | 'directory'
  /** Jellyfin 条目类型（CollectionFolder/Series/Season/Movie/Episode/Video） */
  embyType?: string
  indexNumber?: number
  parentIndexNumber?: number
  duration?: number
  filePath?: string
  recursiveItemCount?: number
  childCount?: number
  imageTag?: string
  productionYear?: number
}

export interface JellyfinResolvedSource {
  versions?: import('../emby/types').EmbyVersionInfo[]
  mediaSourceId?: string
  title: string
  videoUrl: string
  /** 直连 URL（浏览器可直连 Jellyfin 时使用） */
  directUrl?: string
  format: MediaFormat
  duration: number
  /** 默认音轨编码（如 aac/dts/eac3），无法探测时为 null */
  audioCodec?: string | null
  /** 音轨编码浏览器不支持，已自动切换为 Jellyfin 服务端转码流（HLS） */
  needsAudioTranscode?: boolean
  /** 音轨不兼容但管理后台音频转码开关关闭，浏览器可能无声 */
  audioTranscodeDisabled?: boolean
  /** 是否存在多版本（多个 MediaSource）；单版本时前端不渲染清晰度选择框 */
  multiVersion?: boolean
}
