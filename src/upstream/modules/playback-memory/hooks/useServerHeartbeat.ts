import { useEffect, useRef } from 'react'
import type { RefObject, MutableRefObject } from 'react'
import { useSocket } from '@/hooks/useSocket'
import { useRoomStore } from '@/store/roomStore'
import { message } from '@/components/ui/message'
import { SOCKET_EVENT, CHECK_STATUS_INTERVAL_MS } from '@/modules/sync-playback/constants'
import type { WatchTogetherState, SyncHeartbeatPayload } from '@/modules/sync-playback/types'
import { CATCH_UP_MAX_RATE, executeSeek, getAdaptiveSeekThreshold, shouldSoftSync } from '@/modules/sync-playback/services'
import type { SeekToResult } from '@/modules/sync-playback/services'
import { safePlay } from '@/modules/sync-playback/safePlay'
import { ensureLivePlaying } from '@/modules/sync-playback/live-start'
import { createAckGuard } from '@/modules/sync-playback/ackGuard'
import type { CheckStatusAckData } from '../types'

export interface UseServerHeartbeatOptions {
  roomId: string
  isHostRef: MutableRefObject<boolean>
  videoRef: RefObject<HTMLVideoElement>
  suppressEventsRef: MutableRefObject<boolean>
  setWatchTogether: (state: WatchTogetherState) => void
  watchTogether: WatchTogetherState
  seekTo: (video: HTMLVideoElement, time: number) => Promise<SeekToResult>
  reloadVideo: (video: HTMLVideoElement) => Promise<void>
}
export type UseServerHeartbeatReturn = void

