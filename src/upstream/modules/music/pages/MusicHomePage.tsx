/**
 * 音乐首页：Banner + 每日推荐 + 最新音乐 + 4 个推荐区块。
 * 共享 music-ui.css 使用客户端主题表面与圆角；数据和入口沿用原流程。
 *
 * 页面结构：
 * - 顶部：轮播图（3 秒自动切换，圆点叠在图上）、每日推荐卡（点击打开日推）、最新音乐列表；
 * - 下方：推荐歌单 / 推荐歌手 / 最新专辑 / 排行榜四个区块，网格卡片，点击打开对应详情。
 *
 * 数据：进入页面并行拉取全部接口；任一失败静默降级（该区块空态），不打断整页。
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Play } from 'lucide-react'
import type { Socket } from 'socket.io-client'
import { apiGet } from '../musicApi'
import { message } from '@/components/ui/message'
import { useMusicStore } from '../store'
import { songToUpsertItem, useQueueAdd } from '../hooks/useQueueAdd'
import { useMusicPlayer } from '../hooks/useMusicPlayer'
import type {
  NcmAlbumCard,
  NcmArtistCard,
  NcmBannerItem,
  NcmNewSongCard,
  NcmPlaylistCard,
  NcmSong,
  NcmToplistCard,
} from '../types'
import { cn } from '@/lib/utils'
import {
  BreakingNewsModal,
  prefetchBreakingNewsDetails,
} from '../components/BreakingNewsModal'

export interface MusicHomePageProps {
  socket: Socket | null
  roomId?: string
  /** 队列管理权限（房主/房管）才能添加歌曲 */
  canManage: boolean
}

/** Banner 轮播间隔（毫秒，Hydrogen 3s） */
const BANNER_INTERVAL_MS = 3000

/** 排行榜取用的索引（Hydrogen RecListItem 同款 [0,3,8,11,15]） */
const TOPLIST_INDEXES = [0, 3, 8, 11, 15]

/** 推荐歌手随机取样的数量 */
const ARTIST_SAMPLE_COUNT = 5


/** 网易云封面 CDN 尺寸参数（按 Hydrogen 各区块的取图尺寸） */
function withCoverParam(url: string | undefined, param: string): string {
  if (!url) return ''
  return `${url.replace('http://', 'https://')}?param=${param}`
}

/** 最新音乐条目 → NcmSong（artists 旧结构 artists / 新结构 ar 兼容；
 *  关联对象在部分 NCM 服务下会序列化为空串等异常形态，逐个 Array.isArray 校验） */
function mapNewSong(item: NcmNewSongCard): NcmSong {
  const artists =
    [item.artists, item.ar, item.song?.artists].find(Array.isArray) ?? []
  return {
    songId: item.id,
    name: item.name,
    artist: artists
      .map((a) => a.name)
      .filter(Boolean)
      .join(' / '),
    album: '',
    cover: withCoverParam(item.picUrl, '90y90'),
    durationMs: item.dt ?? item.duration ?? item.song?.duration ?? 0,
    vip: false,
  }
}

/** 从数组中随机取 n 个不重复元素（Hydrogen shuffleData 简版） */
function sampleRandom<T>(arr: T[], n: number): T[] {
  const indexes: number[] = []
  const total = arr.length
  while (indexes.length < Math.min(n, total)) {
    const num = Math.floor(Math.random() * total)
    if (!indexes.includes(num)) indexes.push(num)
  }
  return arr.filter((_, i) => indexes.includes(i))
}

