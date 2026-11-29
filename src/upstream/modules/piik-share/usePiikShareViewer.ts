/**
 * 观众侧共享的 React 包装（Piik 链路）。
 *
 * 连接由 `/signal` 上的 route-update 驱动：这里没有「重试建 PC」这种动作，
 * 断线后由 controller 重新分配候选，所以 `retry` 只是重连信令。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ViewerSessionState } from '../screen-sharing/core/view-state'
import type { ShareEdgeStats } from '../screen-sharing/core/edge-stats'
import { PiikShareSession } from './session.ts'
import { usePiikShareStats } from './usePiikShareStats.ts'
import { appendConnectionLog, type ConnectionLogEntry } from './connection-log.ts'
import { t } from '../piik-signal/text.ts'

export interface UsePiikShareViewerOptions {
  roomId: string
  /** 本地 video 元素（可变 ref，便于直接绑定 srcObject）。 */
  videoRef?: { current: HTMLVideoElement | null }
  /** video 元素挂载版本号：远端流可能先于元素到达。 */
  videoVersion?: number
  /** 自动播放被浏览器拦截时回调。 */
  onAutoplayBlocked?: () => void
}

export interface UsePiikShareViewerResult {
  remoteStream: MediaStream | null
  hasRemoteStream: boolean
  hasRemoteAudio: boolean
  connectionState: RTCPeerConnectionState
  state: ViewerSessionState
  sharingMode: 'direct' | 'relay'
  /** 当前入边的用量（多连接拓扑下没有「唯一一条 PC」）。 */
  edges: ShareEdgeStats[]
  logs: ConnectionLogEntry[]
  clearLogs: () => void
  retry: () => void
  pc: RTCPeerConnection | null
}

const INITIAL_STATE: ViewerSessionState = {
  joined: false,
  sharing: false,
  paused: false,
  active: false,
  recovering: false,
  exhausted: false,
  hasVideo: false,
  relay: false,
  error: null,
}

