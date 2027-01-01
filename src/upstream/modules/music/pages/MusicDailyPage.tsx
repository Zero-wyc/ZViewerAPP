import { SongActions } from '../components/SongActions'
/**
 * 每日推荐面板（Hydrogen RecommendSongs.vue 一比一复刻；Hydrogen 的
 * /mymusic/playlist/rec 在 ZViewer 中作为「我的音乐」详情区面板：
 * 见 MusicMyPage 的 rec 详情分支，主页每日推荐卡片跳转打开）。
 *
 * 结构复刻：
 * - 头部：h1「每日推荐歌曲」+ 副标「根据你的音乐口味生成，每天6:00更新」
 *   + 日期下拉（.zrec-date-picker：触发钮 + 绝对定位下拉；键盘导航
 *   ArrowUp/Down/Enter/Space/Escape/Tab，点击外部关闭，选项反色高亮
 *   用 background-position 滑动法）+「播放全部」按钮（::after 中心向
 *   两侧扩展填充）+ 加载态文字
 * - 列表：SongRow（LibrarySongList 范式：hover 序号列播放按钮单击
 *   togglePlay/play，双击行播放，当前行 EQ 频谱）
 *
 * 播放逻辑复刻（Hydrogen play / playAll 的 ZViewer 范式映射）：
 * - 单首歌（hover 播放按钮 / 双击行）：若是当前播放曲目则 togglePlay
 *   暂停/恢复，否则 queue-upsert 入队 → playSong 立即播放
 * - 播放全部：addToList('rec') → addSong 首首 的 ZViewer 语义 =
 *   全量入队 → playSong 首首播放
 *
 * 数据（NRMAPI 端点，经后端 /api/music/ncm/* 通用转发）：
 * - 历史日期：GET /history/recommend/songs（data.dates）
 * - 历史内容：GET /history/recommend/songs/detail?date=（data.songs || dailySongs）
 * - 当日内容：GET /recommend/songs（data.dailySongs）
 * 当天 ≥6 点且历史列表缺今天时在日期下拉首位插入「今天」，Hydrogen 同款。
 * ZViewer 该页面为 store 驱动的多页切换（无独立路由），省略 ?date= 查询串同步。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Socket } from 'socket.io-client'
import { apiGet } from '../musicApi'
import { message } from '@/components/ui/message'
import { useMusicStore } from '../store'
import { useMusicPlayer } from '../hooks/useMusicPlayer'
import { songToUpsertItem, useQueueAdd } from '../hooks/useQueueAdd'
import type { NcmSong } from '../types'
import { SongRow } from '../components/SongRow'
import { MusicLoginGate, PageBlockHeader } from './MusicLoginGate'
import { musicCoverUrl } from '../utils/neteaseImage'
import { ChevronDown, Play } from 'lucide-react'
import { useOverlayBack } from '../hooks/useOverlayBack'
import { usePlaylistPlayback } from '../hooks/usePlaylistPlayback'

export interface MusicDailyPanelProps {
  socket: Socket | null
  roomId?: string
  /** 队列管理权限（房主/房管）才能添加歌曲 */
  canManage: boolean
}

/** 通用日期条目（网易云响应的字段子集） */
interface CommonSongItem {
  id: number
  name: string
  ar?: Array<{ name?: string }>
  al?: { picUrl?: string; name?: string }
  dt?: number
  /** 0 免费 / 1 VIP / 4 购买专辑 / 8 低音质免费 */
  fee?: number
}

/** 通用响应（data.dates / data.songs / data.dailySongs 容错） */
interface RecResponse {
  data?: {
    dates?: string[]
    dateList?: string[]
    songs?: CommonSongItem[]
    dailySongs?: CommonSongItem[]
  }
}

/** 网易云歌曲 → NcmSong */
function mapSong(song: CommonSongItem): NcmSong {
  return {
    songId: song.id,
    name: song.name,
    artist: (song.ar ?? [])
      .map((a) => a.name)
      .filter(Boolean)
      .join(' / '),
    album: song.al?.name ?? '',
    cover: musicCoverUrl(song.al?.picUrl, 300),
    durationMs: song.dt ?? 0,
    vip: song.fee === 1 || song.fee === 4,
  }
}

