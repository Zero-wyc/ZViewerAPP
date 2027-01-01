import { usePointerVolumeDrag } from '@/modules/music/hooks/useVolumeSliderDrag'
/**
 * PlayerControlBar —— 一起看播放器底部自定义玻璃拟态控制栏。
 *
 * 职责：
 * - 完全替代 ArtPlayer 原生控制栏（进度条、播放、音量、倍速、全屏等）。
 * - 复用 WatchTogetherCore 的业务回调：播放/暂停、seek、音量、倍速、弹幕、同步、重载、设置、全屏。
 * - 房主端可直接操作；观众端进度条只读并触发申请跳转，倍速下拉禁用。
 * - 竖屏是叠在视频底部的渐变条，低频操作收进“更多”；横屏保持原来的面板样式。
 */
import { forwardRef, useCallback, useEffect, useRef, useState } from 'react'
import {
  Play,
  Pause,
  SkipForward,
  Volume2,
  Volume1,
  VolumeX,
  Settings,
  RotateCcw,
  RotateCw,
  Check,
  MessageSquare,
} from 'lucide-react'
import { Popup, type PopupItem } from '../../../../mobile/miuix/layers'
import type { PlayerSettingsTab } from '../../../../mobile/miuix/room/playerSettings'
import { Icon } from '../../../../mobile/miuix/ui'
import { PlayerDisplayControls } from '../../../../mobile/PlayerDisplayControls'
import { PlayerMoreMenu } from './PlayerMoreMenu'
import { cn, formatDuration } from '@/lib/utils'
import { DanmakuInput } from '@/components/VideoPlayer/parts/DanmakuInput'
import type { WatchTogetherState } from '@/modules/sync-playback/types'
import { formatPlaybackRate, normalizePlaybackRate } from '@/modules/sync-playback/services/playback-rate'
import './PlayerControlBar.css'

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]
const VOLUME_STORAGE_KEY = 'zc-player-volume'

/** Follow actual viewport orientation, matching the native display controls.
 * A wide portrait tablet must keep the portrait toolbar arrangement. */
function useLandscapeControls() {
  const [landscape, setLandscape] = useState(() => window.matchMedia('(orientation: landscape)').matches)
  useEffect(() => {
    const orientation = window.matchMedia('(orientation: landscape)')
    const update = () => setLandscape(orientation.matches)
    update()
    orientation.addEventListener('change', update)
    return () => orientation.removeEventListener('change', update)
  }, [])
  return landscape
}

/** 弹幕开关图标：圆角屏幕内带"弹"字，关闭时叠加斜线。 */
function DanmakuIcon({ off }: { off?: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <text
        x="12"
        y="16.5"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
        fontSize="10"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
      >
        弹
      </text>
      {off && <line x1="5" y1="5" x2="19" y2="19" />}
    </svg>
  )
}

function useVideoCurrentTime(
  videoRef: React.RefObject<HTMLVideoElement>
) {
  const [currentTime, setCurrentTime] = useState(0)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const update = () => setCurrentTime(video.currentTime)
    update()
    video.addEventListener('timeupdate', update)
    video.addEventListener('seeked', update)
    return () => {
      video.removeEventListener('timeupdate', update)
      video.removeEventListener('seeked', update)
    }
  }, [videoRef])

  return currentTime
}

function useVideoVolume(videoRef: React.RefObject<HTMLVideoElement>) {
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const update = () => {
      setVolume(video.volume)
      setMuted(video.muted)
    }
    update()
    video.addEventListener('volumechange', update)
    return () => video.removeEventListener('volumechange', update)
  }, [videoRef])

  return { volume, muted }
}

function useVideoPlaybackRate(
  videoRef: React.RefObject<HTMLVideoElement>
) {
  const [rate, setRate] = useState(1)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const update = () => setRate(video.playbackRate)
    update()
    video.addEventListener('ratechange', update)
    return () => video.removeEventListener('ratechange', update)
  }, [videoRef])

  return rate
}