export function MusicHomePage({
  socket,
  roomId,
  canManage,
}: MusicHomePageProps) {
  // ===== 各区块数据（独立请求，失败静默降级为空态） =====
  const [banners, setBanners] = useState<NcmBannerItem[]>([])
  const [newSongs, setNewSongs] = useState<NcmSong[]>([])
  const [playlists, setPlaylists] = useState<NcmPlaylistCard[]>([])
  const [artists, setArtists] = useState<NcmArtistCard[]>([])
  const [albums, setAlbums] = useState<NcmAlbumCard[]>([])
  const [toplists, setToplists] = useState<NcmToplistCard[]>([])
  /** 只拉取一次（keep 首页常驻数据，与 Hydrogen onActivated 缓存一致） */
  const loadedRef = useRef(false)

  useEffect(() => {
    if (loadedRef.current) return
    loadedRef.current = true

    // Banner（ipad 端轮播图，透传 banners 数组）+ idle 预取详情（点击秒开）
    void apiGet<{ banners?: NcmBannerItem[] }>('/api/music/ncm/banner')
      .then(({ data }) => {
        if (Array.isArray(data?.banners)) {
          setBanners(data.banners)
          prefetchBreakingNewsDetails(data.banners)
        }
      })
      .catch(() => {
        // 静默降级：区块空态
      })

    // 最新音乐（/personalized/newsong 响应：{ code, result: [...] }；
    // 注意路径是 personalized/newsong，写成 personal/newsong 会被上游 502）
    void apiGet<{ result?: NcmNewSongCard[] }>(
      '/api/music/ncm/personalized/newsong?limit=10'
    )
      .then(({ data }) => {
        if (Array.isArray(data?.result)) {
          setNewSongs(data.result.map(mapNewSong).filter((s) => s.songId > 0))
        }
      })
      .catch(() => {})

    // 推荐歌单
    void apiGet<{ result?: NcmPlaylistCard[] }>(
      '/api/music/ncm/personalized?limit=10'
    )
      .then(({ data }) => {
        if (Array.isArray(data?.result)) setPlaylists(data.result)
      })
      .catch(() => {})

    // 推荐歌手（取 50 后前端随机 5）
    void apiGet<{ artists?: NcmArtistCard[] }>(
      '/api/music/ncm/top/artists?limit=50'
    )
      .then(({ data }) => {
        if (Array.isArray(data?.artists)) {
          setArtists(sampleRandom(data.artists, ARTIST_SAMPLE_COUNT))
        }
      })
      .catch(() => {})

    // 最新专辑
    void apiGet<{ albums?: NcmAlbumCard[] }>(
      '/api/music/ncm/album/new?area=all&limit=10'
    )
      .then(({ data }) => {
        if (Array.isArray(data?.albums)) setAlbums(data.albums)
      })
      .catch(() => {})

    // 排行榜（取 Hydrogen 同款索引）
    void apiGet<{ list?: NcmToplistCard[] }>('/api/music/ncm/toplist')
      .then(({ data }) => {
        if (Array.isArray(data?.list)) {
          setToplists(data.list.filter((_, i) => TOPLIST_INDEXES.includes(i)))
        }
      })
      .catch(() => {})
  }, [])

  /** 点击 banner 打开的 资讯详情弹窗目标（Hydrogen open-breaking-news 等价） */
  const [bnBanner, setBnBanner] = useState<NcmBannerItem | null>(null)

  return (
        <div className="mx-root miuix-music-page music-home-page flex min-h-full flex-col" data-miuix-music-page="home">
      {/* ===== page-header：Banner + 每日推荐 + 最新音乐（三卡横排；
          手机竖屏改单列堆叠，卡片全宽） ===== */}
      <div className="music-home-highlights flex flex-wrap items-start justify-between gap-6 px-6 pt-[2.8vw] md:px-8 max-md:flex-col max-md:gap-9 max-md:px-4 max-md:pt-8">
        <HomeBanner banners={banners} onOpen={setBnBanner} />
        <DailyRecommendation />
        <NewestSongList
          songs={newSongs}
          socket={socket}
          roomId={roomId}
          canManage={canManage}
        />
      </div>

      {/* ===== page-content：4 个推荐区块（手机端收窄留白与网格间距） ===== */}
      <div className="music-home-sections mt-10 flex flex-col gap-10 px-6 pb-32 md:px-8 max-md:mt-8 max-md:gap-8 max-md:px-4 max-md:pb-28">
        <RecBlock
          titleCN="推荐歌单"
          kind="playlist"
          items={playlists.map((p) => ({
            id: p.id,
            name: p.name,
            cover: withCoverParam(p.picUrl, '450y450'),
            sub: '',
            circle: false,
          }))}
        />
        <RecBlock
          titleCN="推荐歌手"
          kind="artist"
          items={artists.map((a) => ({
            id: a.id,
            name: a.name,
            cover: withCoverParam(a.img1v1Url, '450y450'),
            sub: '',
            circle: true,
          }))}
        />
        <RecBlock
          titleCN="最新专辑"
          kind="album"
          items={albums.map((a) => ({
            id: a.id,
            name: a.name,
            cover: withCoverParam(a.picUrl, '450y450'),
            sub: a.artist?.name ?? '',
            circle: false,
          }))}
        />
        <RecBlock
          titleCN="排行榜"
          kind="playlist"
          items={toplists.map((t) => ({
            id: t.id,
            name: t.name,
            cover: withCoverParam(t.coverImgUrl, '450y450'),
            sub: t.updateFrequency ?? '',
            circle: false,
          }))}
        />
      </div>

      {/* 资讯详情弹窗（Hydrogen BreakingNewsDetailModal 等价） */}
      <BreakingNewsModal
        banner={bnBanner}
        socket={socket}
        roomId={roomId}
        canManage={canManage}
        onClose={() => setBnBanner(null)}
      />
    </div>
  )
}

