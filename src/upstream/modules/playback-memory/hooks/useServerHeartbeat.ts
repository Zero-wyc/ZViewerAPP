import { useEffect, useRef } from 'react'
import type { RefObject, MutableRefObject } from 'react'
import { useSocket } from '@/hooks/useSocket'
import { useRoomStore } from '@/store/roomStore'
import { message } from '@/components/ui/message'
import { SOCKET_EVENT, CHECK_STATUS_INTERVAL_MS, HEARTBEAT_INTERVAL_MS } from '@/modules/sync-playback/constants'
import type { WatchTogetherState, SyncHeartbeatPayload, StatePayload, ControlPayload } from '@/modules/sync-playback/types'
import { CATCH_UP_MAX_RATE, executeSeek, getAdaptiveSeekThreshold, shouldSoftSync } from '@/modules/sync-playback/services'
import { normalizePlaybackRate } from '@/modules/sync-playback/services/playback-rate'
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

type ServerSample = WatchTogetherState & { updatedAt?: number; currentMovieId?: number }
const CATCH_UP_TIMEOUT_MS = 6000
const CONTROL_GRACE_MS = 6000
type RecentControls = {
  session: string
  until: number
  rate?: number
  isPlaying?: boolean
  seek?: { position: number; at: number }
}

/** Only viewers follow the server clock. Older servers relay the host's clock instead. */
export function useServerHeartbeat(options: UseServerHeartbeatOptions): void {
  const { socket } = useSocket()
  const latest = useRef(options)
  const authority = useRef<{ socket: typeof socket; roomId: string } | null>(null)
  latest.current = options
  const { roomId, isHostRef, watchTogether } = options
  useEffect(() => {
    if (!socket) return
    let disposed = false
    let disconnectedUntil = 0
    const lock = { current: false }
    const identity = () => {
      const room = useRoomStore.getState()
      return `${room.roomSessionRevision}|${room.currentMovieId}|${room.watchTogether.sourceUrl}`
    }
    let media = identity()
    let lastUpdatedAt = 0
    let selection: RecentControls | undefined
    let stall = { source: '', time: -1, advancedAt: Date.now(), reloadedAt: -Infinity }
    const guard = createAckGuard(identity)
    let catchUp: { video: HTMLVideoElement; session: string; base: number; rate: number; timer: ReturnType<typeof setTimeout> } | undefined
    const stopCatchUp = (restore = true) => {
      const pending = catchUp
      if (!pending) return
      clearTimeout(pending.timer)
      catchUp = undefined
      // A later rate control or a replacement player owns its own speed.
      if (restore && !isHostRef.current && pending.session === identity() &&
        pending.video === latest.current.videoRef.current && pending.video.playbackRate === pending.rate) {
        pending.video.playbackRate = pending.base
      }
    }
    const resetSync = () => { guard.cancel(); stopCatchUp(); selection = undefined }
    // A host can recover a stalled local decoder without adopting the server's timeline.
    const watchProgress = () => {
      const o = latest.current
      const video = o.videoRef.current
      const room = useRoomStore.getState()
      const now = Date.now()
      const source = identity()
      if (stall.source !== source) {
        stall = { source, time: -1, advancedAt: now, reloadedAt: -Infinity }
      }
      if (!video?.currentSrc || !video.isConnected || video.paused || video.ended || video.seeking ||
        room.roomId !== roomId || !watchTogether.sourceUrl || watchTogether.sourceUrl !== room.watchTogether.sourceUrl ||
        room.watchTogether.isLive || lock.current || o.suppressEventsRef.current ||
        Math.abs(video.currentTime - stall.time) > 0.05) {
        stall.time = video?.currentTime ?? -1
        stall.advancedAt = now
      } else if (now - stall.advancedAt >= 15000 && now - stall.reloadedAt >= 30000) {
        stall.advancedAt = now
        stall.reloadedAt = now
        void o.reloadVideo(video).catch(() => {})
      }
    }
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
    const apply = (state: ServerSample) => {
      const o = latest.current
      const video = o.videoRef.current
      const store = useRoomStore.getState()
      if (disposed || isHostRef.current || socket.connected === false || store.roomId !== roomId) return
      // Source attachment belongs to the state channel; never resurrect a delayed old source.
      if (state.sourceUrl !== store.watchTogether.sourceUrl) return
      if (!state.isPreview && state.currentMovieId != null && store.currentMovieId != null &&
        state.currentMovieId !== store.currentMovieId) return
      if (!Number.isFinite(state.currentTime) || state.currentTime < 0) return
      if (media !== identity()) {
        media = identity(); lastUpdatedAt = 0
        guard.cancel(); stopCatchUp()
      }
      const rateSample = normalizePlaybackRate(state.playbackRate)
      const baseRate = !state.isLive && Number.isFinite(rateSample) && rateSample > 0 ? rateSample : 1
      // Older samples can arrive after a control but before the new timeline's first heartbeat.
      if (selection && (selection.session !== media || Date.now() >= selection.until)) selection = undefined
      if (selection?.rate != null && selection.rate !== baseRate) return
      if (selection?.isPlaying != null && selection.isPlaying !== state.isPlaying) return
      if (selection?.seek) {
        const elapsed = state.isPlaying ? (Date.now() - selection.seek.at) / 1000 : 0
        const expected = selection.seek.position + elapsed * baseRate
        if (Math.abs(state.currentTime - expected) > getAdaptiveSeekThreshold(baseRate)) return
      }
      const anchor = (store.watchTogether as ServerSample).updatedAt ?? 0
      if (state.updatedAt != null) {
        if (state.updatedAt < Math.max(anchor, lastUpdatedAt)) return
        lastUpdatedAt = state.updatedAt
      }
      guard.cancel()
      if (o.suppressEventsRef.current || !video?.currentSrc) return
      stopCatchUp(false)
      if (baseRate !== store.watchTogether.playbackRate) {
        o.setWatchTogether?.({ ...store.watchTogether, playbackRate: baseRate })
      }
      o.suppressEventsRef.current = true
      try {
        // 直播首帧未就绪时 play() 会被拒，交给兜底等 canplay 再起播（服务端 v5.4.4）
        if (state.isPlaying && video.paused) {
          if (state.isLive === true) ensureLivePlaying(video)
          else void safePlay(video)
        }
        else if (!state.isPlaying && !video.paused) video.pause()
        if (state.isLive === true) { video.playbackRate = 1; return }
        const delta = state.currentTime - video.currentTime
        const lagging = state.isPlaying && shouldSoftSync(video.currentTime, state.currentTime, baseRate)
        const rate = lagging ? normalizePlaybackRate(Math.min(CATCH_UP_MAX_RATE, baseRate * 1.05)) : baseRate
        if (video.playbackRate !== rate) video.playbackRate = rate
        if (lagging) {
          catchUp = { video, session: media, base: baseRate, rate, timer: setTimeout(stopCatchUp, CATCH_UP_TIMEOUT_MS) }
        }
        if (!lagging && Math.abs(delta) > getAdaptiveSeekThreshold(baseRate) && !lock.current && !video.seeking) {
          const session = identity()
          const current = () => !disposed && !isHostRef.current && session === identity() && video === latest.current.videoRef.current
          void executeSeek({ video, targetTime: state.currentTime, state,
            seekTo: async (v, t) => {
              const result = current() && await latest.current.seekTo(v, t)
              // The seek service falls back to currentTime on failure, even after a source switch.
              return result && current() ? result : { success: true }
            },
            suppressEventsRef: o.suppressEventsRef, isReloadingRef: lock,
            onSeekFailed: async v => { if (current()) await latest.current.reloadVideo(v) },
          }).then(done => {
            if (!done && current()) video.currentTime = state.currentTime
          }).catch(() => {})
        }
      } finally { o.suppressEventsRef.current = false }
    }
    const heartbeat = (payload: SyncHeartbeatPayload) => {
      if (isHostRef.current || socket.connected === false) return
      if (payload.roomId && payload.roomId !== roomId) return
      if (payload.source === 'server' && payload.state) {
        if (typeof payload.hostOnline === 'boolean') authority.current = { socket, roomId }
        online(payload.hostOnline, payload.hostless)
        apply(payload.state)
      } else if (payload.source === 'host') {
        if (authority.current?.socket === socket && authority.current.roomId === roomId) return
        disconnectedUntil = 0
        online(true)
        if (payload.suppressed || typeof payload.currentTime !== 'number') return
        apply({ ...useRoomStore.getState().watchTogether, currentTime: payload.currentTime,
          isPlaying: !!payload.isPlaying, playbackRate: payload.playbackRate ?? 1 })
      }
    }
    const offline = () => { resetSync(); disconnectedUntil = Date.now() + 6000; online(false) }
    const ready = () => { disconnectedUntil = 0; online(true) }
    const control = (payload: ControlPayload) => {
      guard.cancel()
      if (isHostRef.current || useRoomStore.getState().watchTogether.isLive) return
      const now = Date.now(), session = identity()
      if (session === media && typeof payload.serverTs === 'number' && Number.isFinite(payload.serverTs)) {
        lastUpdatedAt = Math.max(lastUpdatedAt, payload.serverTs)
      }
      if (selection?.session !== session || now >= selection.until) selection = { session, until: now }
      selection.until = now + CONTROL_GRACE_MS
      if (payload.action === 'rate' && typeof payload.value === 'number' && Number.isFinite(payload.value) && payload.value > 0) {
        selection.rate = normalizePlaybackRate(payload.value)
        stopCatchUp(false)
        return
      }
      if (payload.action === 'seek' && typeof payload.value === 'number' && Number.isFinite(payload.value)) {
        selection.seek = { position: payload.value, at: now }
      }
      if (payload.action === 'play' || payload.action === 'pause') selection.isPlaying = payload.action === 'play'
      stopCatchUp()
    }
    const stateChanged = ({ state }: StatePayload) => {
      guard.cancel()
      stopCatchUp(state.playbackRate !== catchUp?.rate)
    }
    socket.on(SOCKET_EVENT.SYNC_HEARTBEAT, heartbeat)
    socket.on(SOCKET_EVENT.HOST_DISCONNECTED, offline)
    socket.on('sharer-ready', ready)
    socket.on(SOCKET_EVENT.CONTROL, control)
    socket.on(SOCKET_EVENT.STATE, stateChanged)
    socket.on('disconnect', resetSync)
    socket.on('connect', resetSync)
    watchProgress()
    const watchdog = setInterval(watchProgress, HEARTBEAT_INTERVAL_MS)
    const timer = setInterval(() => {
      if (isHostRef.current || socket.connected === false || useRoomStore.getState().roomId !== roomId) return
      const { videoRef, suppressEventsRef } = latest.current
      const video = videoRef.current
      if (!video?.currentSrc || video.readyState < 1 || video.seeking || lock.current || suppressEventsRef.current) return
      const ack = guard.begin<{success: boolean; data?: CheckStatusAckData}>(res => {
        if (res?.success && res.data?.needsSync && res.data.state) apply(res.data.state)
      })
      if (ack) socket.emit(SOCKET_EVENT.CHECK_STATUS, { roomId, currentTime: video.currentTime,
        isPlaying: !video.paused, playbackRate: catchUp?.base ?? video.playbackRate, clientTs: Date.now() }, ack)
    }, CHECK_STATUS_INTERVAL_MS)
    return () => {
      disposed = true; guard.dispose(); clearInterval(timer); clearInterval(watchdog)
      socket.off(SOCKET_EVENT.SYNC_HEARTBEAT, heartbeat)
      socket.off(SOCKET_EVENT.HOST_DISCONNECTED, offline)
      socket.off('sharer-ready', ready)
      socket.off(SOCKET_EVENT.CONTROL, control)
      socket.off(SOCKET_EVENT.STATE, stateChanged)
      socket.off('disconnect', resetSync)
      socket.off('connect', resetSync)
      stopCatchUp()
    }
  }, [socket, roomId, isHostRef, watchTogether.sourceUrl])
}