function useVideoBuffered(
  videoRef: React.RefObject<HTMLVideoElement>,
  duration: number
) {
  const [bufferedEnd, setBufferedEnd] = useState(0)

  useEffect(() => {
    const video = videoRef.current
    if (!video || duration <= 0) return
    const update = () => {
      const buffered = video.buffered
      let end = 0
      for (let i = 0; i < buffered.length; i++) {
        if (buffered.end(i) > end) end = buffered.end(i)
      }
      setBufferedEnd(Math.min(end, duration))
    }
    update()
    video.addEventListener('progress', update)
    video.addEventListener('timeupdate', update)
    video.addEventListener('loadedmetadata', update)
    return () => {
      video.removeEventListener('progress', update)
      video.removeEventListener('timeupdate', update)
      video.removeEventListener('loadedmetadata', update)
    }
  }, [videoRef, duration])

  return duration > 0 ? bufferedEnd / duration : 0
}

function useVideoDuration(
  videoRef: React.RefObject<HTMLVideoElement>,
  storeDuration?: number
) {
  const [duration, setDuration] = useState(() => {
    if (Number.isFinite(storeDuration) && (storeDuration as number) > 0)
      return storeDuration as number
    return 0
  })

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    /** 获取有效时长：优先 storeDuration，其次 serverDuration（HEAD 请求获取），
     *  再次 video.duration（有限时），最后回退到 video.seekable 末尾时间。 */
    const getEffectiveDuration = (): number => {
      // 1. storeDuration（来自后端探测 / 影片记录）
      if (Number.isFinite(storeDuration) && (storeDuration as number) > 0)
        return storeDuration as number
      // 2. video.dataset.serverDuration（转码流场景，由 direct-engine HEAD 请求获取）
      const sd = video.dataset.serverDuration
      if (sd) {
        const d = parseFloat(sd)
        if (Number.isFinite(d) && d > 0) return d
      }
      // 3. video.duration（原生支持的格式）
      if (Number.isFinite(video.duration) && video.duration > 0)
        return video.duration
      // 4. video.seekable 末尾（fragmented MP4 无 moov 时长时的回退）
      if (video.seekable && video.seekable.length > 0) {
        const end = video.seekable.end(video.seekable.length - 1)
        if (Number.isFinite(end) && end > 0) return end
      }
      return 0
    }

    const update = () => setDuration(getEffectiveDuration())
    update()
    video.addEventListener('loadedmetadata', update)
    video.addEventListener('durationchange', update)
    video.addEventListener('progress', update)
    return () => {
      video.removeEventListener('loadedmetadata', update)
      video.removeEventListener('durationchange', update)
      video.removeEventListener('progress', update)
    }
  }, [videoRef, storeDuration])

  return duration
}

interface PlayerControlBarProps {
  isHost: boolean
  videoRef: React.RefObject<HTMLVideoElement>
  watchTogether: WatchTogetherState
  isPlaying: boolean
  onTogglePlayback: () => void
  onNextMovie?: () => void
  nextMovieAvailable?: boolean
  nextMoviePending?: boolean
  isFullscreen?: boolean
  onToggleFullscreen?: () => void
  isWebFullscreen?: boolean
  onToggleWebFullscreen?: () => void
  danmakuEnabled: boolean
  onToggleDanmaku: () => void
  onSendDanmaku: (text: string) => void
  onSync: () => void
  onRateSelect: (rate: number) => void
  onReload: () => void
  settingsOpen: boolean
  onToggleSettings: () => void
  /** 竖屏“更多”菜单直接打开字幕或弹幕设置 */
  onOpenSettings: (tab: PlayerSettingsTab) => void
  settingsButtonRef?: React.Ref<HTMLButtonElement>
  onRequestSeek?: (time: number) => void
  onRequestPause?: () => void
  onRequestPlay?: () => void
  pausePending?: boolean
  playPending?: boolean
  controlBarVisible?: boolean
}