// ==================== Banner（35vw 轮播） ====================

function HomeBanner({
  banners,
  onOpen,
}: {
  banners: NcmBannerItem[]
  /** 点击轮播图：打开 资讯详情弹窗（Hydrogen bannerItem 等价） */
  onOpen: (banner: NcmBannerItem) => void
}) {
  /** 横向偏移（每张 35vw；末尾补首图实现无缝回卷） */
  const [offsetIndex, setOffsetIndex] = useState(0)
  /** 回卷归零期间禁用过渡（避免从补位首图反向滚回第一张的可见回滚） */
  const [snap, setSnap] = useState(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [hovered, setHovered] = useState(false)

  /** 启动自动轮播 */
  const startTimer = () => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = setInterval(() => {
      setOffsetIndex((prev) => prev + 1)
    }, BANNER_INTERVAL_MS)
  }

  // 自动轮播（hover 暂停）+ 计时圆点动画随索引重启
  useEffect(() => {
    if (hovered || banners.length <= 1) {
      if (timerRef.current) clearInterval(timerRef.current)
      return
    }
    startTimer()
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [hovered, banners.length])

  // 无缝回卷：滚到补位首图（length）后瞬时归零（先禁用过渡再重置）
  useEffect(() => {
    if (offsetIndex === banners.length && banners.length > 0) {
      const t = setTimeout(() => {
        setSnap(true)
        setOffsetIndex(0)
      }, 820)
      return () => clearTimeout(t)
    }
    return undefined
  }, [offsetIndex, banners.length])

  // 归零后下一帧恢复过渡
  useEffect(() => {
    if (snap && offsetIndex === 0) {
      const raf = requestAnimationFrame(() => setSnap(false))
      return () => cancelAnimationFrame(raf)
    }
    return undefined
  }, [snap, offsetIndex])

  if (banners.length === 0) {
    // 空态占位（保持 35vw 版面避免布局跳动；手机端全宽 38vw 高）
    return (
      <div
        className="music-banner-frame h-[13.7vw] w-[35vw] min-w-[280px] shrink-0 rounded-sm max-md:h-[38vw] max-md:w-full max-md:min-w-0"
        style={{
          backgroundColor:
            'color-mix(in srgb, var(--md-sys-color-on-surface) 4%, transparent)',
        }}
      />
    )
  }

  const track = [...banners, banners[0]]

  return (
    <div className="music-home-banner relative w-[35vw] min-w-[280px] shrink-0 max-md:w-full max-md:min-w-0">
      {/* 轮播图（hover 暂停；点击无动作）；位移用百分比（每张 = 容器 100%），
          桌面 35vw 与手机全宽通吃，不再绑死 35vw */}
      <div
        className="music-banner-frame relative h-[13.7vw] min-h-[110px] overflow-hidden max-md:h-[38vw] max-md:min-h-0"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <div
          className="absolute left-0 top-0 flex h-full w-full flex-row"
          style={{
            transform: `translateX(-${offsetIndex * 100}%)`,
            // 回卷归零期间禁用过渡（瞬时归零），其余切换均 0.8s 平移
            transition: snap ? 'none' : 'transform 0.8s ease',
          }}
        >
          {track.map((item, i) => (
            <img
              key={`${item.pic ?? item.imageUrl ?? 'banner'}-${i}`}
              src={withCoverParam(item.pic ?? item.imageUrl, '720y280')}
              alt=""
              className="h-full w-full shrink-0 object-cover hover:cursor-pointer"
              loading="lazy"
              decoding="async"
              draggable={false}
              onClick={() => onOpen(item)}
            />
          ))}
        </div>
        {/* 页码点压在图上，点一下直接切换 */}
        <div className="music-banner-dots absolute inset-x-0 bottom-0 flex justify-center">
          {banners.map((_, index) => {
            const active = offsetIndex % Math.max(banners.length, 1) === index
            return (
              <button
                key={index}
                type="button"
                className="flex h-6 items-center px-[3px]"
                onClick={() => setOffsetIndex(index)}
                aria-label={`切换到第 ${index + 1} 张`}
                aria-current={active || undefined}
              >
                <span />
              </button>
            )
          })}
        </div>
      </div>

    </div>
  )
}

// ==================== 每日推荐（27vw 半透明卡） ====================

function DailyRecommendation() {
  const setPage = useMusicStore((s) => s.setPage)
  const setPendingMyDetail = useMusicStore((s) => s.setPendingMyDetail)
  /** 日期「MM\nDD」两行（Hydrogen recTime：月份与天数各 padStart(2)） */
  const [dateText, setDateText] = useState('')

  // 日期排程刷新至下一个零点（+100ms 兜底），睡眠唤醒经 focus/visibility 补刷
  useEffect(() => {
    const refresh = () => {
      const now = new Date()
      const month = `${now.getMonth() + 1}`.padStart(2, '0')
      const day = `${now.getDate()}`.padStart(2, '0')

      setDateText(`${month}\n${day}`)
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1
      )
      return Math.max(nextMidnight.getTime() - now.getTime() + 100, 1000)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      timer = setTimeout(() => {
        refresh()
        schedule()
      }, refresh())
    }

    refresh()
    schedule()
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (timer) clearTimeout(timer)
        timer = undefined
        refresh()
        schedule()
      }
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [])

  /** 点击跳转「我的音乐」并打开每日推荐详情（Hydrogen /mymusic/playlist/rec） */
  const openDaily = () => {
    setPendingMyDetail({ kind: 'rec', id: 0, name: '每日推荐歌曲' })
    setPage('mymusic')
  }

  const [month, day] = dateText.split('\n')
  return (
    <button
      type="button"
      className="music-daily-card flex w-[27vw] min-w-[240px] shrink-0 items-center gap-3 p-4 text-left max-md:w-full max-md:min-w-0"
      onClick={openDaily}
      title="查看每日推荐"
    >
      <span className="music-daily-date" aria-hidden="true">
        <small>{month && `${Number(month)}月`}</small>
        <b>{day && Number(day)}</b>
      </span>
      <span className="min-w-0 flex-1">
        <strong className="music-daily-title">每日推荐</strong>
        <small className="music-daily-note">根据你的口味生成，每天 6:00 更新</small>
      </span>
      <ChevronRight size={20} aria-hidden="true" className="music-daily-go" />
    </button>
  )
}