/** 毫秒时长格式化为 m:ss */
function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00'
  const totalSec = Math.floor(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 每日推荐内容面板（嵌入「我的音乐」右侧详情区；
    Hydrogen 路由 /mymusic/playlist/rec 的等价形态） */
export function MusicDailyPanel({
  socket,
  roomId,
  canManage,
}: MusicDailyPanelProps) {
  const loginStatus = useMusicStore((s) => s.loginStatus)
  const currentKey = useMusicStore((s) => s.currentKey)
  const { add } = useQueueAdd(socket, roomId, canManage)
  const { playSong, togglePlay, canControl } = useMusicPlayer()

  const [historyDates, setHistoryDates] = useState<string[]>([])
  const [selectedDate, setSelectedDate] = useState('')
  const { playAll, busy: playAllBusy } = usePlaylistPlayback(socket, roomId, canManage, selectedDate)
  const [loadingDates, setLoadingDates] = useState(false)
  const [loadingSongs, setLoadingSongs] = useState(false)
  const [songs, setSongs] = useState<NcmSong[]>([])
  const [dateDropdownOpen, setDateDropdownOpen] = useState(false)
  const [activeOptionIndex, setActiveOptionIndex] = useState(-1)
  const dropdownRef = useRef<HTMLDivElement | null>(null)
  const dateOptionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const initialized = useRef(false)

  // ===== 日期选项（Hydrogen computed 同款：当天≥6 点且历史缺今天时插入「今天」） =====
  const todayDate = (() => {
    const now = new Date()
    const month = `${now.getMonth() + 1}`.padStart(2, '0')
    const day = `${now.getDate()}`.padStart(2, '0')
    return `${now.getFullYear()}-${month}-${day}`
  })()
  const reachedDailyUpdateTime = new Date().getHours() >= 6
  const shouldInsertTodayOption =
    reachedDailyUpdateTime && !historyDates.includes(todayDate)
  const dateOptions = shouldInsertTodayOption
    ? [todayDate, ...historyDates]
    : historyDates
  const dateDropdownDisabled =
    loadingDates || loadingSongs || dateOptions.length === 0

  /** 日期显示文案（今天 (YYYY-MM-DD) / 原始日期） */
  const formatDateLabel = (date: string) =>
    date === todayDate ? `今天 (${date})` : date

  const selectedDateLabel = !dateOptions.length
    ? '暂无可选日期'
    : !selectedDate
      ? '请选择日期'
      : formatDateLabel(selectedDate)

  const getDateOptionId = (date: string) =>
    `zrec-date-option-${date.replace(/[^a-zA-Z0-9_-]/g, '-')}`

  const getDateIndex = (date: string) => dateOptions.indexOf(date)

  // ===== 下拉开合（Hydrogen openDateDropdown / scrollIntoView 同款） =====
  const scrollActiveOptionIntoView = () => {
    const opt = dateOptionRefs.current[activeOptionIndex]
    opt?.scrollIntoView({ block: 'nearest' })
  }

  const openDateDropdown = () => {
    if (dateDropdownDisabled) return
    setDateDropdownOpen(true)
    const idx = getDateIndex(selectedDate)
    setActiveOptionIndex(idx >= 0 ? idx : 0)
    requestAnimationFrame(scrollActiveOptionIntoView)
  }

  const closeDateDropdown = () => setDateDropdownOpen(false)

  const toggleDateDropdown = () =>
    dateDropdownOpen ? closeDateDropdown() : openDateDropdown()

  const selectDateOption = (date: string) => {
    if (!dateOptions.includes(date) || dateDropdownDisabled) return
    setSelectedDate(date)
    setActiveOptionIndex(getDateIndex(date))
    closeDateDropdown()
  }

  useOverlayBack(dateDropdownOpen, closeDateDropdown)

  // 点击外部关闭（Hydrogen handleClickOutside 同款）
  useEffect(() => {
    if (!dateDropdownOpen) return
    const handler = (e: MouseEvent) => {
      if (!dropdownRef.current?.contains(e.target as Node)) {
        closeDateDropdown()
      }
    }
    window.addEventListener('click', handler)
    return () => window.removeEventListener('click', handler)
  }, [dateDropdownOpen])

  // 键盘导航（Hydrogen handleDateDropdownKeydown 同款）
  const handleDateDropdownKeydown = (e: React.KeyboardEvent) => {
    const options = dateOptions
    if (dateDropdownDisabled || !options.length) return
    if (e.key === 'Tab') {
      closeDateDropdown()
      return
    }
    if (e.key === 'Escape') {
      if (!dateDropdownOpen) return
      e.preventDefault()
      closeDateDropdown()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!dateDropdownOpen) {
        openDateDropdown()
        return
      }
      const next =
        activeOptionIndex + 1 >= options.length ? 0 : activeOptionIndex + 1
      setActiveOptionIndex(next)
      requestAnimationFrame(() =>
        dateOptionRefs.current[next]?.scrollIntoView({ block: 'nearest' })
      )
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!dateDropdownOpen) {
        openDateDropdown()
        return
      }
      const next =
        activeOptionIndex - 1 < 0 ? options.length - 1 : activeOptionIndex - 1
      setActiveOptionIndex(next)
      requestAnimationFrame(() =>
        dateOptionRefs.current[next]?.scrollIntoView({ block: 'nearest' })
      )
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (!dateDropdownOpen) {
        openDateDropdown()
        return
      }
      const target = options[activeOptionIndex] || options[0]
      if (target) selectDateOption(target)
    }
  }

  // ===== 数据加载 =====
  /** 按日期加载日推（Hydrogen updateRecommendSongs 等价：今天走 /recommend/songs，
      历史走 /history/recommend/songs/detail，字段 data.songs || dailySongs） */
  const loadRecommendSongs = useCallback(async (date: string) => {
    if (!date) {
      setSongs([])
      return
    }
    setLoadingSongs(true)
    try {
      let list: CommonSongItem[]
      if (date === todayDate && shouldInsertTodayOption) {
        const res = await apiGet<RecResponse>('/api/music/ncm/recommend/songs')
        list = res.data?.data?.dailySongs ?? []
      } else {
        const res = await apiGet<RecResponse>(
          `/api/music/ncm/history/recommend/songs/detail?date=${date}`
        )
        list = res.data?.data?.songs ?? res.data?.data?.dailySongs ?? []
      }
      setSongs(list.map(mapSong))
    } catch (err) {
      console.error('[MusicDailyPage] 获取推荐歌曲失败:', err)
      setSongs([])
      message.error('获取推荐歌曲失败')
    } finally {
      setLoadingSongs(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 与 Hydrogen watch(selectedDate) 同语义，随日期刷新
  }, [])

  // 拉取历史日推日期列表（Hydrogen loadHistoryDates 同款：去重降序）
  useEffect(() => {
    if (!loginStatus.loggedIn) return
    let cancelled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 登录态驱动的外部数据请求，loading 置位与请求同步发起
    setLoadingDates(true)
    void (async () => {
      try {
        const res = await apiGet<RecResponse>(
          '/api/music/ncm/history/recommend/songs'
        )
        const source = res.data?.data?.dates ?? res.data?.data?.dateList ?? []
        if (cancelled) return
        const list = Array.isArray(source)
          ? Array.from(
              new Set(source.filter((d) => typeof d === 'string'))
            ).sort((a, b) => b.localeCompare(a))
          : []
        setHistoryDates(list)
        if (list.length > 0) setSelectedDate((prev) => prev || list[0])
      } catch (err) {
        console.error('[MusicDailyPage] 获取历史日推日期失败:', err)
        if (!cancelled) message.error('获取历史日推日期失败')
      } finally {
        if (!cancelled) setLoadingDates(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [loginStatus.loggedIn])

  // 选中日期变化 → 加载对应内容（console 与 Hydrogen watch(selectedDate) 语义一致）
  useEffect(() => {
    if (!initialized.current) return
    void loadRecommendSongs(selectedDate)
  }, [selectedDate, loadRecommendSongs])

  useEffect(() => {
    if (loginStatus.loggedIn && selectedDate) {
      initialized.current = true
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 登录态驱动的外部数据请求，与 Hydrogen watch 语义一致
      void loadRecommendSongs(selectedDate)
    }
  }, [loginStatus.loggedIn, selectedDate, loadRecommendSongs])

  // ===== 播放逻辑（Hydrogen LibrarySongList play 同范式） =====
  /** 播放指定曲目：当前曲目则 togglePlay；否则入队后立即播放
      （shouldBlockRestrictedPlayback VIP 拦截语义） */
  const handlePlayRow = (song: NcmSong) => {
    if (song.vip && !loginStatus.loggedIn) {
      message.info('VIP 歌曲需登录后播放')
      return
    }
    if (`ncm:${song.songId}` === currentKey) {
      if (canControl) togglePlay()
      else message.info('由房主控制播放')
      return
    }
    if (!roomId) {
      message.error('未连接房间')
      return
    }
    add(songToUpsertItem(song))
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

  /** 与歌单页共用 ACK 后起播，避免重复加入首曲或把当前曲切成暂停。 */
  const handlePlayAll = () => { void playAll(songs) }

  if (!loginStatus.loggedIn) {
    return (
      <div className="zrec-container flex min-w-0 flex-1 flex-col">
        <PageBlockHeader title="每日推荐" note="根据你的口味生成，每天 6:00 更新" />
        <MusicLoginGate hint="登录后查看专属每日推荐歌曲" />
      </div>
    )
  }

  return (
    <div className="zrec-container flex min-w-0 flex-1 flex-col">
      <PageBlockHeader title="每日推荐" note="根据你的口味生成，每天 6:00 更新" />

      {/* 播放全部 + 日期 */}
      <div className="music-daily-actions">
        <button
          type="button"
          className="music-primary-button h-10"
          onClick={handlePlayAll}
          disabled={playAllBusy || loadingSongs || songs.length === 0}
        >
          <Play size={20} aria-hidden="true" />
          {playAllBusy ? '正在加入…' : '播放全部'}
        </button>
        <div
          ref={dropdownRef}
          className="relative"
          onKeyDown={handleDateDropdownKeydown}
        >
          <button
            type="button"
            className="music-chip h-10"
            disabled={dateDropdownDisabled}
            aria-haspopup="listbox"
            aria-expanded={dateDropdownOpen ? 'true' : 'false'}
            onClick={toggleDateDropdown}
          >
            <span>{selectedDateLabel}</span>
            <ChevronDown
              size={18}
              aria-hidden="true"
              className={`shrink-0 transition-transform duration-200${dateDropdownOpen ? ' rotate-180' : ''}`}
            />
          </button>
          {dateDropdownOpen && (
            <div
              className="music-nav-popup music-daily-dates zen-dropdown-enter absolute right-0 top-[calc(100%+8px)] z-[5]"
              role="listbox"
              aria-activedescendant={
                dateOptions[activeOptionIndex]
                  ? getDateOptionId(dateOptions[activeOptionIndex])
                  : undefined
              }
            >
              {dateOptions.map((date, index) => (
                <button
                  key={date}
                  id={getDateOptionId(date)}
                  ref={(el) => {
                    dateOptionRefs.current[index] = el
                  }}
                  type="button"
                  role="option"
                  aria-selected={date === selectedDate ? 'true' : 'false'}
                  data-active={index === activeOptionIndex || undefined}
                  onMouseEnter={() => setActiveOptionIndex(index)}
                  onClick={() => selectDateOption(date)}
                >
                  {formatDateLabel(date)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 状态行（Hydrogen .rec-status） */}
      {loadingSongs && <span className="music-status-line">正在加载推荐歌曲...</span>}
      {!loadingSongs && !dateOptions.length && (
        <span className="music-status-line">暂无可用日推日期</span>
      )}

      {/* ===== 歌曲列表（LibrarySongList 范式：hover 播放 / 双击播放 / 当前行 EQ） ===== */}
      <div className="mt-2 flex min-h-[240px] flex-1 flex-col">
        {songs.map((song, idx) => (
          <SongRow
                menu={<SongActions song={song} socket={socket} roomId={roomId} canManage={canManage} />}
            key={song.songId}
            index={idx + 1}
            cover={song.cover}
            name={song.name}
            artist={song.artist}
            duration={formatDurationMs(song.durationMs)}
            vip={song.vip}
            disabled={song.vip && !loginStatus.loggedIn}
            active={`ncm:${song.songId}` === currentKey}
            onPlayNow={() => handlePlayRow(song)}
            onRowDoubleClick={() => handlePlayRow(song)}
            rowTitle="单击序号按钮播放，双击行播放"
          />
        ))}
        {!loadingSongs && songs.length === 0 && dateOptions.length > 0 && (
          <div className="flex flex-1 items-center justify-center py-12 text-sm text-[var(--md-sys-color-on-surface-variant)]">
            该日期没有推荐歌曲
          </div>
        )}
      </div>
    </div>
  )
}
