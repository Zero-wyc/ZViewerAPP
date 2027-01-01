/**
 * 私人漫游页（Hydrogen PersonalFM.vue 1:1 复刻）。
 *
 * 结构（Hydrogen .personal-fm / .fm-panel）：
 * - fm-panel 面板：半透明底 + 1px 透明边框 + min-height 650px +
 *   padding 24px 34px；**四角 10px 方块**（2px 边框、仅显两边）
 * - 开场动画（panel intro，仅挂载时一次）：
 *   outline-draw 四条 1px 边线 scaleX/scaleY 展开（0.64s
 *   cubic-bezier(0.25,0.9,0.3,1)）→ 四角方块 reveal（0.48s、延迟 0.44s、
 *   scale 0.78→1）→ 内容 reveal（0.9s、延迟 0.6s、translateY 8px→0）；
 *   1.54s 后进入 outline-ready 常驻态
 * - fm-header（居中）：PERSONAL FM 黑底白字块（12px Geometos、字距 1px）+
 *   「私人漫游」30px Heavy 字距 1px + 副标题 14px bold muted
 * - MODE 切换面板（右上角 absolute，切角按钮 clip-path）：
 *   trigger（MODE code + 当前模式名 + 箭头）→ 下拉（MODE SELECT 标题 +
 *   3 列网格 5 模式按钮，切角 7px，active 黑底白字；SCENE_RCMD 追加
 *   虚线分隔的子场景行）；切模式即时按新数据源重拉候选池
 * - 封面轮播（fm-cover-carousel）：三槽（桌面 left/right 168px、半透明
 *   0.52 + center 246px、间距 50px），槽为相框样式（6/8px padding + 1px
 *   边框）+ 图 1px 边框；尺寸由 zen-fm-track/zen-fm-slot CSS 变量驱动，
 *   ≤900px 断点缩为 124/212/间距 12（Hydrogen 移动断点）、≤640px 再缩为
 *   104/188/10，窄视口下不再溢出裁剪；center 播放遮罩（64px 黑 72% +
 *   blur、hover scale 1.04）；side 上下渐变遮罩；空槽虚线 placeholder
 *   （NO PREV / NEXT LOADING / NO NEXT）。右槽候选排除当前曲，避免
 *   center/right 两槽同 key 渲染错乱。
 *   **切歌 FLIP 位移动画**：切换前捕获各槽 offsetLeft，渲染后反向位移再
 *   过渡回位（1.5s cubic-bezier(0.16,1,0.3,1)）；新进入槽按方向
 *   translateX(±20px) scale(0.97) 淡入
 * - fm-actions：prev/next 主按钮（黑底白 icon，原版 SVG path）+
 *   trash/like ghost 按钮（hover/激活红）；喜欢走真实 /like（乐观更新）
 * - 数据：DEFAULT 模式走 /personal_fm；其余模式走 /personal/fm/mode
 *   （mode/submode/limit=6，通用转发）；候选池低水位（<2）自动补拉
 * - 权限：canControl（房主/房管）可操作；观众保留「由房主控制漫游」提示
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { apiGet, apiPost } from '../musicApi'
import { message } from '@/components/ui/message'
import { useMusicStore } from '../store'
import { useMusicPlayer } from '../hooks/useMusicPlayer'
import { fetchPersonalFmPool, usePersonalFmStore } from '../personal-fm'
import type { FmSongItem } from '../personal-fm'
import type { NcmSong } from '../types'
import { cn } from '@/lib/utils'
import { Icon } from '../../../../mobile/miuix/ui'
import {
  ChevronDown,
  Heart,
  Pause,
  Play,
  Trash2,
} from 'lucide-react'
import { useOverlayBack } from '../hooks/useOverlayBack'
import { MusicLoginGate, PageBlockHeader } from './MusicLoginGate'

export interface MusicFmPageProps {
  roomId?: string
  isHost: boolean
}

/** 漫游模式（Hydrogen FM_MODE_OPTIONS） */
const FM_MODE_OPTIONS = [
  { value: 'DEFAULT', label: '默认推荐' },
  { value: 'FAMILIAR', label: '熟悉偏好' },
  { value: 'EXPLORE', label: '探索发现' },
  { value: 'SCENE_RCMD', label: '场景推荐' },
  { value: 'aidj', label: 'AI DJ' },
] as const