// ==================== 最新音乐（24.4vw 窄列表） ====================

function NewestSongList({
  songs,
  socket,
  roomId,
  canManage,
}: {
  songs: NcmSong[]
  socket: Socket | null
  roomId?: string
  canManage: boolean
}) {
  const { addedKeys, add } = useQueueAdd(socket, roomId, canManage)
  const currentKey = useMusicStore((s) => s.currentKey)
  const { playSong, togglePlay, canControl } = useMusicPlayer()

  /** 点击播放：当前曲目切换播放/暂停；否则入队后立即播放 */
  const handlePlay = (song: NcmSong) => {
    if (`ncm:${song.songId}` === currentKey) {
      if (canControl) togglePlay()
      else message.info('由房主控制播放')
      return
    }
    if (!roomId) {
      message.error('未连接房间')
      return
    }
    if (!addedKeys.has(`ncm:${song.songId}`)) {
      add(songToUpsertItem(song))
    }
    playSong({
      id: -1,
      roomId,
      songId: song.songId,
      name: song.name,
      artist: song.artist,
      album: song.album,
      cover: song.cover,
      durationMs: song.durationMs,
      vip: song.vip,
      order: 0,
      addedBy: '',
    })
  }

  return (
    <div className="music-newest-card relative w-[24.4vw] min-w-[260px] shrink-0 max-md:w-full max-md:min-w-0">
      {/* 标题 */}
      <span className="music-section-title">
        最新音乐
      </span>
      <div className="flex max-h-[13.7vw] min-h-[220px] flex-col overflow-y-auto [scrollbar-width:none] max-md:max-h-[248px] max-md:min-h-0">
        {songs.length === 0 && (
          <div className="flex h-full min-h-[160px] items-center justify-center text-sm text-[var(--md-sys-color-on-surface-variant)]">
            暂无最新音乐
          </div>
        )}
        {songs.map((song, i) => {
          const isCurrent = `ncm:${song.songId}` === currentKey
          return (
            <div
              key={song.songId}
              className={cn(
                'group flex items-center justify-between py-[0.55vw] max-md:py-2',
                i < songs.length - 1 && 'border-b',
                'hover:opacity-90'
              )}
              style={{
                borderColor:
                  'color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent)',
              }}
            >
              <div className="flex min-w-0 items-center">
                <img
                  src={song.cover}
                  alt=""
                  className="music-newest-cover h-11 w-11 shrink-0 object-cover"
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                />
                <div className="ml-3 min-w-0 flex-1 text-left">
                  <div
                    className="truncate text-base font-medium text-[var(--md-sys-color-on-surface)]"
                    title={song.name}
                  >
                    {song.name}
                  </div>
                  {song.artist && (
                    <div className="truncate text-sm text-[var(--md-sys-color-on-surface-variant)]">
                      {song.artist}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="music-round-button ml-2 flex h-9 w-9 shrink-0 items-center justify-center"
                onClick={() => handlePlay(song)}
                title={isCurrent ? '播放/暂停' : '播放'}
                aria-label={isCurrent ? '播放或暂停' : '播放'}
              >
                <Play size={18} />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ==================== 推荐区块（4 个 RecListItem） ====================

export interface RecCardItem {
  id: number
  name: string
  cover: string
  sub: string
  /** 歌手卡片用圆形封面 */
  circle: boolean
}

function RecBlock({
  titleCN,
  kind,
  items,
}: {
  titleCN: string
  /** 卡片点击打开的详情类型（我的音乐页详情区） */
  kind: 'playlist' | 'album' | 'artist'
  items: RecCardItem[]
}) {
  const setPage = useMusicStore((s) => s.setPage)
  const setPendingMyDetail = useMusicStore((s) => s.setPendingMyDetail)

  /** 点击卡片跳转「我的音乐」并打开对应详情（Hydrogen 路由跳转等价）；
      封面一并带上，详情头大封面即时显示（缺失时详情页会自行回填） */
  const openDetail = (item: RecCardItem) => {
    setPendingMyDetail({
      kind,
      id: item.id,
      name: item.name,
      cover: item.cover,
    })
    setPage('mymusic')
  }

  // 数据未到/接口失败：静默降级，不渲染区块（与 Hydrogen 空数据处理一致）
  if (items.length === 0) return null

  return (
    <section className="music-home-section">
      <h3 className="music-section-title">
        {titleCN}
      </h3>

      {/* 5 列网格（小屏 3 列；手机端收窄栅格间距） */}
      <div className="music-recommendation-grid mt-3 grid grid-cols-3 gap-x-12 gap-y-8 xl:grid-cols-5 max-md:gap-x-4 max-md:gap-y-6">
        {items.map((item) => (
          <div
            key={item.id}
            className="music-recommendation-card min-w-0 cursor-pointer"
            onClick={() => openDetail(item)}
            title={`查看${titleCN}：${item.name}`}
          >
            {/* 封面（歌手圆形；hover 上浮阴影；MVP 静态展示） */}
            <div
              className={cn(
                'music-recommendation-cover overflow-hidden transition-all duration-200',
                item.circle && 'rounded-full'
              )}
              title={item.name}
            >
              <img
                src={item.cover}
                alt={item.name}
                className={cn(
                  'block aspect-square w-full object-cover',
                  item.circle && 'rounded-full',
                  'hover:shadow-[0_0_10px_1px_color-mix(in_srgb,black_10%,transparent)]'
                )}
                style={{
                  border:
                    '1px solid color-mix(in srgb, var(--md-sys-color-on-surface) 4%, transparent)',
                }}
                draggable={false}
                loading="lazy"
              />
            </div>
            {/* 名称（两行截断） */}
            <div
              className={cn(
                'mt-1.5 line-clamp-2 break-all text-base font-bold leading-snug text-[var(--md-sys-color-on-surface)]',
                item.circle && 'text-center'
              )}
              title={item.name}
            >
              {item.name}
            </div>
            {/* 副标题（歌手 / 更新频率） */}
            {item.sub && (
              <div
                className={cn(
                  'mt-0.5 truncate text-sm text-[var(--md-sys-color-on-surface-variant)]',
                  item.circle && 'text-center'
                )}
              >
                {item.sub}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