export function usePiikShareViewer(
  options: UsePiikShareViewerOptions
): UsePiikShareViewerResult {
  const { roomId, videoRef, videoVersion = 0, onAutoplayBlocked } = options
  const sessionRef = useRef<PiikShareSession | null>(null)
  const [state, setState] = useState<ViewerSessionState>(INITIAL_STATE)
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
  const [connectionState, setConnectionState] =
    useState<RTCPeerConnectionState>('new')
  const [generation, setGeneration] = useState(0)
  /** 上游是否由服务端转发；状态面板据此显示「服务器转发」。 */
  const [relaying, setRelaying] = useState(false)
  const [logs, setLogs] = useState<ConnectionLogEntry[]>([])
  const logBufferRef = useRef<ConnectionLogEntry[]>([])
  const logTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleLogFlush = useCallback(() => {
    if (logTimerRef.current !== null) return
    // 候选事件成批到达，合并同一批日志的界面更新。
    logTimerRef.current = setTimeout(() => {
      logTimerRef.current = null
      const batch = logBufferRef.current.splice(0)
      if (batch.length > 0) {
        setLogs((prev) => batch.reduce(appendConnectionLog, prev))
      }
    }, 150)
  }, [])
  const onAutoplayBlockedRef = useRef(onAutoplayBlocked)
  useEffect(() => {
    onAutoplayBlockedRef.current = onAutoplayBlocked
  }, [onAutoplayBlocked])

  useEffect(() => {
    setLogs([])
    logBufferRef.current = []
    if (!roomId) return
    let disposed = false
    // 同一会话可能重建端点，界面序号不能跟着端点归零。
    let logSeq = 0
    setState(INITIAL_STATE)
    setRemoteStream(null)
    setConnectionState('new')
    setRelaying(false)
    const session = new PiikShareSession(roomId, {
      onLog: (entry) => {
        if (disposed) return
        logBufferRef.current.push({ ...entry, id: ++logSeq })
        scheduleLogFlush()
      },
      onStatus: (status) => {
        if (disposed) return
        if (status === 'closed') {
          setConnectionState('disconnected')
          setRemoteStream(null)
          setRelaying(false)
        }
        setState((prev) => ({
          ...prev,
          recovering: status === 'reconnecting',
          ...(status === 'closed' ? { active: false, hasVideo: false } : {}),
        }))
      },
      onStream: (_connectionId, stream) => {
        if (disposed) return
        setRemoteStream(stream)
        setState((prev) => ({
          ...prev,
          active: true,
          hasVideo: stream.getVideoTracks().length > 0,
        }))
      },
      onStateChange: (_connectionId, next) => {
        if (disposed) return
        setConnectionState(next)
        setRelaying(sessionRef.current?.relaySubscribed ?? false)
        if (next === 'closed' || next === 'failed') setRemoteStream(null)
        setState((prev) => ({
          ...prev,
          active: next === 'connected',
        }))
      },
      onHostStatus: (status) => {
        if (!status.online) setRemoteStream(null)
        setState((prev) => ({
          ...prev,
          sharing: status.online,
          paused: status.paused,
          ...(!status.online ? { active: false, hasVideo: false } : {}),
        }))
      },
      onSharingStopped: () => {
        setRemoteStream(null)
        setRelaying(false)
        setState((prev) => ({ ...prev, sharing: false, paused: false, active: false }))
      },
      onRoomClosed: () => {
        setRelaying(false)
        setState((prev) => ({
          ...prev,
          error: t('房间已关闭'),
          exhausted: true,
        }))
      },
      onAuthenticated: () =>
        setState((prev) => ({ ...prev, joined: true, error: null, exhausted: false })),
      onError: (message) => setState((prev) => ({ ...prev, error: message })),
      onRecoveryExhausted: () => {
        setRemoteStream(null)
        setRelaying(false)
        setState(prev => ({ ...prev, active: false, hasVideo: false, recovering: false, exhausted: true }))
      },
    })
    sessionRef.current = session
    void session.start().catch((error: unknown) => {
      if (disposed) return
      setState((prev) => ({
        ...prev,
        error: error instanceof Error ? error.message : t('连接失败'),
        exhausted: true,
      }))
    })
    return () => {
      disposed = true
      session.stop()
      sessionRef.current = null
      setRemoteStream(null)
      setRelaying(false)
      if (logTimerRef.current !== null) {
        clearTimeout(logTimerRef.current)
        logTimerRef.current = null
      }
    }
  }, [roomId, generation, scheduleLogFlush])

  // 远端流可能先于 video 元素到达，元素就位后补一次绑定。
  useEffect(() => {
    if (!videoRef) return
    const video = videoRef.current
    if (!video) return
    video.srcObject = remoteStream
    if (!remoteStream) return
    const play = video.play()
    if (play) {
      void play.catch(() => {
        // 自动播放策略：先静音重试（多数情况能过），再失败才交给页面提示。
        video.muted = true
        void video.play().catch(() => onAutoplayBlockedRef.current?.())
      })
    }
  }, [remoteStream, videoRef, videoVersion])

  const clearLogs = useCallback(() => {
    logBufferRef.current = []
    setLogs([])
  }, [])

  const retry = useCallback(() => {
    // 断线后的重连交给信令层；这里只处理「彻底躺平」的手动重来。
    setGeneration((value) => value + 1)
  }, [])

  const tracks = remoteStream?.getTracks() ?? []
  // 进房就轮询：会话在 effect 里建，可能还没建好，取到空表即返回。
  const edges = usePiikShareStats(sessionRef, Boolean(roomId))
  return {
    remoteStream,
    hasRemoteStream: tracks.length > 0,
    hasRemoteAudio: tracks.some((track) => track.kind === 'audio'),
    connectionState,
    state,
    sharingMode: relaying ? 'relay' : 'direct',
    edges,
    logs,
    clearLogs,
    retry,
    pc: sessionRef.current?.receivingPeer ?? null,
  }
}