/** 场景推荐子模式（Hydrogen FM_SCENE_SUBMODE_OPTIONS） */
const FM_SCENE_SUBMODE_OPTIONS = [
  { value: 'EXERCISE', label: '运动' },
  { value: 'FOCUS', label: '专注' },
  { value: 'NIGHT_EMO', label: '夜晚情绪' },
] as const

/** 封面轮播 FLIP 动画时长（Hydrogen --fm-cover-transition-duration） */
const COVER_SHIFT_DURATION_MS = 1500
/** 封面轮播 FLIP 缓动（Hydrogen --fm-cover-transition-ease） */
const COVER_SHIFT_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)'
/** 轮播布局（Hydrogen .fm-cover-track/.fm-cover-slot：CSS 变量驱动尺寸，
 *  桌面侧卡 168 / 中卡 246 / 间距 50；≤900px 断点缩为 124/212/12，
 *  ≤640px 再缩为 64/184/10，保证窄视口下面板内容区不再溢出裁剪） */
const FM_LAYOUT_STYLE = `
.zen-fm-track {
  --fm-side-size: 168px;
  --fm-center-size: 246px;
  --fm-gap: 50px;
  gap: var(--fm-gap);
}
.zen-fm-slot {
  width: var(--fm-side-size);
  height: var(--fm-side-size);
  opacity: 0.52;
  z-index: 2;
}
.zen-fm-slot[data-role='center'] {
  width: var(--fm-center-size);
  height: var(--fm-center-size);
  opacity: 1;
  z-index: 4;
}
@media (max-width: 900px) {
  .zen-fm-track {
    --fm-side-size: 124px;
    --fm-center-size: 212px;
    --fm-gap: 12px;
  }
}
@media (max-width: 640px) {
  .zen-fm-track {
    --fm-side-size: 64px;
    --fm-center-size: 184px;
    --fm-gap: 10px;
  }
}
`

/** 轮播槽位描述（left / center / right） */
interface CoverSlot {
  key: string
  role: 'left' | 'center' | 'right'
  song: NcmSong | null
  placeholderText: string
  clickable: boolean
}