export function PlayerControlBar({
  isHost,
  videoRef,
  watchTogether,
  isPlaying,
  onTogglePlayback,
  onNextMovie,
  nextMovieAvailable = false,
  nextMoviePending = false,
  isFullscreen,
  onToggleFullscreen,
  isWebFullscreen,
  onToggleWebFullscreen,
  danmakuEnabled,
  onToggleDanmaku,
  onSendDanmaku,
  onSync,
  onRateSelect,
  onReload,
  settingsOpen,
  onToggleSettings,
  onOpenSettings,
  settingsButtonRef,
  onRequestSeek,
  onRequestPause,
  onRequestPlay,
  pausePending,
  playPending,
  controlBarVisible = true,
}: PlayerControlBarProps) {
  const landscape = useLandscapeControls()
  const currentTime = useVideoCurrentTime(videoRef)
  const duration = useVideoDuration(videoRef, watchTogether.duration)
  // 直播源：隐藏进度条/时间/倍速。直播没有总时长与可回看区间，
  // 进度条本身既无意义又会诱导用户拖动（拖了只能看缓冲里的几秒）。
  const isLive = watchTogether.isLive === true
  const progress =
    duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0
  const bufferedProgress = useVideoBuffered(videoRef, duration)
  // 服务器端（房主广播的）进度比例，用于显示同步线
  const serverProgress =
    duration > 0 && Number.isFinite(watchTogether.currentTime)
      ? Math.min(1, Math.max(0, watchTogether.currentTime / duration))
      : null

  const canControl = isHost

  // 本地进度与服务器/房主进度的时间差（秒），用于动态调整同步线视觉强度
  const serverTimeDiff =
    Number.isFinite(watchTogether.currentTime) && Number.isFinite(currentTime)
      ? watchTogether.currentTime - currentTime
      : 0
  const absDiffSeconds = Math.abs(serverTimeDiff)

  const { volume, muted } = useVideoVolume(videoRef)
  const playbackRate = useVideoPlaybackRate(videoRef)

  const progressRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)

  const volumeTrackRef = useRef<HTMLDivElement>(null)
  const volumeContainerRef = useRef<HTMLDivElement>(null)
  const [volumeOpen, setVolumeOpen] = useState(false)
  const volumeCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevVolumeRef = useRef(volume || 1)

  const openVolume = useCallback(() => {
    if (volumeCloseTimerRef.current) {
      clearTimeout(volumeCloseTimerRef.current)
      volumeCloseTimerRef.current = null
    }
    setVolumeOpen(true)
  }, [])

  const scheduleCloseVolume = useCallback(() => {
    if (volumeCloseTimerRef.current) clearTimeout(volumeCloseTimerRef.current)
    volumeCloseTimerRef.current = setTimeout(() => {
      setVolumeOpen(false)
      volumeCloseTimerRef.current = null
    }, 200)
  }, [])

  // 点外立即关闭：hover 延迟关闭只覆盖鼠标移出弹窗的场景，
  // 点击控制栏其他按钮/页面空白处应直接收起音量弹层
  useEffect(() => {
    if (!volumeOpen) return
    const handleOutside = (e: PointerEvent) => {
      const el = volumeContainerRef.current
      if (!el || el.contains(e.target as Node)) return
      if (volumeCloseTimerRef.current) {
        clearTimeout(volumeCloseTimerRef.current)
        volumeCloseTimerRef.current = null
      }
      setVolumeOpen(false)
    }
    document.addEventListener('pointerdown', handleOutside, true)
    return () =>
      document.removeEventListener('pointerdown', handleOutside, true)
  }, [volumeOpen])

  const [rateOpen, setRateOpen] = useState(false)
  const rateButtonRef = useRef<HTMLButtonElement>(null)

  // 移动端“更多”菜单：收纳使用频率较低的房间/视频操作
  const [moreOpen, setMoreOpen] = useState(false)
  const [composerOpen, setComposerOpen] = useState(false)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // A portal from the previous orientation must not outlive its hidden trigger.
    setMoreOpen(false)
    setRateOpen(false)
    setComposerOpen(false)
  }, [landscape])
  const fullscreen = isFullscreen || isWebFullscreen
  // 竖屏不全屏时下面就有聊天输入框，发弹幕只在全屏时放进控制栏
  useEffect(() => { if (!fullscreen && !landscape) setComposerOpen(false) }, [fullscreen, landscape])

  // 初始化时从 localStorage 恢复音量
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const saved = localStorage.getItem(VOLUME_STORAGE_KEY)
    if (saved === null) return
    const v = parseFloat(saved)
    if (!Number.isFinite(v)) return
    const clamped = Math.min(1, Math.max(0, v))
    if (video.volume !== clamped) {
      video.volume = clamped
    }
  }, [videoRef])

  // 音量变化时持久化
  useEffect(() => {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(volume))
  }, [volume])

  const computeTimeFromClientX = useCallback(
    (clientX: number): number => {
      const el = progressRef.current
      if (!el || duration <= 0) return 0
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return 0
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
      return ratio * duration
    },
    [duration]
  )

  const handleProgressPointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const video = videoRef.current
      if (!video) return
      if (canControl) {
        setDragging(true)
        const time = computeTimeFromClientX(e.clientX)
        if (Number.isFinite(time)) video.currentTime = time

        const handleMove = (ev: PointerEvent) => {
          const t = computeTimeFromClientX(ev.clientX)
          if (Number.isFinite(t)) video.currentTime = t
        }
        const handleUp = () => {
          setDragging(false)
          window.removeEventListener('pointermove', handleMove)
          window.removeEventListener('pointerup', handleUp)
        }
        window.addEventListener('pointermove', handleMove)
        window.addEventListener('pointerup', handleUp)
      } else {
        const handleUp = (ev: PointerEvent) => {
          window.removeEventListener('pointerup', handleUp)
          if (!onRequestSeek) return
          // 允许轻微拖拽，最终以 pointerup 位置计算
          const t = computeTimeFromClientX(ev.clientX)
          if (Number.isFinite(t)) onRequestSeek(t)
        }
        window.addEventListener('pointerup', handleUp)
      }
    },
    [canControl, videoRef, computeTimeFromClientX, onRequestSeek]
  )

  const handlePlayPauseClick = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (canControl) {
      onTogglePlayback()
    } else {
      if (isPlaying) {
        onRequestPause?.()
      } else {
        onRequestPlay?.()
      }
    }
  }, [canControl, videoRef, isPlaying, onTogglePlayback, onRequestPause, onRequestPlay])

  const handleVolumePointer = useCallback(
    (clientY: number) => {
      const video = videoRef.current
      if (!video) return
      const el = volumeTrackRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const ratio = Math.min(
        1,
        Math.max(0, (rect.bottom - clientY) / rect.height)
      )
      const v = ratio
      video.muted = v === 0
      video.volume = v
    },
    [videoRef]
  )

  const volumeCompute = useCallback((event: PointerEvent | React.PointerEvent) => handleVolumePointer(event.clientY), [handleVolumePointer])
  const { handleVolumePointerDown } = usePointerVolumeDrag(volumeCompute)
  useEffect(() => () => { if (volumeCloseTimerRef.current) clearTimeout(volumeCloseTimerRef.current) }, [])

  const toggleMute = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.muted) {
      video.muted = false
      if (video.volume === 0) {
        video.volume = prevVolumeRef.current || 0.5
      }
    } else {
      prevVolumeRef.current = video.volume
      video.muted = true
    }
  }, [videoRef])

  // React Compiler 推断依赖与手动指定不一致，但 videoRef 为稳定 ref，无需重创建。
  /* eslint-disable react-hooks/preserve-manual-memoization */
  const handleRateSelect = useCallback(
    (rate: number) => {
      if (!canControl || isLive || !videoRef.current) return
      const selected = normalizePlaybackRate(rate)
      videoRef.current.playbackRate = selected
      onRateSelect(selected)
      setRateOpen(false)
    },
    [canControl, isLive, videoRef, onRateSelect]
  )
  /* eslint-enable react-hooks/preserve-manual-memoization */

  const VolumeIcon =
    muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const keepControlsVisible = moreOpen || rateOpen || composerOpen
  const rateOptions = RATES.map((rate) => {
    const active = Math.abs(playbackRate - rate) < 0.01
    return (
      <button
        key={rate}
        type="button"
        aria-label={`${rate}倍速`}
        aria-pressed={active}
        onClick={() => handleRateSelect(rate)}
        className={cn(
          'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors',
          'player-playback-rate-option gap-3',
          active
            ? 'bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]'
            : 'text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-highest)]'
        )}
      >
        <span>{rate}x</span>
        {active && <Check size={14} />}
      </button>
    )
  })
  const moreItems: PopupItem[] = [
    { key: 'mute', title: muted || volume === 0 ? '取消静音' : '静音', onSelect: toggleMute },
    ...(isHost && !isLive ? [{ key: 'sync', title: '同步进度', onSelect: onSync }] : []),
    { key: 'reload', title: '重新加载视频', onSelect: onReload },
    ...(fullscreen ? [{ key: 'send', title: composerOpen ? '收起弹幕输入' : '发送弹幕', onSelect: () => setComposerOpen(value => !value) }] : []),
    { key: 'danmaku', title: '弹幕显示设置', onSelect: () => onOpenSettings('danmaku') },
    { key: 'subtitle', title: '字幕', onSelect: () => onOpenSettings('subtitle') },
    // 播放信息由视频的右键（长按）菜单打开，这里触发同一个入口
    { key: 'info', title: '播放信息', onSelect: () => videoRef.current?.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true })) },
  ]

  return (
    <div
      data-landscape={landscape}
      className={cn(
        'player-controlbar absolute bottom-0 left-0 right-0 z-[80]', landscape && 'p-2 md:p-3',
        !controlBarVisible && !keepControlsVisible && 'pointer-events-none'
      )}
    >
      <div
        className={cn(
          landscape
            ? 'glass-strong flex flex-col gap-1.5 md:gap-2 rounded-lg border border-[var(--glass-border)] p-1.5 md:p-2 shadow-lg'
            : 'rm-ctl',
          controlBarVisible || keepControlsVisible ? 'zart-controlbar-enter' : 'zart-controlbar-exit'
        )}
      >
        {!isLive && <span className="rm-ctl-time rm-ctl-time-narrow mx-tnum" aria-hidden="true">
          {`${formatDuration(currentTime)} / ${formatDuration(duration)}`}
        </span>}
        {/* 进度条：轨道 + 缓冲 + 已播放 + 服务器同步线（直播源不渲染） */}
        {!isLive && (
          <div
            ref={progressRef}
            role="slider"
            aria-label={
              canControl
                ? '播放进度'
                : '播放进度（仅房主可拖动）'
            }
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={currentTime}
            aria-disabled={!canControl}
            className={cn(
              'player-seek group relative h-1.5 md:h-2 w-full cursor-pointer overflow-visible rounded-full transition-all',
              canControl && 'hover:h-2 md:hover:h-2.5'
            )}
            style={{ backgroundColor: 'rgba(128, 128, 128, 0.4)' }}
            onPointerDown={handleProgressPointerDown}
          >
            {/* 缓冲进度 */}
            <div
              className="absolute top-0 h-full rounded-full transition-[width] duration-150"
              style={{
                width: `${bufferedProgress * 100}%`,
                backgroundColor: 'rgba(255, 255, 255, 0.35)',
              }}
            />
            {/* 已播放进度 */}
            <div
              className="player-seek-played absolute top-0 h-full rounded-full bg-[var(--md-sys-color-primary)] transition-[width] duration-100"
              style={{ width: `${progress * 100}%` }}
            />
            {/* 服务器/房主进度同步线：始终显示，差异越大越明显，带平滑位移动画 */}
            {serverProgress !== null && duration > 0 && (
              <div
                className="pointer-events-none absolute top-1/2 z-10 flex -translate-y-1/2 flex-col items-center transition-all duration-150 ease-linear"
                style={{
                  left: `${serverProgress * 100}%`,
                  opacity: Math.min(1, Math.max(0.35, absDiffSeconds / 3)),
                }}
                title={`${canControl ? '服务器进度' : '房主进度'}: ${formatDuration(watchTogether.currentTime)}${
                  absDiffSeconds > 0.5
                    ? ` (${serverTimeDiff > 0 ? '落后' : '超前'} ${formatDuration(absDiffSeconds)})`
                    : ''
                }`}
              >
                <div
                  className="h-3.5 w-[3px] rounded-full shadow-[0_0_6px_rgba(0,0,0,0.5)]"
                  style={{
                    backgroundColor:
                      absDiffSeconds > 3
                        ? 'var(--md-sys-color-error)'
                        : 'var(--md-sys-color-tertiary)',
                  }}
                />
                <div
                  className="absolute -top-0.5 h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor:
                      absDiffSeconds > 3
                        ? 'var(--md-sys-color-error)'
                        : 'var(--md-sys-color-tertiary)',
                  }}
                />
              </div>
            )}
            {/* 拖动/悬停指示器（缩小尺寸） */}
            <div
              className={cn(
                'player-seek-knob absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-2 border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-on-primary)] shadow transition-opacity duration-150',
                dragging || canControl
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100'
              )}
              style={{ left: `calc(${progress * 100}% - 5px)` }}
            />
          </div>
        )}

        {!landscape && <>
          {composerOpen && <div className="rm-ctl-composer"><DanmakuInput onSend={onSendDanmaku} placeholder="发弹幕" /></div>}
          <div className="rm-ctl-row">
            <ControlButton
              label={
                canControl
                  ? isPlaying
                    ? '暂停'
                    : '播放'
                  : isPlaying
                    ? '申请暂停'
                    : '申请继续播放'
              }
              disabled={!canControl && (isPlaying ? pausePending : playPending)}
              onClick={handlePlayPauseClick}
            >
              <Icon name={isPlaying ? 'pause_f' : 'play_arrow_f'} />
            </ControlButton>
            {onNextMovie && <ControlButton label="下一个影片" disabled={!nextMovieAvailable || nextMoviePending} onClick={onNextMovie}><Icon name="skip_next_f" /></ControlButton>}
            <span className="rm-ctl-time rm-ctl-time-inline mx-tnum">
              {isLive ? <><b>直播</b>{watchTogether.duration > 0 && formatDuration(currentTime)}</> : `${formatDuration(currentTime)} / ${formatDuration(duration)}`}
            </span>
            <ControlButton label={danmakuEnabled ? '关闭弹幕' : '开启弹幕'} onClick={onToggleDanmaku}><Icon name={danmakuEnabled ? 'comment_f' : 'comments_disabled_f'} /></ControlButton>
            {!isLive && <ControlButton ref={rateButtonRef} label="播放倍速" disabled={!canControl} expanded={rateOpen} onClick={() => setRateOpen(true)}>
              <span className="rm-ctl-rate mx-tnum">{formatPlaybackRate(playbackRate)}x</span>
            </ControlButton>}
            <ControlButton ref={moreButtonRef} label="更多" expanded={moreOpen} onClick={() => setMoreOpen(true)}><Icon name="more_vert" /></ControlButton>
            <PlayerDisplayControls fullscreen={fullscreen} videoRef={videoRef} onFullscreen={onToggleWebFullscreen ?? onToggleFullscreen} />
          </div>
          <Popup open={rateOpen && canControl} anchor={rateButtonRef} onClose={() => setRateOpen(false)}
            items={RATES.map(rate => ({ key: String(rate), title: `${rate}x`, checked: Math.abs(playbackRate - rate) < 0.01, onSelect: () => handleRateSelect(rate) }))} />
          <Popup open={moreOpen} anchor={moreButtonRef} items={moreItems} onClose={() => setMoreOpen(false)} />
        </>}

        {landscape && <>
        {/* 移动端弹幕输入行：放在进度条与按钮行之间，避免与按钮竞争空间 */}
        <div className={`player-mobile-composer ${composerOpen ? 'is-open' : ''} items-center gap-1 md:hidden`}>
          <DanmakuInput onSend={onSendDanmaku} placeholder="发弹幕" />
        </div>

        {/* 控制按钮行 */}
        <div
          className="player-controls-row flex items-center gap-1 md:gap-1.5"
        >
          {/* 播放 / 暂停 */}
          <ControlButton
            label={
              canControl
                ? isPlaying
                  ? '暂停'
                  : '播放'
                : isPlaying
                  ? '申请暂停'
                  : '申请继续播放'
            }
            disabled={!canControl && (isPlaying ? pausePending : playPending)}
            onClick={handlePlayPauseClick}
          >
            {isPlaying ? <Pause size={18} /> : <Play size={18} />}
          </ControlButton>
          {onNextMovie && (
            <ControlButton
              label="下一个影片"
              disabled={!nextMovieAvailable || nextMoviePending}
              onClick={onNextMovie}
            >
              <SkipForward size={18} fill="currentColor" strokeWidth={1.5} />
            </ControlButton>
          )}

          {/* 时间：直播源显示 LIVE 徽标（无总时长可展示） */}
          {isLive ? (
            <div className="flex items-center gap-1 select-none px-0.5 md:px-1">
              <span className="flex items-center gap-1 rounded-full bg-[var(--md-sys-color-error)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--md-sys-color-on-error)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--md-sys-color-on-error)]" />
                {'直播'}
              </span>
              {watchTogether.duration > 0 && (
                <span className="player-clock text-[10px] opacity-70 md:text-xs">
                  {formatDuration(currentTime)}
                </span>
              )}
            </div>
          ) : (
            <div className="player-clock select-none px-0.5 md:px-1 text-[10px] md:text-xs font-medium tabular-nums text-[var(--md-sys-color-on-surface)]">
              <span>{formatDuration(currentTime)}</span>
              <span className="mx-0.5 opacity-60">/</span>
              <span className="opacity-80">{formatDuration(duration)}</span>
            </div>
          )}

          {/* 弹幕开关：开启时不显示底色，通过图标是否带斜线区分状态 */}
          <ControlButton
            label={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
            onClick={onToggleDanmaku}
          >
            <DanmakuIcon off={!danmakuEnabled} />
          </ControlButton>

          <ControlButton
            label={composerOpen ? '收起弹幕输入' : '发送弹幕'}
            active={composerOpen}
            expanded={composerOpen}
            onClick={() => setComposerOpen(value => !value)}
          >
            <MessageSquare size={18} />
          </ControlButton>

          {/* 弹幕输入框（桌面端显示） */}
          <div className="player-desktop-composer ml-auto hidden min-w-0 flex-1 items-center gap-1 md:flex md:max-w-[640px]">
            <DanmakuInput onSend={onSendDanmaku} placeholder="发个友善的弹幕" />
          </div>

          {/* 倍速 */}
          {!isLive && (
          <div className="player-secondary relative">
            <ControlButton
              ref={rateButtonRef}
              label="播放倍速"
              disabled={!canControl}
              active={rateOpen || Math.abs(playbackRate - 1) >= 0.01}
              expanded={rateOpen}
              onClick={() => canControl && setRateOpen((v) => !v)}
            >
              <span className="min-w-[4ch] whitespace-nowrap text-xs font-semibold tabular-nums">
                {formatPlaybackRate(playbackRate)}x
              </span>
            </ControlButton>
            {rateOpen && canControl && (
              <PlayerMoreMenu anchor={rateButtonRef} onClose={() => setRateOpen(false)}
                placement="above" label="播放倍速" width={128} themed>
                {rateOptions}
              </PlayerMoreMenu>
            )}
          </div>
          )}

          {/* 音量：容器包含按钮和弹窗，使用延迟关闭避免移动鼠标到弹窗时隐藏；
              点外立即关闭见 volumeContainerRef 的 document pointerdown 捕获 */}
          <div
            ref={volumeContainerRef}
            className="relative flex items-center"
            onMouseEnter={openVolume}
            onMouseLeave={scheduleCloseVolume}
          >
            <ControlButton
              label={muted || volume === 0 ? '取消静音' : '静音'}
              onClick={toggleMute}
            >
              <VolumeIcon size={18} />
            </ControlButton>
            {volumeOpen && (
              <div
                className="glass absolute bottom-full left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-2 rounded-xl p-2 pb-3 pt-4 shadow-lg"
                onMouseEnter={openVolume}
                onMouseLeave={scheduleCloseVolume}
              >
                <span className="w-5 text-center text-[11px] font-medium text-[var(--md-sys-color-on-surface)]">
                  {Math.round((muted ? 0 : volume) * 100)}
                </span>
                <div
                  ref={volumeTrackRef}
                  className="touch-slider relative h-24 w-1.5 cursor-pointer rounded-full bg-[var(--md-sys-color-on-surface)]/20"
                  onPointerDown={handleVolumePointerDown}
                >
                  <div
                    className="absolute bottom-0 left-0 right-0 rounded-full bg-[var(--md-sys-color-primary)]"
                    style={{ height: `${(muted ? 0 : volume) * 100}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 房主专属：同步进度（桌面端直接显示） */}
          {isHost && !isLive && (
            <div className="player-secondary hidden md:block">
              <ControlButton label="同步进度" onClick={onSync}>
                <RotateCcw size={18} />
              </ControlButton>
            </div>
          )}

          {/* 重载视频：桌面端直接显示 */}
          <div className="player-secondary hidden md:block">
            <ControlButton label="重载视频" onClick={onReload}>
              <RotateCw size={18} />
            </ControlButton>
          </div>

          {/* 设置 */}
          <ControlButton
            ref={settingsButtonRef}
            label="设置"
            active={settingsOpen}
            onClick={onToggleSettings}
          >
            <Settings size={18} />
          </ControlButton>

          <PlayerDisplayControls fullscreen={fullscreen} videoRef={videoRef}
            onFullscreen={onToggleWebFullscreen ?? onToggleFullscreen} />
        </div>
        </>}
      </div>
    </div>
  )
}

interface ControlButtonProps {
  label: string
  active?: boolean
  expanded?: boolean
  disabled?: boolean
  onClick?: () => void
  children: React.ReactNode
}

const ControlButton = forwardRef<HTMLButtonElement, ControlButtonProps>(
  function ControlButton({ label, active, expanded, disabled, onClick, children }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        aria-expanded={expanded}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation()
          onClick?.()
        }}
        className={cn(
          'player-tool flex shrink-0 items-center justify-center rounded-lg text-[var(--md-sys-color-on-surface)] outline-none',
          'transition-all duration-200',
          'hover:bg-[var(--md-sys-color-surface-container-highest)]',
          'focus-visible:ring-2 focus-visible:ring-[var(--md-sys-color-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--md-sys-color-surface)]',
          'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
          active &&
            'bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]'
        )}
      >
        {children}
      </button>
    )
  }
)

export { ControlButton }