/** A single correction path: v4.5.9 server authority, bounded v4.5.3 host fallback. */
export function useServerHeartbeat(options: UseServerHeartbeatOptions): void {
  const { socket } = useSocket()
  const latest = useRef(options)
  latest.current = options
  const { roomId, isHostRef, watchTogether } = options
  useEffect(() => {
    if (!socket) return
    let disposed = false
    let serverAuthority = false
    let disconnectedUntil = 0
    let catchUp = false
    const lock = { current: false }
    let baseRate = 1
    const identity = () => `${useRoomStore.getState().currentMovieId}|${useRoomStore.getState().watchTogether.sourceUrl}`
    let media = identity()
    let stall = { time: -1, advancedAt: Date.now(), reloadedAt: 0 }
    const guard = createAckGuard(identity)
    const online = (value?: boolean, hostless = false) => {
      if (typeof value !== 'boolean') return
      // v4.5.9 caches hostOnline for 5s. A fresh disconnect outranks that cached true.
      if (value && Date.now() < disconnectedUntil) return
      const store = useRoomStore.getState()
      if (store.hostOffline === !value) return
      if (!value && !isHostRef.current) {
        message.info(hostless ? '房主已离开，正在跟随服务器进度播放' : '房主暂时离线，正在跟随服务器进度播放')
      }
      store.setHostOffline(!value)
    }
    const apply = (state: WatchTogetherState) => {
      const o = latest.current
      const video = o.videoRef.current
      const store = useRoomStore.getState()
      if (disposed || o.suppressEventsRef.current || !video || !video.currentSrc) return
      // Source attachment belongs to the state channel; never resurrect a delayed old source.
      if (state.sourceUrl !== store.watchTogether.sourceUrl) return
      if (!Number.isFinite(state.currentTime) || state.currentTime < 0) return
      // The host also samples the server clock, but must not echo small timing jitter or interrupt a local seek.
      const isHost = isHostRef.current
      if (isHost && (video.seeking || video.readyState < 3 || lock.current ||
        state.isLive || Math.abs(state.currentTime - video.currentTime) <= 2)) return
      if (media !== identity()) {
        media = identity(); guard.cancel(); catchUp = false
        stall = { time: -1, advancedAt: Date.now(), reloadedAt: 0 }
      }
      // A delayed heartbeat or check-status ack must not undo the host's latest rate selection.
      baseRate = isHost ? video.playbackRate : (state.playbackRate > 0 ? state.playbackRate : 1)
      o.suppressEventsRef.current = true
      try {
        // 直播首帧未就绪时 play() 会被拒，交给兜底等 canplay 再起播（服务端 v5.4.4）
        if (state.isPlaying && video.paused) {
          if (state.isLive === true) ensureLivePlaying(video)
          else void safePlay(video)
        }
        else if (!state.isPlaying && !video.paused) video.pause()
        if (state.isLive === true) { catchUp = false; video.playbackRate = 1; return }
        const delta = state.currentTime - video.currentTime
        catchUp = !isHost && state.isPlaying && (delta < 0 || baseRate < CATCH_UP_MAX_RATE) &&
          shouldSoftSync(video.currentTime, state.currentTime, baseRate)
        if (!isHost) {
          let rate = baseRate
          if (catchUp) {
            rate = delta > 0 ? Math.min(CATCH_UP_MAX_RATE, baseRate * 1.05) : Math.max(0.1, baseRate * 0.95)
          }
          if (video.playbackRate !== rate) video.playbackRate = rate
        }
        if (!catchUp && Math.abs(delta) > getAdaptiveSeekThreshold(baseRate) && !lock.current && !video.seeking) {
          const session = identity()
          void executeSeek({ video, targetTime: state.currentTime, state,
            seekTo: (v, t) => !disposed && identity() === session ? latest.current.seekTo(v, t) : Promise.resolve({ success: false }),
            suppressEventsRef: o.suppressEventsRef, isReloadingRef: lock,
            onSeekFailed: async v => { if (!disposed && identity() === session) await latest.current.reloadVideo(v) },
          }).then(done => {
            if (!done && !disposed && session === identity() && video === latest.current.videoRef.current) video.currentTime = state.currentTime
          }).catch(() => {})
        }
      } finally { o.suppressEventsRef.current = false }
      const now = Date.now()
      if (!state.isPlaying || video.seeking || lock.current || Math.abs(video.currentTime - stall.time) > 0.05) {
        stall.time = video.currentTime; stall.advancedAt = now
      } else if (now - stall.advancedAt > 15000 && now - stall.reloadedAt > 30000) {
        stall.advancedAt = now; stall.reloadedAt = now
        void o.reloadVideo(video).catch(() => {})
      }
    }
    const heartbeat = (payload: SyncHeartbeatPayload) => {
      if (payload.roomId && payload.roomId !== roomId) return
      if (payload.source === 'server' && payload.state) {
        if (typeof payload.hostOnline === 'boolean') serverAuthority = true
        online(payload.hostOnline, payload.hostless)
        apply(payload.state)
      } else if (payload.source === 'host') {
        if (isHostRef.current || serverAuthority) return
        disconnectedUntil = 0
        online(true)
        if (payload.suppressed) return
        apply({ ...useRoomStore.getState().watchTogether, currentTime: payload.currentTime ?? 0,
          isPlaying: !!payload.isPlaying, playbackRate: payload.playbackRate ?? 1 })
      }
    }
    const offline = () => { disconnectedUntil = Date.now() + 6000; online(false) }
    const ready = () => { disconnectedUntil = 0; online(true) }
    const reconnect = () => { serverAuthority = false; guard.cancel() }
    socket.on(SOCKET_EVENT.SYNC_HEARTBEAT, heartbeat)
    socket.on(SOCKET_EVENT.HOST_DISCONNECTED, offline)
    socket.on('sharer-ready', ready)
    socket.on('connect', reconnect)
    const timer = setInterval(() => {
      const { videoRef, suppressEventsRef } = latest.current
      const video = videoRef.current
      if (!video?.currentSrc || video.readyState < 1 || video.seeking || lock.current || suppressEventsRef.current) return
      const ack = guard.begin<{success: boolean; data?: CheckStatusAckData}>(res => {
        if (res?.success && res.data?.needsSync && res.data.state) apply(res.data.state)
      })
      if (ack) socket.emit(SOCKET_EVENT.CHECK_STATUS, { roomId, currentTime: video.currentTime,
        isPlaying: !video.paused, playbackRate: isHostRef.current ? video.playbackRate : baseRate, clientTs: Date.now() }, ack)
    }, CHECK_STATUS_INTERVAL_MS)
    return () => {
      disposed = true; guard.dispose(); clearInterval(timer)
      socket.off(SOCKET_EVENT.SYNC_HEARTBEAT, heartbeat)
      socket.off(SOCKET_EVENT.HOST_DISCONNECTED, offline)
      socket.off('sharer-ready', ready); socket.off('connect', reconnect)
      const video = latest.current.videoRef.current
      if (catchUp && video && !isHostRef.current) video.playbackRate = baseRate
    }
  }, [socket, roomId, isHostRef, watchTogether.sourceUrl])
}