export function MusicFmPage({ roomId, isHost }: MusicFmPageProps) {
  const loginStatus = useMusicStore((s) => s.loginStatus)
  const currentKey = useMusicStore((s) => s.currentKey)
  const isPlaying = useMusicStore((s) => s.isPlaying)
  const {
    playFmSong: startFmSong,
    togglePlay,
    canControl: playerCanControl,
  } = useMusicPlayer()
  const canControl = isHost && playerCanControl

  /** 候选池（待播放的 FM 歌曲队列） */
  const pool = usePersonalFmStore((s) => s.pool)
  const setPool = usePersonalFmStore((s) => s.setPool)
  /** 已播放历史（上一首回退用） */
  const history = usePersonalFmStore((s) => s.history)
  const setHistory = usePersonalFmStore((s) => s.setHistory)
  /** 页面视图中的当前 FM 歌曲（与播放器 currentKey 对齐） */
  const current = usePersonalFmStore((s) => s.current)
  /** 首屏拉取中（fm-loading） */
  const [loading, setLoading] = useState(false)
  /** 右侧候选补拉中（placeholder 文案 NEXT LOADING） */
  const isPrefetching = loading
  /** 首屏获取彻底失败（fm-empty + 重试） */
  const [loadFailed, setLoadFailed] = useState(false)

  // ===== 漫游模式（Hydrogen selectedFmMode / selectedFmSubmode） =====
  const fmMode = usePersonalFmStore((s) => s.mode)
  const setFmMode = usePersonalFmStore((s) => s.setMode)
  const fmSubmode = usePersonalFmStore((s) => s.submode)
  const setFmSubmode = usePersonalFmStore((s) => s.setSubmode)
  const [modePanelOpen, setModePanelOpen] = useState(false)

  // ===== 喜欢（真实 /like，乐观更新；切歌时重置为未查询态） =====
  const songId = current?.songId ?? null
  const canLike = loginStatus.loggedIn && songId != null && songId > 0
  const [liked, setLiked] = useState(false)
  const [likeBusy, setLikeBusy] = useState(false)

  useEffect(() => {
    if (!canLike || songId == null) return
    let cancelled = false
    const query = async () => {
      try {
        const acc = await apiGet<{
          account?: { id?: number }
          profile?: { userId?: number }
        }>(`/api/music/ncm/user/account?timestamp=${Date.now()}`)
        if (cancelled) return
        const uid = acc?.data?.account?.id ?? acc?.data?.profile?.userId
        if (!uid) return
        const list = await apiGet<{ ids?: number[] }>(
          `/api/music/ncm/likelist?uid=${uid}&timestamp=${Date.now()}`
        )
        if (cancelled) return
        const ids = list?.data?.ids ?? []
        if (Array.isArray(ids)) setLiked(ids.includes(songId))
      } catch {
        // 静默失败：按钮仍可点（乐观更新），仅初始状态未知
      }
    }
    void query()
    return () => {
      cancelled = true
    }
  }, [canLike, songId])

  /** 切歌重置喜欢乐观态（render 期调整，替代 effect 内同步 setState） */
  const [prevLikedSongId, setPrevLikedSongId] = useState<number | null>(songId)
  if (prevLikedSongId !== songId) {
    setPrevLikedSongId(songId)
    setLiked(false)
    setLikeBusy(false)
  }

  /** 喜欢 / 取消喜欢（乐观更新 + 失败回滚） */
  const handleLike = useCallback(async () => {
    if (!canLike || songId == null || likeBusy) return
    const nextLiked = !liked
    setLiked(nextLiked)
    setLikeBusy(true)
    try {
      await apiGet(
        `/api/music/ncm/like?id=${songId}&like=${nextLiked}&timestamp=${Date.now()}`
      )
    } catch {
      setLiked(!nextLiked)
    } finally {
      setLikeBusy(false)
    }
  }, [canLike, songId, liked, likeBusy])

  // ===== FLIP 轮播动画（切歌前三槽位置捕获 → 渲染后反向位移回位） =====
  /** 槽位 DOM 引用（key → element；offsetLeft 捕获用） */
  const slotElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  /** 切换前捕获的旧位置（key → offsetLeft） */
  const flipPositionsRef = useRef<Map<string, number> | null>(null)
  /** 本次切换方向（新进入槽的入场方向） */
  const [shiftDirection, setShiftDirection] = useState<
    'next' | 'prev' | 'neutral'
  >('neutral')

  /** 捕获当前三槽布局位置 */
  const captureSlotPositions = useCallback((): Map<string, number> => {
    const map = new Map<string, number>()
    slotElsRef.current.forEach((el, key) => {
      map.set(key, el.offsetLeft)
    })
    return map
  }, [])

  // 渲染后执行 FLIP：有旧位置的槽从旧位置动画回新位置；新进入的槽按方向淡入
  useLayoutEffect(() => {
    const prevPositions = flipPositionsRef.current
    if (!prevPositions) return
    flipPositionsRef.current = null
    const enteringOffset = shiftDirection === 'prev' ? -20 : 20
    slotElsRef.current.forEach((el, key) => {
      const prevLeft = prevPositions.get(key)
      if (prevLeft != null) {
        const dx = prevLeft - el.offsetLeft
        if (Math.abs(dx) < 0.5) return
        el.animate(
          [{ transform: `translate3d(${dx}px, 0, 0)` }, { transform: 'none' }],
          { duration: COVER_SHIFT_DURATION_MS, easing: COVER_SHIFT_EASING }
        )
      } else if (el.dataset.role === 'center' || el.dataset.role === 'right') {
        // 新进入的槽（无旧位置）：按方向从侧翼滑入
        el.animate(
          [
            {
              opacity: 0,
              transform: `translateX(${enteringOffset}px) scale(0.97)`,
            },
            { opacity: 1, transform: 'none' },
          ],
          { duration: COVER_SHIFT_DURATION_MS, easing: COVER_SHIFT_EASING }
        )
      }
    })
  }, [current?.songId, shiftDirection])

  // ===== 数据获取 =====

  /** 拉取一批 FM 候选（DEFAULT → /personal_fm；其余 → /personal/fm/mode） */
  const fetchPool = useCallback(async (opts?: { silent?: boolean; allowRepeats?: boolean }) => {
    setLoading(true)
    try {
      await fetchPersonalFmPool(async (url) => {
        const { data, ok } = await apiGet<{ data?: FmSongItem[]; message?: string; code?: number }>(url)
        if (!ok || (data?.code != null && data.code !== 200)) {
          throw new Error(data?.message || '漫游候选获取失败，请检查网易云登录或网络后重试')
        }
        return Array.isArray(data?.data) ? data.data : []
      }, { allowRepeats: opts?.allowRepeats })
      const fm = usePersonalFmStore.getState()
      setLoadFailed(!opts?.silent && fm.pool.length === 0 && !fm.current)
    } catch (err) {
      console.error('[MusicFmPage] 私人漫游获取失败:', err)
      if (!opts?.silent) setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  // 登录后拉取首批候选
  useEffect(() => {
    if (!loginStatus.loggedIn) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 登录态驱动的外部数据请求（setState 均在异步回调中）
    void fetchPool()
  }, [loginStatus.loggedIn, fetchPool, fmMode, fmSubmode])

  /** 把 FM 歌曲加入房间队列并立即播放（canControl 语义） */
  const playFmSong = useCallback(
    async (song: NcmSong) => {
      if (!roomId) return false
      return startFmSong(song).catch((err: unknown) => {
        message.error(err instanceof Error ? err.message : '漫游播放失败')
        return false
      })
    },
    [roomId, startFmSong]
  )

  /** 封面切换统一入口：捕获旧位置 → 变更状态（FLIP 在 useLayoutEffect 播放） */
  const shiftCover = useCallback(
    (direction: 'next' | 'prev', mutate: () => void) => {
      flipPositionsRef.current = captureSlotPositions()
      setShiftDirection(direction)
      mutate()
    },
    [captureSlotPositions]
  )

  /** 播放下一首：候选池出队 → upsert + playSong（带 FLIP 位移）。
   *  出队目标必须排除当前曲（首屏拉取 / handlePrev 回池都会让 pool 含 current，
   *  若不排除会导致 center/right 两槽渲染同一首歌、React key 重复渲染错乱） */
  const handleNext = useCallback(async () => {
    if (!canControl) return
    const generation = usePersonalFmStore.getState().generation
    let next = pool.find((s) => s.songId !== current?.songId)
    if (!next) {
      await fetchPool({ silent: true })
      if (usePersonalFmStore.getState().generation !== generation) return
      next = usePersonalFmStore
        .getState()
        .pool.find((s) => s.songId !== current?.songId)
    }
    if (!next) {
      await fetchPool({ silent: true, allowRepeats: true })
      if (usePersonalFmStore.getState().generation !== generation) return
      next = usePersonalFmStore.getState().pool.find((s) => s.songId !== current?.songId)
    }
    if (!next) {
      message.info('暂时没有新的漫游歌曲')
      return
    }
    shiftCover('next', () => {
      void playFmSong(next!).then((started) => {
        if (started && current)
          setHistory((prev) => [...prev, current].slice(-100))
      })
    })
  }, [canControl, pool, current, shiftCover, playFmSong, fetchPool, setHistory])

  /** 上一首：沿已播放历史回退（带 FLIP 位移）。
   *  被打断的当前曲放回池头供续播（后续 next 按“池首个非当前曲”继续）；
   *  回退成为新 center 的 prev 若意外残留在池中则移除，保证池与
   *  {current ∪ history} 无交集，三槽 key 恒不重复 */
  const handlePrev = useCallback(() => {
    if (!canControl) return
    if (history.length === 0) {
      message.info('没有上一首了')
      return
    }
    const prev = history[history.length - 1]
    shiftCover('prev', () => {
      void playFmSong(prev).then((started) => {
        if (!started) return
        setHistory((list) => list.slice(0, -1))
        if (current)
          setPool((p) => [
            current,
            ...p.filter((s) => s.songId !== current.songId),
          ])
      })
    })
  }, [
    canControl,
    history,
    current,
    shiftCover,
    playFmSong,
    setHistory,
    setPool,
  ])

  /** 大封面播放：已在播当前曲则切播放/暂停，否则播放当前曲（首屏引导） */
  const handleCoverPlay = useCallback(() => {
    if (!canControl) return
    if (current && currentKey === `ncm:${current.songId}`) {
      togglePlay()
      return
    }
    if (current) {
      playFmSong(current)
      return
    }
    handleNext()
  }, [canControl, current, currentKey, togglePlay, playFmSong, handleNext])

  /** 不喜欢：fm_trash 下发 + 自动切下一首 */
  const handleTrash = useCallback(async () => {
    if (!canControl || !current) return
    try {
      await apiPost(`/api/music/ncm/fm_trash?songId=${current.songId}`)
      message.success('已减少类似歌曲推荐')
    } catch (err) {
      console.error('[MusicFmPage] fm_trash 失败:', err)
    }
    void handleNext()
  }, [canControl, current, handleNext])

  // ===== 模式切换（Hydrogen changeFmMode / changeFmSubmode） =====
  const activeModeLabel =
    FM_MODE_OPTIONS.find((m) => m.value === fmMode)?.label ?? '默认推荐'
  const activeSubmodeLabel =
    FM_SCENE_SUBMODE_OPTIONS.find((s) => s.value === fmSubmode)?.label ?? '专注'
  const modeSummary =
    fmMode === 'SCENE_RCMD'
      ? `${activeModeLabel} · ${activeSubmodeLabel}`
      : activeModeLabel

  /** 切模式：清空候选池与历史（保留当前曲）→ 静默按新模式重拉 */
  const changeFmMode = (mode: string) => {
    if (loading) return
    if (fmMode === mode) return
    setFmMode(mode)
    if (mode === 'SCENE_RCMD') {
      // 场景模式需二次选择子场景：保持面板展开等待选择
      setModePanelOpen(true)
      return
    }
    setFmSubmode('FOCUS')
    setModePanelOpen(false)
    setPool([])
  }

  const changeFmSubmode = (submode: string) => {
    if (loading) return
    setFmSubmode(submode)
    setModePanelOpen(false)
    setPool([])
    void fetchPool({ silent: true })
  }

  useOverlayBack(modePanelOpen, () => setModePanelOpen(false))

  // MODE 面板点击外部关闭
  useEffect(() => {
    if (!modePanelOpen) return
    const close = () => setModePanelOpen(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [modePanelOpen])

  if (!loginStatus.loggedIn) {
    return (
          <div className="mx-root miuix-music-page flex min-h-full flex-col px-6 pb-32 pt-6 md:px-8" data-miuix-music-page="fm">
        <PageBlockHeader title="私人漫游" />
        <MusicLoginGate hint="登录后开启专属音乐漫游" />
      </div>
    )
  }

  // ===== 三槽槽位推导（Hydrogen coverTrackItems） =====
  const prevCandidate = history.length > 0 ? history[history.length - 1] : null
  // 右槽候选排除当前曲：首屏拉取（current=首条且池含首条）与 handlePrev
  // 回池都会让 pool[0] === current，若不排除 center/right 槽 key 重复
  const nextCandidate = pool.find((s) => s.songId !== current?.songId) ?? null
  const currentIdKey = current?.songId ?? 'none'
  const slots: CoverSlot[] = [
    prevCandidate
      ? {
          key: `song-${prevCandidate.songId}`,
          role: 'left',
          song: prevCandidate,
          placeholderText: '',
          clickable: true,
        }
      : {
          key: `ph-left-${currentIdKey}`,
          role: 'left',
          song: null,
          placeholderText: '暂无',
          clickable: false,
        },
    current
      ? {
          key: `song-${current.songId}`,
          role: 'center',
          song: current,
          placeholderText: '',
          clickable: true,
        }
      : {
          key: 'ph-center',
          role: 'center',
          song: null,
          placeholderText: loading ? '正在准备' : '点击播放',
          clickable: canControl,
        },
    nextCandidate
      ? {
          key: `song-${nextCandidate.songId}`,
          role: 'right',
          song: nextCandidate,
          placeholderText: '',
          clickable: true,
        }
      : {
          key: `ph-right-${currentIdKey}`,
          role: 'right',
          song: null,
          placeholderText: isPrefetching ? '加载中' : '暂无',
          clickable: false,
        },
  ]

  /** 槽位点击（left → 上一首；center → 播放/暂停；right → 下一首） */
  const handleSlotClick = (slot: CoverSlot) => {
    if (!slot.clickable) return
    if (slot.role === 'left') {
      handlePrev()
      return
    }
    if (slot.role === 'center') {
      handleCoverPlay()
      return
    }
    handleNext()
  }

  const showContent = current != null && !loadFailed
  const showLoading =
    !showContent && (loading || (!loadFailed && current == null))

  return (
    // 手机端：外层留白收窄 + 底距叠加安全区（播放条悬浮让位不变）
    <div className="mx-root miuix-music-page flex min-h-full justify-center px-6 pb-[118px] pt-3 md:px-8 max-md:px-3 max-md:pb-[calc(96px+env(safe-area-inset-bottom))]" data-miuix-music-page="fm">
      <style>{FM_LAYOUT_STYLE}</style>
      <div className="music-fm-card relative w-full max-w-[900px] p-4">
        {/* ===== 标题 + 漫游模式 ===== */}
        <PageBlockHeader title="私人漫游" note="根据你的音乐喜好推荐">
          <button
            type="button"
            disabled={loading}
            onClick={(e) => {
              e.stopPropagation()
              setModePanelOpen((v) => !v)
            }}
            className="music-chip h-9"
            aria-expanded={modePanelOpen}
            title="切换漫游模式"
          >
            <span className="truncate">{modeSummary}</span>
            <ChevronDown
              size={18}
              aria-hidden="true"
              className={cn(
                'shrink-0 transition-transform duration-200',
                modePanelOpen && 'rotate-180'
              )}
            />
          </button>
        </PageBlockHeader>
        {modePanelOpen && (
          <div
            className="music-nav-popup music-fm-modes zen-dropdown-enter absolute right-4 top-[68px] z-[8] w-[min(320px,calc(100%-32px))] p-3"
            role="group"
            aria-label="私人漫游模式"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap gap-2">
              {FM_MODE_OPTIONS.map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  disabled={loading}
                  onClick={() => changeFmMode(mode.value)}
                  className="music-chip h-9"
                  aria-pressed={fmMode === mode.value}
                >
                  {mode.label}
                </button>
              ))}
            </div>
            {fmMode === 'SCENE_RCMD' && (
              <>
                <p className="music-fm-modes-label">场景</p>
                <div className="flex flex-wrap gap-2">
                  {FM_SCENE_SUBMODE_OPTIONS.map((scene) => (
                    <button
                      key={scene.value}
                      type="button"
                      disabled={loading}
                      onClick={() => changeFmSubmode(scene.value)}
                      className="music-chip h-9"
                      aria-pressed={fmSubmode === scene.value}
                    >
                      {scene.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        <div className="relative z-[1] pt-4">
          {/* ===== 加载中（fm-loading） ===== */}
          {showLoading && (
            <div className="flex min-h-[300px] flex-col items-center justify-center text-[var(--md-sys-color-on-surface-variant)]">
              <span
                className="mb-4 block h-10 w-10 animate-spin rounded-full"
                style={{
                  border:
                    '3px solid color-mix(in srgb, var(--md-sys-color-on-surface) 14%, transparent)',
                  borderTopColor: 'var(--md-sys-color-on-surface)',
                }}
                aria-hidden="true"
              />
              <p>正在为你准备音乐...</p>
            </div>
          )}

          {/* ===== 获取失败（fm-empty + 重试） ===== */}
          {loadFailed && (
            <div className="flex min-h-[300px] flex-col items-center justify-center text-[var(--md-sys-color-on-surface-variant)]">
              <svg
                width="60"
                height="60"
                viewBox="0 0 24 24"
                fill="currentColor"
                className="mb-4 opacity-60"
                aria-hidden="true"
              >
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
              </svg>
              <p>无法加载漫游歌曲</p>
              <p className="mt-1 text-xs text-[var(--md-sys-color-error)]">
                请检查网络连接或稍后重试
              </p>
              <button
                type="button"
                onClick={() => {
                  setLoadFailed(false)
                  void fetchPool()
                }}
                className="music-chip mt-4 h-10"
              >
                重试
              </button>
            </div>
          )}

          {/* ===== fm-content：轮播 + 信息 + 操作 ===== */}
          {showContent && (
            <div className="music-fm-content flex flex-col items-center gap-[26px]">
              <div className="flex flex-col items-center gap-[18px]">
                {/* fm-cover-carousel：三槽轮播（FLIP 位移动画；尺寸走
                    zen-fm-track/zen-fm-slot CSS 变量，窄视口断点自动缩卡） */}
                <div className="w-[min(760px,100%)] overflow-hidden">
                  <div className="zen-fm-track relative flex min-h-[262px] max-md:min-h-[184px] items-center justify-center">
                    {slots.map((slot) => {
                      const isCenter = slot.role === 'center'
                      const playingThis =
                        slot.song != null &&
                        currentKey === `ncm:${slot.song.songId}` &&
                        isPlaying
                      return (
                        <div
                          key={slot.key}
                          data-role={slot.role}
                          ref={(el) => {
                            if (el) slotElsRef.current.set(slot.key, el)
                            else slotElsRef.current.delete(slot.key)
                          }}
                          role={slot.clickable ? 'button' : undefined}
                          tabIndex={slot.clickable ? 0 : undefined}
                          onClick={() => handleSlotClick(slot)}
                          onKeyDown={(e) => {
                            if (!slot.clickable) return
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              handleSlotClick(slot)
                            }
                          }}
                          className={cn(
                            'zen-fm-slot relative shrink-0 transition-colors duration-200',
                            slot.clickable && 'cursor-pointer'
                          )}
                          style={{
                            willChange: 'transform, opacity',
                            backfaceVisibility: 'hidden',
                          }}
                          title={
                            slot.song == null
                              ? undefined
                              : isCenter
                                ? playingThis
                                  ? '暂停'
                                  : '播放'
                                : slot.role === 'left'
                                  ? '上一首'
                                  : '下一首'
                          }
                        >
                          {slot.song ? (
                            <>
                              <img
                                src={slot.song.cover}
                                alt={slot.song.name}
                                className="block h-full w-full object-cover"
                                draggable={false}
                                loading="lazy"
                                decoding="async"
                              />
                              {isCenter ? (
                                <span className="music-fm-play pointer-events-none absolute left-1/2 top-1/2 z-10 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center">
                                  {playingThis ? (
                                    <Pause size={30} />
                                  ) : (
                                    <Play size={30} />
                                  )}
                                </span>
                              ) : (
                                null
                              )}
                            </>
                          ) : (
                            <span className="flex h-full w-full items-center justify-center px-2 text-center text-xs text-[var(--md-sys-color-on-surface-variant)]">
                              {slot.placeholderText}
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* fm-info：歌名 / 歌手 / 专辑 */}
                {current && (
                  <div className="text-center">
                    <h2
                      className="m-0 mb-2 break-all text-[21px] font-bold leading-tight text-[var(--md-sys-color-on-surface)]"
                      title={current.name}
                    >
                      {current.name}
                    </h2>
                    <p className="m-0 mb-1 text-sm font-bold text-[var(--md-sys-color-on-surface-variant)]">
                      {current.artist}
                    </p>
                    {current.album && (
                      <p className="m-0 text-xs font-bold text-[var(--md-sys-color-on-surface-variant)] opacity-70">
                        {current.album}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* 观众无权限提示（ZViewer 场景） */}
              {!canControl && (
                <div
                  className="rounded-full px-3 py-1 text-xs"
                  style={{
                    backgroundColor:
                      'color-mix(in srgb, var(--md-sys-color-tertiary) 12%, transparent)',
                    color: 'var(--md-sys-color-tertiary)',
                  }}
                >
                  由房主控制漫游
                </div>
              )}

              {/* 不喜欢 / 上一首 / 下一首 / 喜欢 */}
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  disabled={!canControl || !current}
                  onClick={() => void handleTrash()}
                  className="music-round-button flex h-12 w-12 items-center justify-center"
                  title="不喜欢"
                  aria-label="不喜欢"
                >
                  <Trash2 size={22} />
                </button>
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={handlePrev}
                  className="music-round-button flex h-12 w-12 items-center justify-center"
                  title="上一首"
                  aria-label="上一首"
                >
                  <Icon name="skip_previous_f" className="h-6 w-6" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={handleNext}
                  className="music-round-button flex h-12 w-12 items-center justify-center"
                  title="下一首"
                  aria-label="下一首"
                >
                  <Icon name="skip_next_f" className="h-6 w-6" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!canLike}
                  onClick={() => void handleLike()}
                  className="music-round-button flex h-12 w-12 items-center justify-center"
                  title={liked ? '取消喜欢' : '喜欢'}
                  aria-label={liked ? '取消喜欢' : '喜欢'}
                  aria-pressed={liked}
                >
                  <Heart size={22} fill={liked ? 'currentColor' : 'none'} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
