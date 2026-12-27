/**
 * 一起看「允许成员点片」权限的加载与实时同步。
 *
 * 房主页 / 观众页各自调用一次。观众优先使用 join-approved 携带的权限快照，
 * 旧服务端没有快照时再回退到 HTTP 请求。
 */
import { useEffect } from 'react'
import type { Socket } from 'socket.io-client'
import { useRoomStore } from '@/store/roomStore'
import {
  fetchMoviePermission,
  normalizeMoviePermission,
} from '@/store/moviePermission'

export function useRoomMoviePermission(
  socket: Socket | null | undefined,
  roomId: string | undefined,
  isHost = false
) {
  const setMoviePermission = useRoomStore((state) => state.setMoviePermission)

  useEffect(() => {
    if (!roomId) return
    let cancelled = false
    const load = () => {
      void fetchMoviePermission(roomId)
        .then((permission) => {
          if (!cancelled) setMoviePermission(permission)
        })
        .catch((err) => {
          if (!cancelled) console.warn('[useRoomMoviePermission] 获取点片权限失败:', err)
        })
    }

    if (isHost) load()
    if (!socket) {
      return () => {
        cancelled = true
      }
    }

    const handleJoinApproved = (payload?: {
      roomId?: string
      permission?: unknown
    }) => {
      if (!payload || payload.roomId !== roomId) return
      if (payload.permission !== undefined && payload.permission !== null) {
        setMoviePermission(normalizeMoviePermission(payload.permission))
        return
      }
      load()
    }
    const handleChanged = (payload?: {
      roomId?: string
      permission?: unknown
    }) => {
      if (!payload || payload.roomId !== roomId || !payload.permission) return
      setMoviePermission(normalizeMoviePermission(payload.permission))
    }

    socket.on('join-approved', handleJoinApproved)
    socket.on('movie:permission-changed', handleChanged)
    return () => {
      cancelled = true
      socket.off('join-approved', handleJoinApproved)
      socket.off('movie:permission-changed', handleChanged)
    }
  }, [roomId, setMoviePermission, socket, isHost])
}
