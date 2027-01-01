import { FormEvent, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { useNativeBack } from './mobile/useNativeBack'
import { ClassicHome } from './mobile/ClassicHome'
import { MobileAppearance } from './mobile/MobileAppearance'
import { MIUIX_UI } from './mobile/miuix/flag'
import { Home } from './mobile/miuix/Home'
import { snack } from './mobile/miuix/snack'
import type { HomeAsk, HomeTab } from './mobile/homeProps'
import { startEmbeddedProxy } from './platform/bilibiliProxy'
import { isGlobalAppearanceRuntime } from './platform/runtime'
import { useScreenShareCapabilities } from './mobile/useScreenShareCapabilities'
import { statusMessage, useConnectionFlow, type Room, type RoomMode } from './mobile/useConnectionFlow'

const MobileRoom = lazy(() => import('./mobile/MobileRoom'))

export default function App() {
  useEffect(() => { void startEmbeddedProxy() }, [])
  const navigate = useNavigate()
  const location = useLocation()
  const flow = useConnectionFlow()
  const {
    socket, connected, screen, session, loading, setOpeningRoom, restoring,
    error, setError, connectPhase, canCreateRoom, loadRooms, handleDirectMeshLogin, cancelConnection,
  } = flow
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [roomName, setRoomName] = useState('')
  const [roomPassword, setRoomPassword] = useState('')
  const [maxViewers, setMaxViewers] = useState(10)
  const [requireApproval, setRequireApproval] = useState(false)
  const [roomMode, setRoomMode] = useState<RoomMode>('watch-together')
  const [tab, setTab] = useState<HomeTab>(restoring ? 'rooms' : 'server')
  const [ask, setAsk] = useState<HomeAsk | null>(null)
  const [createFailed, setCreateFailed] = useState(false)
  const loginCancelled = useRef(false)
  const screenShareCapability = useScreenShareCapabilities()
  const activeRoomId = location.pathname.startsWith('/room/') ? decodeURIComponent(location.pathname.slice(6)) : null
  // 改用原地址恢复时（用户点了直接恢复，或组网等待到时），restoring 先结束，登录结果稍后才到。
  // 等结果期间仍留在“房间”页。成功、失败、改填地址、选别的服务器或手动登录，都会让下面的条件不再成立。
  const awaitingResume = screen === 'connect' && connectPhase === 'ready' && !loading && !error
    && Boolean(flow.selectedAddress) && !flow.selectedCandidateId
  const resumeUnsettled = useRef(restoring)
  if (restoring) resumeUnsettled.current = true
  else if (!awaitingResume) resumeUnsettled.current = false
  const resuming = !restoring && resumeUnsettled.current
  const recovering = restoring || resuming
  // 返回键的终点：已登录或正在恢复时是“房间”，否则是“服务器”
  const baseTab: HomeTab = screen === 'rooms' || recovering ? 'rooms' : 'server'
  const awayFromBase = MIUIX_UI && tab !== baseTab

  useNativeBack(() => {
    if (activeRoomId) window.dispatchEvent(new Event('mobile-room-back'))
    else if (createOpen) setCreateOpen(false)
    else if (awayFromBase) setTab(baseTab)
    else if (screen === 'rooms') navigate('/')
  }, Boolean(activeRoomId || createOpen || awayFromBase))

  // 登录成功滑到“房间”，断开或恢复失败回到“服务器”。正在看设置时不跳走。
  useLayoutEffect(() => {
    if (recovering) return
    if (screen !== 'rooms') setTab(current => current === 'rooms' ? 'server' : current)
    else if (tab !== 'settings') setTab('rooms')
    else if (MIUIX_UI) snack('已连接服务器')
  }, [screen, recovering])

  const cancelLogin = () => {
    loginCancelled.current = true
    cancelConnection()
  }
  // 用户自己取消的登录不算失败，不显示中止请求的错误
  useEffect(() => {
    if (loading || !loginCancelled.current) return
    loginCancelled.current = false
    setError('')
  }, [loading])

  useEffect(() => {
    if (!activeRoomId) {
      setOpeningRoom(null)
      if (session && !restoring) socket?.connect()
      if (session && !restoring) void loadRooms()
    }
  }, [activeRoomId, socket])

  const handleOpenRoom = async (room: Room) => {
    if (!session) return
    setOpeningRoom(room.roomId)
    setError('')
    try {
      navigate('/room/' + encodeURIComponent(room.roomId), { state: { name: room.name, hasPassword: room.hasPassword, maxViewers: room.maxViewers } })
    } catch (openError) {
      setError(statusMessage(openError))
      setOpeningRoom(null)
    }
  }

  // 创建弹层只显示本次创建的错误，不带出房间列表留下的错误
  const showCreate = (value: boolean) => {
    setCreateOpen(value)
    if (value) setCreateFailed(false)
  }
  const handleCreateRoom = async (event: FormEvent) => {
    event.preventDefault()
    if (!session || !canCreateRoom) return
    if (!Number.isFinite(maxViewers) || maxViewers < 1 || maxViewers > 100) {
      setError('房间人数必须在 1 到 100 之间')
      setCreateFailed(true)
      return
    }
    setCreating(true)
    setCreateFailed(false)
    setError('')
    try {
      const response = await new Promise<{
        success: boolean
        data?: { roomId: string; mode?: RoomMode }
        message?: string
      }>((resolve, reject) => {
        if (!socket?.connected) { reject(new Error('正在连接服务器，请稍后重试')); return }
        socket.timeout(15000).emit(
          'create-room',
          {
            name: roomName.trim() || undefined,
            password: roomPassword.trim() || undefined,
            maxViewers,
            requireApproval,
            mode: roomMode,
          },
          (timeoutError: Error | null, ack: {
            success: boolean
            data?: { roomId: string; mode?: RoomMode }
            message?: string
          }) => {
            if (timeoutError) { reject(new Error('创建房间超时，请刷新列表确认结果')); return }
            resolve(ack)
          },
        )
      })
      const roomId = response.data?.roomId
      if (!response.success || !roomId) throw new Error(response.message || '创建房间失败')
      setCreateOpen(false)
      setRoomName('')
      setRoomPassword('')
      setRequireApproval(false)
      setOpeningRoom(roomId)
      navigate('/room/' + encodeURIComponent(roomId), { state: { asHost: true, name: roomName.trim(), maxViewers } })
    } catch (createError) {
      setError(statusMessage(createError))
      setCreateFailed(true)
      setOpeningRoom(null)
    } finally {
      setCreating(false)
    }
  }
  const globalAppearance = isGlobalAppearanceRuntime()
  const roomContent = activeRoomId && session && !restoring ? (
    <Suspense fallback={<main className="mobile-loading"><RefreshCw className="spin" /><span>正在打开房间</span></main>}>
      <MobileRoom key={activeRoomId} roomId={activeRoomId}
        onLeave={() => navigate('/', { replace: true })} />
    </Suspense>
  ) : null
  if (roomContent && !globalAppearance) return roomContent

  const homeProps = {
    flow, resuming, tab, onTab: setTab, ask, onAsk: setAsk, onCancelLogin: cancelLogin, onOpenRoom: handleOpenRoom,
    creation: {
      open: createOpen, setOpen: showCreate, creating, error: createFailed ? error : '', name: roomName, setName: setRoomName,
      password: roomPassword, setPassword: setRoomPassword, maxViewers, setMaxViewers,
      requireApproval, setRequireApproval, mode: roomMode, setMode: setRoomMode,
      screenShare: Boolean(screenShareCapability?.video), submit: handleCreateRoom,
    },
  }
  return (
    <MobileAppearance global={globalAppearance} room={!!roomContent}>
      {roomContent || (MIUIX_UI ? <Home {...homeProps} /> : restoring ? (
        <main className="mobile-loading" role="status" aria-live="polite">
          <RefreshCw className="spin" size={28} />
          <span>正在恢复服务器连接</span>
          {connectPhase === 'meshing' && <button type="button" className="secondary-button" onClick={handleDirectMeshLogin}>直接使用原地址恢复</button>}
        </main>
      ) : <ClassicHome {...homeProps} />)}
    </MobileAppearance>
  )
}
