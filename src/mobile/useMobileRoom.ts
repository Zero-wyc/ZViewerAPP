import { ensureRoomDisplayName, roomDisplayNameScope } from '@/modules/room/lib/displayName'
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'
import type { Socket } from 'socket.io-client'
import { useRoomStore, type RoomMode } from '@/store/roomStore'
import { useDanmakuStore } from '@/store/danmakuStore'
import { dispatchRoomMediaTeardown } from '@/lib/mediaTeardown'
import { useAuthStore } from '@/store/authStore'
import { getApiUrl, getLogicalApiUrl } from '@/lib/api'
import type { WatchTogetherPanel } from '@/modules/room/watch-together/WatchTogetherPanel'

type Playback = ComponentProps<typeof WatchTogetherPanel>['initialPlayback']
type RoomData = {
  roomId?: string
  mode?: RoomMode
  name?: string
  isHost?: boolean
  shareMethod?: 'webrtc' | 'stream-push'
  streamKey?: string | null
  requireApproval?: boolean
  maxViewers?: number | null
  playback?: Playback
}
type Ack = { success: boolean; message?: string; code?: string; data?: RoomData }
export type JoinPhase = 'connecting' | 'password' | 'joining' | 'waiting' | 'ready' | 'error' | 'closed'

export function useMobileRoom(socket: Socket | null, roomId: string, options: { asHost?: boolean; hasPassword?: boolean; name?: string; maxViewers?: number | null }) {
  const [phase, setPhase] = useState<JoinPhase>(options.hasPassword && !options.asHost ? 'password' : 'connecting')
  const [error, setError] = useState('')
  const [isHost, setIsHost] = useState(false)
  const [playback, setPlayback] = useState<Playback>(null)
  const password = useRef('')
  const host = useRef(Boolean(options.asHost))
  const attempted = useRef(!options.hasPassword || Boolean(options.asHost))
  const request = useRef<(asHost: boolean) => void>(() => {})
  const cancelJoin = useRef<() => void>(() => {})
  const generation = useRef(0)
  const initial = useRef(options)

  useEffect(() => {
    const store = useRoomStore.getState()
    store.reset()
    store.setRoomId(roomId)
    store.setActiveRoomId(roomId)
    store.setRoomName(initial.current.name || roomId)
    store.setRoomSettings({ maxViewers: initial.current.maxViewers ?? null })
    useDanmakuStore.getState().setRoomId(roomId)
    return () => {
      generation.current++
      dispatchRoomMediaTeardown(true)
      useRoomStore.getState().exitRoom()
      useDanmakuStore.getState().setRoomId(null)
    }
  }, [roomId, socket])

  useEffect(() => {
    if (!socket) return
    let disposed = false
    let stopped = false
    let admissionRecoveryUsed = false
    let admitted = false
    let awaitingApproval = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let approvalTimer: ReturnType<typeof setTimeout> | undefined
    const clearJoin = (withdraw = false) => {
      generation.current++
      clearTimeout(retryTimer)
      clearTimeout(approvalTimer)
      if (withdraw && awaitingApproval && socket.connected) {
        socket.emit('cancel-join', { roomId })
      }
      awaitingApproval = false
    }
    cancelJoin.current = () => {
      stopped = true
      clearJoin(true)
    }
    const apply = (data: RoomData = {}) => {
      const store = useRoomStore.getState()
      if (data.mode) store.setMode(data.mode)
      if (data.name) store.setRoomName(data.name)
      if (data.shareMethod) store.setShareMethod(data.shareMethod)
      if (data.streamKey !== undefined) store.setStreamKey(data.streamKey)
      if (data.requireApproval !== undefined) store.setRoomSettings({ requireApproval: data.requireApproval })
      if (data.maxViewers !== undefined) store.setRoomSettings({ maxViewers: data.maxViewers })
    }
    const ready = (data: RoomData = {}) => {
      clearJoin()
      apply(data)
      setError('')
      setPhase('ready')
      admitted = true
      window.dispatchEvent(new CustomEvent('zviewer:room-ready', { detail: { roomId } }))
      const danmaku = useDanmakuStore.getState()
      void danmaku.loadTracks(roomId)
      void danmaku.loadMeta(roomId)
    }
    const join = (asHost: boolean) => {
      if (stopped || disposed) return
      if (!socket.connected) { setPhase('connecting'); return }
      clearJoin(true)
      admitted = false
      const version = generation.current
      let retries = 0
      awaitingApproval = !asHost
      setError('')
      setPhase('joining')
      const currentUser = useAuthStore.getState().user
      const payload = asHost ? { roomId } : {
        roomId,
        password: password.current,
        name: ensureRoomDisplayName(
          roomId,
          currentUser && currentUser.role !== 'guest' ? currentUser.username : null,
          roomDisplayNameScope(getLogicalApiUrl(), currentUser)
        ),
      }
      const send = () => socket.timeout(12000).emit(asHost ? 'register-host' : 'request-join',
        payload,
        (timeout: Error | null, ack?: Ack) => {
          if (disposed || version !== generation.current) return
          if (timeout || !ack) {
            clearJoin(true)
            setError('加入房间超时，请重试')
            setPhase('error')
            return
          }
          if (!ack.success) {
            if (ack.code === 'ALREADY_IN_ROOM' && retries++ < 3) {
              retryTimer = setTimeout(() => {
                if (version === generation.current && socket.connected) send()
              }, 1500)
              return
            }
            clearJoin()
            const needsPassword = ack.message?.includes('密码')
            if (needsPassword) attempted.current = false
            setError(ack.message || '无法加入房间')
            setPhase(needsPassword ? 'password' : 'error')
            return
          }
          apply(ack.data)
          if (!asHost && ack.data?.isHost) {
            clearJoin()
            host.current = true
            join(true)
            return
          }
          if (asHost) {
            // register-host validates persistent ownership on this server. A
            // local asHost flag or playback role alone never grants REST rights.
            const user = useAuthStore.getState().user
            useRoomStore.getState().setRoomOwnerUserId(user?.role !== 'guest' && Number(user?.id) > 0 ? Number(user?.id) : null)
            host.current = true
            setIsHost(true)
            setPlayback(ack.data?.playback ?? null)
            ready(ack.data)
          } else if (ack.message === '已加入房间') {
            ready(ack.data)
          } else {
            setPhase('waiting')
            // v5.5.5 expires pending approvals after two minutes.
            approvalTimer = setTimeout(() => {
              if (version !== generation.current) return
              clearJoin(true)
              setError('加入申请已超时，请重试')
              setPhase('error')
            }, 120000)
          }
        })
      send()
    }
    request.current = join
    const connect = () => {
      if (stopped) return
      admissionRecoveryUsed = false
      if (attempted.current) join(host.current)
    }
    const disconnect = () => {
      admitted = false
      useRoomStore.getState().setRoomOwnerUserId(null)
      clearJoin()
      dispatchRoomMediaTeardown(false)
      if (!stopped && attempted.current) setPhase('connecting')
    }
    const approved = (data: RoomData) => {
      if (stopped || !awaitingApproval || data.roomId !== roomId || !socket.connected) return
      ready(data)
    }
    const rejected = (data: RoomData & { message?: string }) => {
      if (stopped || !awaitingApproval || data.roomId !== roomId || !socket.connected) return
      clearJoin()
      admitted = false
      attempted.current = false
      setError(data.message || '房主拒绝了加入申请')
      setPhase('error')
    }
    const closed = (data: RoomData) => {
      if (data.roomId !== roomId) return
      cancelJoin.current()
      admitted = false
      dispatchRoomMediaTeardown(true)
      setPhase('closed')
      setError('房间已关闭')
    }
    const update = (data: RoomData) => {
      if (data.roomId && data.roomId !== roomId) return
      apply(data)
    }
    const kicked = (data: { reason?: string }) => {
      cancelJoin.current()
      admitted = false
      dispatchRoomMediaTeardown(true)
      setError(data.reason || '您已被移出房间')
      setPhase('closed')
    }
    const transferred = (data: { newHostSocketId: string; oldHostSocketId: string; newOwnerUserId?: number | null }) => {
      useRoomStore.getState().setRoomOwnerUserId(data.newOwnerUserId ?? null)
      if (data.newHostSocketId === socket.id || data.oldHostSocketId === socket.id) {
        host.current = data.newHostSocketId === socket.id
        setIsHost(host.current)
        dispatchRoomMediaTeardown(true)
        join(host.current)
      }
    }
    const accessDenied = (event: Event) => {
      const detail = (event as CustomEvent<{ server: string; url: string }>).detail
      if (!detail || detail.server !== getApiUrl() || !admitted || stopped || disposed) return
      const url = new URL(detail.url)
      const state = useRoomStore.getState()
      const relevant = url.pathname.includes(`/rooms/${encodeURIComponent(roomId)}/`) || state.movies.some(movie => String(movie.id) === url.searchParams.get('movieId'))
      if (!relevant) return
      admitted = false
      generation.current++
      dispatchRoomMediaTeardown(false)
      if (admissionRecoveryUsed) {
        setError('房间准入已失效，请重试加入房间')
        setPhase('error')
        return
      }
      admissionRecoveryUsed = true
      join(host.current)
    }
    window.addEventListener('zviewer:room-access-denied', accessDenied)
    socket.on('connect', connect)
    socket.on('disconnect', disconnect)
    socket.on('join-approved', approved)
    socket.on('join-rejected', rejected)
    socket.on('room-closed', closed)
    socket.on('room-mode-changed', update)
    socket.on('room-name-updated', update)
    socket.on('viewer-kicked', kicked)
    socket.on('host-transferred', transferred)
    socket.on('danmaku-tracks-updated', tracksUpdated)
    socket.on('danmaku-meta-updated', metaUpdated)
    function tracksUpdated(data: { roomId: string; tracks: Parameters<ReturnType<typeof useDanmakuStore.getState>['setTracks']>[0] }) {
      if (data.roomId === roomId) useDanmakuStore.getState().setTracks(data.tracks)
    }
    function metaUpdated(data: { roomId: string; meta: Parameters<ReturnType<typeof useDanmakuStore.getState>['setMeta']>[0] }) {
      if (data.roomId === roomId) useDanmakuStore.getState().setMeta(data.meta)
    }
    if (socket.connected) connect()
    else socket.connect()
    return () => {
      disposed = true
      cancelJoin.current()
      window.removeEventListener('zviewer:room-access-denied', accessDenied)
      socket.off('connect', connect)
      socket.off('disconnect', disconnect)
      socket.off('join-approved', approved)
      socket.off('join-rejected', rejected)
      socket.off('room-closed', closed)
      socket.off('room-mode-changed', update)
      socket.off('room-name-updated', update)
      socket.off('viewer-kicked', kicked)
      socket.off('host-transferred', transferred)
      socket.off('danmaku-tracks-updated', tracksUpdated)
      socket.off('danmaku-meta-updated', metaUpdated)
      // Disconnect releases the admitted session after pending approval is withdrawn.
      socket.disconnect()
    }
  }, [socket, roomId])

  const join = useCallback((value?: string) => {
    if (value !== undefined) password.current = value
    attempted.current = true
    request.current(host.current)
  }, [])
  const cancel = useCallback(() => cancelJoin.current(), [])
  return { phase, error, isHost, playback, join, cancel }
}
