import { useEffect, useRef } from 'react'
import type { RefObject, MutableRefObject } from 'react'
import { useRoomStore } from '@/store/roomStore'
import type { WatchTogetherState, ControlAction } from '../types'
import { SEEK_DEBOUNCE_MS, PLAY_PAUSE_DEBOUNCE_MS } from '../constants'
import { buildStateFromVideo } from '../services'

export interface UseVideoEventBindingsOptions {
  isHostRef: MutableRefObject<boolean>
  videoRef: RefObject<HTMLVideoElement>
  suppressEventsRef: MutableRefObject<boolean>
  setWatchTogether: (state: WatchTogetherState) => void
  sendControl: (action: ControlAction, value?: number) => void
}

export type UseVideoEventBindingsReturn = void

/**
 * 时间轴操作使用轻量控制指令，完整状态由播放源、画质等变更的调用方广播。
 * timeupdate 更新本地进度，观众由服务器心跳校正。
 */
export function useVideoEventBindings({
  isHostRef,
  videoRef,
  suppressEventsRef,
  setWatchTogether,
  sendControl,
}: UseVideoEventBindingsOptions): UseVideoEventBindingsReturn {
  const seekDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const playPauseDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  )

  useEffect(() => {
    const video = videoRef.current
    if (!video || !isHostRef.current) return

    const applyControl = (action: ControlAction, value?: number) => {
      if (suppressEventsRef.current || !isHostRef.current || videoRef.current !== video) return
      const current = useRoomStore.getState().watchTogether
      if (current.isLive === true && (action === 'seek' || action === 'rate')) return
      sendControl(action, value)
      setWatchTogether(buildStateFromVideo(video, current))
    }

    const handlePlay = () => {
      if (suppressEventsRef.current) return
      if (playPauseDebounceRef.current) {
        clearTimeout(playPauseDebounceRef.current)
      }
      playPauseDebounceRef.current = setTimeout(() => {
        applyControl('play')
      }, PLAY_PAUSE_DEBOUNCE_MS)
    }
    const handlePause = () => {
      if (suppressEventsRef.current) return
      if (playPauseDebounceRef.current) {
        clearTimeout(playPauseDebounceRef.current)
      }
      playPauseDebounceRef.current = setTimeout(() => {
        applyControl('pause')
      }, PLAY_PAUSE_DEBOUNCE_MS)
    }
    const handleSeeked = () => {
      if (suppressEventsRef.current) return
      // 直播源没有可对齐的进度：seek 只影响本机缓冲，广播给观众毫无意义
      //（观众收到 seek 会在自己的直播时间轴上跳，副作用只有卡顿）。
      if (useRoomStore.getState().watchTogether.isLive === true) return
      if (seekDebounceRef.current) {
        clearTimeout(seekDebounceRef.current)
      }
      seekDebounceRef.current = setTimeout(() => {
        applyControl('seek', video.currentTime)
      }, SEEK_DEBOUNCE_MS)
    }
    const handleRateChange = () => {
      applyControl('rate', video.playbackRate)
    }
    /**
     * timeupdate 仅更新本地 store 的 currentTime（用于 UI 进度条显示），
     * 不触发广播。观众端进度同步由：
     * - 离散事件（play/pause/seek/rate）即时响应
     * - 定时心跳（useHostHeartbeat 每 5s）周期校正
     * 驱动，避免高频广播导致观众端卡顿。
     */
    const handleTimeUpdate = () => {
      if (suppressEventsRef.current) return
      // 仅更新 store 的 currentTime 字段，不触发广播
      // 使用 partial update 避免 setWatchTogether 触发引用变化导致订阅组件 re-render
      const current = useRoomStore.getState().watchTogether
      // 仅当差异 > 0.1s 才更新，避免无意义的 store 写入
      if (Math.abs(current.currentTime - video.currentTime) > 0.1) {
        setWatchTogether({
          ...current,
          currentTime: video.currentTime,
          isPlaying: !video.paused,
        })
      }
    }

    video.addEventListener('play', handlePlay)
    video.addEventListener('pause', handlePause)
    video.addEventListener('seeked', handleSeeked)
    video.addEventListener('ratechange', handleRateChange)
    video.addEventListener('timeupdate', handleTimeUpdate)

    return () => {
      video.removeEventListener('play', handlePlay)
      video.removeEventListener('pause', handlePause)
      video.removeEventListener('seeked', handleSeeked)
      video.removeEventListener('ratechange', handleRateChange)
      video.removeEventListener('timeupdate', handleTimeUpdate)
      if (seekDebounceRef.current) {
        clearTimeout(seekDebounceRef.current)
      }
      if (playPauseDebounceRef.current) {
        clearTimeout(playPauseDebounceRef.current)
      }
    }
  }, [
    videoRef,
    sendControl,
    setWatchTogether,
    suppressEventsRef,
    isHostRef,
  ])
}
