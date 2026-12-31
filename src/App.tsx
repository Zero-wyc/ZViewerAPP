import { applyServerPolicy, selectServer, connectionUrl, readServerPolicy, saveServerPolicy, revokeServerConnection } from './platform/serverConnection'
import { FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowRight,
  Cast,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Globe2,
  LockKeyhole,
  LogIn,
  MonitorPlay,
  Music2,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  UserRound,
  UsersRound,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { apiFetch, clearAuthTokens, getAccessToken, getRefreshToken, resetSessionExpired, saveAuthTokens, setCustomApiUrl, setCustomSocketUrl } from '@/lib/api'
import { useAuthStore } from '@/store/authStore'
import { useSocket, resetSocket, recreateSocket } from '@/hooks/useSocket'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'
import { normalizeServerUrl } from './mobile/serverUrl'
import { listSavedServers, readSavedPassword, rememberServer, removeSavedServer, retryPendingCredentialRemovals, type SavedServer } from './mobile/savedServers'
import { useNativeBack } from './mobile/useNativeBack'
import { BilibiliAccount } from './mobile/BilibiliAccount'
import { AppIcon } from './mobile/AppIcon'
import { MobileAppearance } from './mobile/MobileAppearance'
import { AboutApp } from './mobile/AboutApp'
import { startEmbeddedProxy } from './platform/bilibiliProxy'
import { isGlobalAppearanceRuntime } from './platform/runtime'
import { useScreenShareCapabilities } from './mobile/useScreenShareCapabilities'
import { easyTier, type EasyTierStatus } from './platform/easytier'
import {
  hintIsUsable,
  hintToStartConfig,
  isMeshLoopbackUrl,
  meshLoopbackUrl,
  normalizeEasytierHint,
  readTunnelLink,
  saveTunnelLink,
  wait,
  waitForMeshReady,
  type EasytierHint,
} from './mobile/easytierMesh'

const MobileRoom = lazy(() => import('./mobile/MobileRoom'))

type LoginMode = 'account' | 'guest'
type Screen = 'connect' | 'rooms'
/** 连接页的自动检测 / 自动组网阶段；只有 ready 时登录按钮才可操作。 */
type ConnectPhase = 'idle' | 'detecting' | 'meshing' | 'ready' | 'failed'
type RoomMode = 'watch-together' | 'listen-together' | 'screen-share'

interface AuthUser {
  id: number
  username: string
  role: 'root' | 'admin' | 'user' | 'guest'
}

interface AuthResponse {
  success: boolean
  message?: string
  accessToken?: string
  refreshToken?: string
  user?: AuthUser
}

interface Room {
  roomId: string
  name: string
  viewerCount: number
  maxViewers: number
  hasPassword: boolean
  requireApproval: boolean
  sharerOnline: boolean
  mode?: string
}

interface Session {
  serverUrl: string
  accessToken: string
  refreshToken: string
  user: AuthUser
}

interface PublicSettings {
  roomCreationMode: 'admin-only' | 'all-users'
  easytierAutoMesh?: boolean
}

const SERVER_KEY = 'zviewer-mobile-server'
const SESSION_KEY = 'zviewer-mobile-session'
const MESH_FALLBACK_ATTEMPTS = 3
const MESH_FALLBACK_WINDOW_MS = 45_000

function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

function statusMessage(error: unknown): string {
  if (error instanceof TypeError) return '无法连接服务器，请检查地址、网络或跨域设置'
  if (error instanceof Error) return error.message
  return '发生未知错误'
}

export default function App() {
  useEffect(() => { void startEmbeddedProxy() }, [])
  const navigate = useNavigate()
  const location = useLocation()
  const { socket, connected } = useSocket()
  const authUser = useAuthStore(s => s.user)
  const previousSession = useMemo(readSession, [])
  // 启动时先停留在连接页：有上次会话时，等自动检测决定是直接恢复还是先回首页组网。
  const [screen, setScreen] = useState<Screen>('connect')
  const [serverUrl, setServerUrl] = useState(
    previousSession?.serverUrl || localStorage.getItem(SERVER_KEY) || '',
  )
  const [addressMode, setAddressMode] = useState<'auto' | 'custom'>('auto')
  const [allowUntrusted, setAllowUntrusted] = useState(readServerPolicy(serverUrl))
  const [selectedAddress, setSelectedAddress] = useState('')
  const connectionAttempt = useRef<AbortController | null>(null)
  const [savedServers, setSavedServers] = useState(listSavedServers)
  const [serverMenuOpen, setServerMenuOpen] = useState(false)
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [readingSavedPassword, setReadingSavedPassword] = useState(false)
  const passwordRead = useRef(0)
  const savedPasswordUrl = useRef('')
  /** 表单里的密码来自（或已保存到）哪个候选；删除该候选时连同表单副本一起清掉。 */
  const passwordCandidateId = useRef<string | null>(null)
  const [mode, setMode] = useState<LoginMode>('account')
  const [username, setUsername] = useState(previousSession?.user.role === 'guest' ? '' : previousSession?.user.username || '')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [session, setSession] = useState<Session | null>(previousSession)
  const [rooms, setRooms] = useState<Room[]>([])
  const [loading, setLoading] = useState(false)
  const [roomsLoading, setRoomsLoading] = useState(false)
  const [openingRoom, setOpeningRoom] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(Boolean(previousSession))
  const [publicSettings, setPublicSettings] = useState<PublicSettings>({ roomCreationMode: 'admin-only' })
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [roomName, setRoomName] = useState('')
  const [roomPassword, setRoomPassword] = useState('')
  const [maxViewers, setMaxViewers] = useState(10)
  const [requireApproval, setRequireApproval] = useState(false)
  const [roomMode, setRoomMode] = useState<RoomMode>('watch-together')
  const screenShareCapability = useScreenShareCapabilities()
  const [error, setError] = useState('')
  const restoreStarted = useRef(false)
  const [connectPhase, setConnectPhase] = useState<ConnectPhase>('idle')
  /** 点击「连接并检测」时自增，重新触发上面的自动检测 effect。 */
  const [detectNonce, setDetectNonce] = useState(0)
  const [meshAdvertised, setMeshAdvertised] = useState(false)
  const [meshCompleted, setMeshCompleted] = useState(false)
  const sessionRef = useRef<Session | null>(previousSession)
  /** 当前生效的服务端地址：隧道链接或 EasyTier 本机转发地址（127.0.0.1:19333–19400）。 */
  const activeBase = useRef('')
  const connectDetectAbort = useRef<AbortController | null>(null)
  const meshRun = useRef(0)
  const meshTimer = useRef<number | null>(null)
  const loginInFlight = useRef(false)
  const pendingBase = useRef<{ url: string; allow: boolean } | null>(null)
  /** 启动时保存的上次会话：服务端支持自动组网时先回首页组网，完成后再用它自动进入房间列表。 */
  const pendingResume = useRef<Session | null>(null)
  const activeRoomId = location.pathname.startsWith('/room/') ? decodeURIComponent(location.pathname.slice(6)) : null
  useNativeBack(() => {
    if (activeRoomId) {
      window.dispatchEvent(new Event('mobile-room-back'))
    } else if (createOpen) setCreateOpen(false)
    else if (screen === 'rooms') navigate('/')
  }, Boolean(activeRoomId || createOpen))

  useEffect(() => {
    if (!activeRoomId) {
      setOpeningRoom(null)
      if (session && !restoring) socket?.connect()
      if (session && !restoring) void loadRooms()
    }
  }, [activeRoomId, socket])

  useEffect(() => {
    if (!restoring && session && !authUser) {
      localStorage.removeItem(SESSION_KEY)
      clearAuthTokens()
      sessionRef.current = null
      setSession(null)
      setScreen('connect')
      navigate('/', { replace: true })
      setError('登录状态已过期，请重新登录')
    }
  }, [authUser, restoring])

  const canCreateRoom = Boolean(
    session &&
      session.user.role !== 'guest' &&
      (session.user.role === 'root' ||
        session.user.role === 'admin' ||
        publicSettings.roomCreationMode === 'all-users'),
  )

  const request = async (path: string, init: RequestInit = {}, activeSession = session) => {
    const activeServer = activeSession?.serverUrl || normalizeServerUrl(serverUrl)
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (init.body) headers.set('Content-Type', 'application/json')
    return apiFetch(`${activeServer}${path}`, {
      ...init,
      headers: Object.fromEntries(headers.entries()),
    })
  }

  const loadRooms = async (activeSession = session) => {
    if (!activeSession) return
    setRoomsLoading(true)
    setError('')
    try {
      const response = await request('/api/rooms', {}, activeSession)
      const data = (await response.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        rooms?: Room[]
      }
      if (!response.ok || !data.success) throw new Error(data.message || `获取房间失败 (${response.status})`)
      setRooms(Array.isArray(data.rooms) ? data.rooms : [])
    } catch (requestError) {
      setError(statusMessage(requestError))
    } finally {
      setRoomsLoading(false)
    }
  }

  /** 读取公开设置；返回服务端是否开启了 EasyTier 自动组网。 */
  const loadPublicSettings = async (activeSession = session): Promise<boolean> => {
    if (!activeSession) return false
    try {
      const response = await request('/api/auth/public-settings', {}, activeSession)
      const data = (await response.json().catch(() => ({}))) as {
        success?: boolean
        settings?: Partial<PublicSettings>
      }
      if (response.ok && data.success && data.settings?.roomCreationMode) {
        setPublicSettings({ roomCreationMode: data.settings.roomCreationMode })
      }
      if (response.ok && data.success && typeof data.settings?.easytierAutoMesh === 'boolean') {
        setMeshAdvertised(data.settings.easytierAutoMesh)
        return data.settings.easytierAutoMesh
      }
    } catch {
      // 房间列表仍可使用；创建时服务端会再次执行最终权限校验。
    }
    return false
  }

  // ---- 连接页自动检测 + EasyTier 自动组网（Android 原生插件）----
  const stopMeshWatch = () => {
    if (meshTimer.current !== null) {
      window.clearInterval(meshTimer.current)
      meshTimer.current = null
    }
  }

  const resetMeshRun = (stopProcess: boolean) => {
    meshRun.current += 1
    stopMeshWatch()
    pendingBase.current = null
    if (stopProcess && easyTier.supported()) void easyTier.stop().catch(() => {})
  }

  const normalizeTunnel = (raw: string): string => {
    const text = raw.trim()
    if (!text) return ''
    try { return normalizeServerUrl(text) } catch { return '' }
  }

  /** 公开接口探测：服务端是否提供 EasyTier 自动组网（无需登录）。 */
  const detectMeshSupport = async (base: string, signal?: AbortSignal): Promise<boolean> => {
    try {
      const response = await fetch(connectionUrl(`${base}/api/auth/public-settings`), {
        cache: 'no-store', credentials: 'omit', redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000),
      })
      if (!response.ok) return false
      const data = (await response.json().catch(() => null)) as
        { success?: boolean; settings?: { easytierAutoMesh?: boolean } } | null
      return data?.success === true && data.settings?.easytierAutoMesh === true
    } catch {
      return false
    }
  }

  /** 切换当前生效的服务端地址；已登录时会话、API/Socket 与持久化一起跟随，预登录时只切换传输通道。 */
  const activateBase = async (nextUrl: string, allow: boolean): Promise<boolean> => {
    if (loginInFlight.current && nextUrl !== activeBase.current) {
      pendingBase.current = { url: nextUrl, allow }
      return false
    }
    const effectiveAllow = isMeshLoopbackUrl(nextUrl)
      ? allow && nextUrl.startsWith('https:')
      : allow
    await applyServerPolicy(nextUrl, effectiveAllow)
    saveServerPolicy(nextUrl, effectiveAllow)
    activeBase.current = nextUrl
    const base = sessionRef.current
    if (!base) return true
    setCustomApiUrl(nextUrl)
    setCustomSocketUrl(nextUrl)
    const updated: Session = { ...base, serverUrl: nextUrl }
    sessionRef.current = updated
    setSession(updated)
    if (!isMeshLoopbackUrl(nextUrl)) localStorage.setItem(SERVER_KEY, nextUrl)
    localStorage.setItem(SESSION_KEY, JSON.stringify(updated))
    recreateSocket()
    return true
  }

  /**
   * 读取 EasyTier 组网提示。该接口需要登录身份：未登录时临时换取一张游客令牌，
   * 只用于这一次请求，不写入本地登录态，也不改变用户选择的登录方式。
   */
  const readMeshHint = async (base: string): Promise<EasytierHint | null> => {
    const request = (token?: string) => fetch(connectionUrl(`${base}/api/easytier/hint`), {
      cache: 'no-store', credentials: 'include', redirect: 'error',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: AbortSignal.timeout(8000),
    })
    try {
      let response = await request(getAccessToken() || undefined)
      if (response.status === 401 || response.status === 403) {
        const guest = await fetch(connectionUrl(`${base}/api/auth/guest`), {
          method: 'POST', credentials: 'include', redirect: 'error',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}',
          signal: AbortSignal.timeout(8000),
        })
        if (!guest.ok) return null
        const data = (await guest.json().catch(() => null)) as { accessToken?: string } | null
        if (!data?.accessToken) return null
        response = await request(data.accessToken)
      }
      if (!response.ok) return null
      return normalizeEasytierHint(await response.json().catch(() => null))
    } catch {
      return null
    }
  }

  /** 绑定地址并通过原生通道探测它是否为可用的 ZViewer 服务端。 */
  const probeServerBase = async (base: string, allow: boolean): Promise<boolean> => {
    try {
      const effectiveAllow = isMeshLoopbackUrl(base) ? allow && base.startsWith('https:') : allow
      await applyServerPolicy(base, effectiveAllow)
      saveServerPolicy(base, effectiveAllow)
      const response = await fetch(connectionUrl(`${base}/api/auth/public-settings`), {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
      })
      return response.ok
    } catch {
      return false
    }
  }

  /** 监视当前组网是否仍然可用；进程退出或隧道内连续探测失败时返回，交由外层自愈重新组网。 */
  const watchMesh = (generation: number): Promise<void> => new Promise(resolve => {
    let failures = 0
    let ticks = 0
    let done = false
    let timer = 0
    const finish = () => {
      if (done) return
      done = true
      window.clearInterval(timer)
      resolve()
    }
    timer = window.setInterval(() => {
      void (async () => {
        if (done) return
        if (meshRun.current !== generation) { finish(); return }
        ticks += 1
        let status: EasyTierStatus | null = null
        try { status = await easyTier.status() } catch { status = null }
        if (done) return
        if (meshRun.current !== generation) { finish(); return }
        if (!status || status.state !== 'running' || status.forwardPort <= 0) { finish(); return }
        if (ticks % 3 !== 0) return
        const base = activeBase.current
        if (!isMeshLoopbackUrl(base)) { finish(); return }
        try {
          const response = await fetch(connectionUrl(`${base}/api/auth/public-settings`), {
            cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(5000),
          })
          failures = response.ok ? 0 : failures + 1
        } catch {
          failures += 1
        }
        if (failures >= 2) finish()
      })()
    }, 3000)
  })

  /**
   * 自动组网主循环（自愈）：经隧道链接同步 EasyTier 信息 → 原生插件入网 → 虚拟局域网可达后
   * 切到组网转发地址并持续守护；失败或掉线时退回隧道链接重新同步并自动重新组网，直到成功。
   * 预登录阶段由自动检测触发，登录后继续运行（此时同时更新会话与 Socket）。
   */
  const startAutoMesh = (rawTunnel: string) => {
    if (!easyTier.supported()) return
    const tunnel = normalizeTunnel(rawTunnel)
    if (!tunnel) return
    saveTunnelLink(tunnel)
    const generation = ++meshRun.current
    stopMeshWatch()
    const startedAt = Date.now()
    void (async () => {
      let attempt = 0
      while (meshRun.current === generation) {
        attempt += 1
        try {
          // 当前不在隧道链接上时先切到隧道链接，经它读取 EasyTier 组网信息。
          if (activeBase.current !== tunnel) {
            await activateBase(tunnel, readServerPolicy(tunnel))
            if (meshRun.current !== generation) break
          }
          const hint = await readMeshHint(tunnel)
          if (meshRun.current !== generation) break
          if (!hintIsUsable(hint)) throw new Error('EasyTier 组网信息尚未就绪')
          const config = hintToStartConfig(hint)
          if (!config) throw new Error('EasyTier 组网信息不完整')
          const before = await easyTier.status().catch(() => null)
          if (meshRun.current !== generation) break
          if (!(before && before.state === 'running' && before.forwardPort > 0)) {
            await easyTier.start(config)
            await waitForMeshReady(30000)
            if (meshRun.current !== generation) break
          }
          if (meshRun.current !== generation) break
          const current = await easyTier.status()
          if (!current || current.forwardPort <= 0) throw new Error(current?.message || 'EasyTier 未提供本机转发端口')
          const meshUrl = meshLoopbackUrl(hint.scheme, current.forwardPort)
          if (!meshUrl) throw new Error(`EasyTier 转发端口超出允许范围（${current.forwardPort}）`)
          let reachable = false
          for (let index = 0; index < 12 && meshRun.current === generation; index += 1) {
            reachable = await probeServerBase(meshUrl, hint.scheme === 'https')
            if (reachable) break
            await wait(1500)
          }
          if (meshRun.current !== generation) break
          if (!reachable) throw new Error('组网已启动，但暂时无法通过虚拟局域网访问服务器')
          await activateBase(meshUrl, hint.scheme === 'https')
          if (meshRun.current !== generation) break
          attempt = 0
          setMeshCompleted(true)
          const resume = pendingResume.current
          if (resume) {
            // 启动时带着上次的登录态：组网完成先用上次的账号自动进入房间列表。
            pendingResume.current = null
            void resumeSessionAtBase(generation, resume, meshUrl)
          } else if (!sessionRef.current) {
            setConnectPhase('ready')
          }
          if (!resume && sessionRef.current) void Promise.all([loadRooms(sessionRef.current), loadPublicSettings(sessionRef.current)])
          await watchMesh(generation)
          if (meshRun.current !== generation) break
          throw new Error('组网连接已断开')
        } catch {
          if (meshRun.current !== generation) break
          setMeshCompleted(false)
          const fallback = attempt >= MESH_FALLBACK_ATTEMPTS || Date.now() - startedAt >= MESH_FALLBACK_WINDOW_MS
          if (!sessionRef.current) setConnectPhase(fallback ? 'ready' : 'meshing')
          try { await easyTier.stop() } catch { /* 清理失败时直接重试 */ }
          if (meshRun.current !== generation) break
          if (isMeshLoopbackUrl(activeBase.current)) {
            try { await activateBase(tunnel, readServerPolicy(tunnel)) } catch { /* 隧道也不可用时稍后重试 */ }
          }
          if (fallback && pendingResume.current && !sessionRef.current) {
            const resume = pendingResume.current
            pendingResume.current = null
            void resumeSessionAtBase(generation, resume, tunnel)
          }
          await wait(Math.min(30000, 5000 * Math.max(1, attempt)))
        }
      }
    })()
  }

  /**
   * 用户填写/更改链接后自动检测（防抖）：地址通过 selectServer 的 HTTPS→HTTP 探测后读取公开设置；
   * 服务端支持自动组网且本机可用时直接进入组网流程，否则进入可登录状态。
   */
  useEffect(() => {
    if (screen !== 'connect') return
    // 恢复上次会话的探测还没结束时先不自动检测，避免用旧（组网）地址误触发。
    if (restoring) return
    const raw = serverUrl.trim()
    connectDetectAbort.current?.abort()
    const controller = new AbortController()
    connectDetectAbort.current = controller
    resetMeshRun(true)
    activeBase.current = ''
    setSelectedAddress('')
    setMeshAdvertised(false)
    setMeshCompleted(false)
    setConnectPhase('idle')
    if (!raw) return () => { controller.abort() }

    setConnectPhase('detecting')
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const normalized = await selectServer(raw, addressMode, allowUntrusted, controller.signal)
          if (controller.signal.aborted) return
          saveServerPolicy(normalized, allowUntrusted && normalized.startsWith('https:'))
          setSelectedAddress(normalized)
          activeBase.current = normalized
          const mesh = await detectMeshSupport(normalized, controller.signal)
          if (controller.signal.aborted) return
          setMeshAdvertised(mesh)
          if (mesh && easyTier.supported()) {
            setConnectPhase('meshing')
            startAutoMesh(normalized)
          } else {
            setConnectPhase('ready')
          }
        } catch (detectError) {
          if (controller.signal.aborted) return
          setConnectPhase('failed')
          setError(statusMessage(detectError))
        }
      })()
    }, 600)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [serverUrl, addressMode, allowUntrusted, screen, detectNonce, restoring])

  useEffect(() => () => {
    meshRun.current += 1
    if (meshTimer.current !== null) window.clearInterval(meshTimer.current)
  }, [])

  const persistSession = (nextSession: Session) => {
    sessionRef.current = nextSession
    activeBase.current = nextSession.serverUrl
    setCustomApiUrl(nextSession.serverUrl)
    setCustomSocketUrl(nextSession.serverUrl)
    saveAuthTokens(nextSession.accessToken, nextSession.refreshToken)
    resetSessionExpired()
    useAuthStore.getState().login({ ...nextSession.user, id: String(nextSession.user.id) })
    useAuthStore.getState().markAuthResolved()
    useSystemSettingsStore.getState().invalidate()
    void useSystemSettingsStore.getState().fetchSettings()
    // 组网转发地址只在本机生效：输入框与「记住的服务器」保留用户填写的隧道链接。
    const displayServerUrl = isMeshLoopbackUrl(nextSession.serverUrl)
      ? (readTunnelLink() || nextSession.serverUrl)
      : nextSession.serverUrl
    localStorage.setItem(SERVER_KEY, displayServerUrl)
    localStorage.setItem(SESSION_KEY, JSON.stringify(nextSession))
    setServerUrl(displayServerUrl)
    setSession(nextSession)
  }

  const verifyOrRefreshSession = async (storedSession: Session): Promise<Session> => {
    await applyServerPolicy(storedSession.serverUrl, readServerPolicy(storedSession.serverUrl))
    let activeSession = storedSession
    setCustomApiUrl(storedSession.serverUrl)
    setCustomSocketUrl(storedSession.serverUrl)
    saveAuthTokens(getAccessToken() || storedSession.accessToken, getRefreshToken() || storedSession.refreshToken)
    let response = await request('/api/auth/me', {}, activeSession)

    if ((response.status === 401 || response.status === 403) && activeSession.refreshToken) {
      const refreshResponse = await fetch(connectionUrl(`${activeSession.serverUrl}/api/auth/refresh`), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken: activeSession.refreshToken }),
      })
      const refreshData = (await refreshResponse.json().catch(() => ({}))) as AuthResponse
      if (!refreshResponse.ok || !refreshData.success || !refreshData.accessToken) {
        throw new Error(refreshData.message || '登录状态已过期，请重新登录')
      }
      activeSession = { ...activeSession, accessToken: refreshData.accessToken }
      response = await request('/api/auth/me', {}, activeSession)
    }

    const data = (await response.json().catch(() => ({}))) as AuthResponse
    if (!response.ok || !data.success || !data.user) {
      throw new Error(data.message || '登录状态已过期，请重新登录')
    }
    return { ...activeSession, accessToken: getAccessToken(), refreshToken: getRefreshToken(), user: data.user }
  }

  /** 上次登录状态已失效时，用保存的账号密码（游客则重新领取游客令牌）在组网上重新登录。 */
  const loginAgainAfterMesh = async (previous: Session, meshUrl: string, tunnelBase: string): Promise<Session> => {
    const guest = previous.user.role === 'guest'
    const saved = listSavedServers().find(server => server.resolvedUrl === tunnelBase &&
      (guest ? server.loginMode === 'guest' : server.loginMode === 'account' && server.username === previous.user.username))
    const guestLogin = guest || saved?.loginMode === 'guest'
    let credentials: { username: string; password: string } | null = null
    if (!guestLogin) {
      const username = (saved?.username || previous.user.username || '').trim()
      const password = saved?.hasPassword ? await readSavedPassword(saved) : ''
      if (!username || !password) throw new Error('上次的登录状态已失效，请重新输入密码登录')
      credentials = { username, password }
    }
    const response = await fetch(connectionUrl(`${meshUrl}${guestLogin ? '/api/auth/guest' : '/api/auth/login'}`), {
      method: 'POST', credentials: 'include', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: guestLogin ? '{}' : JSON.stringify(credentials),
      signal: AbortSignal.timeout(15000),
    })
    const data = (await response.json().catch(() => ({}))) as AuthResponse
    if (!response.ok || !data.success || !data.user || !data.accessToken) throw new Error(data.message || `登录失败 (${response.status})`)
    return { serverUrl: meshUrl, accessToken: data.accessToken, refreshToken: data.refreshToken || '', user: data.user }
  }

  /**
   * 启动时保存的上次会话：服务端支持自动组网时，组网完成后自动恢复上次的账号并进入房间列表。
   * 先用上次的 token 验证/续签，失效时用保存的账号密码（或游客身份）重新登录。
   */
  const resumeSessionAtBase = async (generation: number, previous: Session, baseUrl: string) => {
    const tunnelBase = normalizeTunnel(readTunnelLink()) || normalizeTunnel(previous.serverUrl)
    loginInFlight.current = true
    try {
      let restored: Session
      try {
        restored = await verifyOrRefreshSession({ ...previous, serverUrl: baseUrl })
      } catch {
        restored = await loginAgainAfterMesh(previous, baseUrl, tunnelBase)
      }
      if (meshRun.current !== generation) return
      persistSession(restored)
      recreateSocket()
      setScreen('rooms')
      await Promise.all([loadRooms(restored), loadPublicSettings(restored)])
    } catch (resumeError) {
      if (meshRun.current !== generation) return
      // 自动恢复失败：留在连接页，仍可手动登录。
      setConnectPhase('ready')
      setError(statusMessage(resumeError))
    } finally {
      loginInFlight.current = false
      const pending = pendingBase.current
      pendingBase.current = null
      if (pending && meshRun.current === generation) {
        await activateBase(pending.url, pending.allow)
      }
    }
  }

  useEffect(() => {
    if (restoreStarted.current) return
    restoreStarted.current = true
    void Promise.resolve().then(retryPendingCredentialRemovals).catch(() => console.warn('待清除凭据补删失败'))
    if (!previousSession) {
      setRestoring(false)
      return
    }
    // EasyTier：上次连接落在组网本机转发地址时，先退回记住的隧道链接再恢复会话。
    const storedTunnel = normalizeTunnel(readTunnelLink())
    let restoreSession = previousSession
    if (isMeshLoopbackUrl(previousSession.serverUrl)) {
      if (!storedTunnel) {
        localStorage.removeItem(SESSION_KEY)
        clearAuthTokens()
        useAuthStore.getState().logout()
        resetSocket()
        setCustomApiUrl('')
        setCustomSocketUrl('')
        sessionRef.current = null
        setSession(null)
        setScreen('connect')
        setRestoring(false)
        setError('上次使用的是 EasyTier 组网地址，但未记住隧道链接，请重新填写服务器地址')
        return
      }
      restoreSession = { ...previousSession, serverUrl: storedTunnel }
      setServerUrl(storedTunnel)
      localStorage.setItem(SESSION_KEY, JSON.stringify(restoreSession))
    }
    if (!savedServers.length) {
      const { serverUrl: address, user } = restoreSession
      const loginMode = user.role === 'guest' ? 'guest' : 'account'
      void rememberServer({
        address, resolvedUrl: address, addressMode: 'auto', allowUntrusted: readServerPolicy(address),
        loginMode, username: loginMode === 'guest' ? '' : user.username,
      }).then(setSavedServers).catch(() => console.warn('候选服务器保存失败'))
    }

    void (async () => {
      try {
        await applyServerPolicy(restoreSession.serverUrl, readServerPolicy(restoreSession.serverUrl))
        // 启动时先探测服务端是否支持自动组网：支持就回连接页完整走一遍组网，
        // 组网完成后用上次的账号自动进入房间列表（见 resumeSessionAfterMesh）。
        if (easyTier.supported() && await detectMeshSupport(restoreSession.serverUrl)) {
          pendingResume.current = restoreSession
          sessionRef.current = null
          activeBase.current = ''
          setSession(null)
          resetSocket()
          setCustomApiUrl(restoreSession.serverUrl)
          setCustomSocketUrl(restoreSession.serverUrl)
          setConnectPhase('idle')
          setServerUrl(restoreSession.serverUrl)
          setScreen('connect')
          setRestoring(false)
          return
        }
        const restoredSession = await verifyOrRefreshSession(restoreSession)
        persistSession(restoredSession)
        setScreen('rooms')
        await Promise.all([loadRooms(restoredSession), loadPublicSettings(restoredSession)])
      } catch (restoreError) {
        if (restoreError instanceof TypeError) {
          persistSession(restoreSession)
          setScreen('rooms')
          setError('已保留上次的服务器设置，但当前无法连接服务器')
        } else {
          localStorage.removeItem(SESSION_KEY)
          sessionRef.current = null
          setSession(null)
          setScreen('connect')
          setError(statusMessage(restoreError))
        }
      } finally {
        setRestoring(false)
      }
    })()
  }, [])


  const cancelPasswordRead = () => {
    ++passwordRead.current
    setReadingSavedPassword(false)
  }

  const clearServerSelection = () => {
    connectionAttempt.current?.abort()
    cancelPasswordRead()
    pendingResume.current = null
    setError('')
    setSelectedAddress('')
    setSelectedCandidateId(null)
    if (savedPasswordUrl.current) {
      savedPasswordUrl.current = ''
      passwordCandidateId.current = null
      setPassword('')
    }
  }

  /** 候选的证书例外只在该 origin 的例外仍有效时生效：撤销后不能被旧候选重新打开。 */
  const candidateAllowsUntrusted = (entry: SavedServer) => entry.allowUntrusted && readServerPolicy(entry.resolvedUrl)

  const applySavedServer = async (entry: SavedServer) => {
    connectionAttempt.current?.abort()
    const read = ++passwordRead.current
    pendingResume.current = null
    savedPasswordUrl.current = ''
    passwordCandidateId.current = null
    setServerUrl(entry.address)
    setAddressMode(entry.addressMode)
    setAllowUntrusted(candidateAllowsUntrusted(entry))
    setMode(entry.loginMode)
    setUsername(entry.username)
    setPassword('')
    setShowPassword(false)
    setSelectedAddress(entry.resolvedUrl)
    setSelectedCandidateId(entry.id)
    setServerMenuOpen(false)
    setPendingDeleteId(null)
    setError('')
    setReadingSavedPassword(entry.hasPassword)
    const secret = await readSavedPassword(entry)
    if (read !== passwordRead.current) return
    savedPasswordUrl.current = secret ? entry.resolvedUrl : ''
    passwordCandidateId.current = secret ? entry.id : null
    setPassword(secret)
    setReadingSavedPassword(false)
  }

  const deleteSavedServer = async (id: string) => {
    setPendingDeleteId(null)
    if (id === selectedCandidateId || id === passwordCandidateId.current) {
      cancelPasswordRead()
      savedPasswordUrl.current = ''
      passwordCandidateId.current = null
      setPassword('')
    }
    if (id === selectedCandidateId) {
      setSelectedAddress('')
      setSelectedCandidateId(null)
    }
    setSavedServers(servers => servers.filter(server => server.id !== id))
    try {
      setSavedServers(await removeSavedServer(id))
    } catch {
      setSavedServers(listSavedServers())
      console.warn('候选服务器删除失败')
    }
  }

  const handleLogin = async (event: FormEvent) => {
    event.preventDefault()
    if (loading || readingSavedPassword) return
    // 还没检测，或服务连接通道不可用导致检测/登录失败：按钮是「连接并检测」，点它重新走自动检测。
    if (connectPhase === 'idle' || connectPhase === 'failed') {
      setError('')
      if (!serverUrl.trim()) { setError('请输入服务端地址'); return }
      setDetectNonce(value => value + 1)
      return
    }
    // 自动检测完成（支持组网时还需组网完成）之前，按钮不可操作。
    if (connectPhase !== 'ready') return
    setError('')
    setLoading(true)
    const attempt = new AbortController()
    connectionAttempt.current?.abort()
    connectionAttempt.current = attempt
    const tunnelBase = selectedAddress
    const candidate = savedServers.find(server => server.id === selectedCandidateId && server.resolvedUrl === tunnelBase)
    let fetchingCandidate = false
    loginInFlight.current = true
    try {
      resetSocket()
      // 组网完成后登录走本机转发地址；否则直接走已检测通过的隧道链接。
      const normalizedServer = activeBase.current || tunnelBase
      if (!normalizedServer) throw new Error('请输入服务端地址')
      clearAuthTokens()
      setCustomApiUrl(normalizedServer)
      setCustomSocketUrl(normalizedServer)
      resetSessionExpired()
      if (savedPasswordUrl.current && savedPasswordUrl.current !== tunnelBase) {
        savedPasswordUrl.current = ''
        setPassword('')
        if (mode === 'account') throw new Error('请输入用户名和密码')
      }
      if (mode === 'account' && (!username.trim() || !password)) {
        throw new Error('请输入用户名和密码')
      }

      const endpoint = mode === 'guest' ? '/api/auth/guest' : '/api/auth/login'
      const loginUrl = `${normalizedServer}${endpoint}`
      const transportUrl = connectionUrl(loginUrl)
      fetchingCandidate = Boolean(candidate)
      const response = await fetch(transportUrl, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: mode === 'guest' ? '{}' : JSON.stringify({ username: username.trim(), password }),
        // 带密码的请求不跟随重定向：307/308 会把请求体原样转发到 Location 指向的其他服务器。
        redirect: mode === 'guest' ? 'follow' : 'error',
        signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(15000)]),
      })
      if (candidate && transportUrl !== loginUrl && response.status === 502) {
        // 安卓通道返回固定错误正文，鸿蒙通道返回空正文。
        const body = (await response.clone().text()).trim()
        if (!body || body === '服务器连接失败') throw new Error('本地服务器连接通道不可用')
      }
      const data = (await response.json().catch(() => ({}))) as AuthResponse
      attempt.signal.throwIfAborted()
      fetchingCandidate = false
      if (!response.ok || !data.success || !data.user || !data.accessToken) {
        throw new Error(data.message || `登录失败 (${response.status})`)
      }

      attempt.signal.throwIfAborted()
      const nextSession: Session = {
        serverUrl: normalizedServer,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken || '',
        user: data.user,
      }
      persistSession(nextSession)
      // 表单密码此后绑定到实际登录的服务器：换地址时会被清空，不会发往别处。
      // 已有同一账号的候选时立即绑定，不等后台保存完成（期间退出并删除候选也能清掉表单密码）。
      if (mode === 'account') {
        savedPasswordUrl.current = tunnelBase
        passwordCandidateId.current = savedServers.find(server => server.resolvedUrl === tunnelBase &&
          server.loginMode === 'account' && server.username === username.trim())?.id ?? null
      }
      const entry = {
        address: serverUrl.trim(), resolvedUrl: tunnelBase, addressMode, allowUntrusted,
        loginMode: mode, username: mode === 'account' ? username.trim() : '',
      }
      void rememberServer(entry, mode === 'account' ? password : undefined).then(servers => {
        setSavedServers(servers)
        const saved = servers.find(server => server.resolvedUrl === entry.resolvedUrl &&
          server.loginMode === entry.loginMode && server.username === entry.username)
        if (saved && mode === 'account' && passwordCandidateId.current === null &&
            savedPasswordUrl.current === entry.resolvedUrl) passwordCandidateId.current = saved.id
        if (!attempt.signal.aborted) setSelectedCandidateId(saved?.id ?? null)
      }).catch(() => console.warn('候选服务器保存失败'))
      setScreen('rooms')
      await Promise.all([loadRooms(nextSession), loadPublicSettings(nextSession)])
      // 支持自动组网时，检测阶段启动的组网主循环会继续守护本机转发地址（自愈重连）。
    } catch (requestError) {
      // 连接通道 / 网络层失败（不是服务端明确拒绝）：回到「连接并检测」，用户可重新触发检测，不会卡在登录按钮上。
      if (!attempt.signal.aborted && (
        requestError instanceof TypeError ||
        (requestError instanceof Error && (requestError.name === 'TimeoutError' || requestError.message === '本地服务器连接通道不可用'))
      )) {
        setConnectPhase('failed')
      }
      setError(statusMessage(requestError))
    } finally {
      setLoading(false)
      loginInFlight.current = false
      const pending = pendingBase.current
      pendingBase.current = null
      if (pending && meshRun.current > 0) {
        void activateBase(pending.url, pending.allow).then(applied => {
          if (applied && sessionRef.current) void Promise.all([loadRooms(sessionRef.current), loadPublicSettings(sessionRef.current)])
        }).catch(() => {})
      }
    }
  }

  const handleOpenRoom = async (room: Room) => {
    if (!session) return
    setOpeningRoom(room.roomId)
    setError('')
    try {
      navigate(`/room/${encodeURIComponent(room.roomId)}`, { state: { name: room.name, hasPassword: room.hasPassword } })
    } catch (openError) {
      setError(statusMessage(openError))
      setOpeningRoom(null)
    }
  }

  const handleCreateRoom = async (event: FormEvent) => {
    event.preventDefault()
    if (!session || !canCreateRoom) return
    if (!Number.isFinite(maxViewers) || maxViewers < 1 || maxViewers > 100) {
      setError('房间人数必须在 1 到 100 之间')
      return
    }

    setCreating(true)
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
      navigate(`/room/${encodeURIComponent(roomId)}`, { state: { asHost: true, name: roomName.trim() } })
    } catch (createError) {
      setError(statusMessage(createError))
      setOpeningRoom(null)
    } finally {
      setCreating(false)
    }
  }

  const resetConnection = () => {
    connectionAttempt.current?.abort()
    cancelPasswordRead()
    resetMeshRun(true)
    pendingResume.current = null
    activeBase.current = ''
    sessionRef.current = null
    if (session) void revokeServerConnection(session.serverUrl)
    useSystemSettingsStore.getState().invalidate()
    resetSocket()
    clearAuthTokens()
    useAuthStore.getState().logout()
    localStorage.removeItem(SESSION_KEY)
    setSession(null)
    setRooms([])
    setError('')
    setSelectedAddress('')
    setSelectedCandidateId(null)
    setServerMenuOpen(false)
    setPendingDeleteId(null)
    setShowPassword(false)
    setScreen('connect')
    navigate('/', { replace: true })
  }

  const globalAppearance = isGlobalAppearanceRuntime()
  const roomContent = activeRoomId && session && !restoring ? (
    <Suspense fallback={<main className="mobile-loading"><RefreshCw className="spin" /><span>正在打开房间</span></main>}>
      <MobileRoom key={activeRoomId} roomId={activeRoomId}
        onLeave={() => navigate('/', { replace: true })} />
    </Suspense>
  ) : null
  if (roomContent && !globalAppearance) return roomContent

  return (
    <MobileAppearance global={globalAppearance} room={!!roomContent}>
      {roomContent || <>
      <header className="brand-bar">
        <BilibiliAccount />
        <div className="brand-identity"><AppIcon /><div>
          <div className="brand-name">ZViewer</div>
          <div className="brand-subtitle">移动端</div>
        </div></div>
        <div className={`connection-pill ${connected ? 'is-connected' : ''}`} role="status"
          aria-label={restoring ? '正在连接服务器' : connected ? '服务器已连接' : '服务器未连接'}
          title={`${restoring ? '正在连接服务器' : connected ? '服务器已连接' : '服务器未连接'}${session && readServerPolicy(session.serverUrl) ? ' · 证书例外' : ''}`}>
          {connected ? <Wifi size={20} aria-hidden="true" /> : <WifiOff size={20} aria-hidden="true" />}
        </div>
      </header>
      <AboutApp />

      {screen === 'connect' ? (
        <section className="connect-view">
          <div className="intro-copy">
            <h1>连接服务器</h1>
          </div>

          <form className="login-panel" onSubmit={handleLogin}>
            <div className="field-label-row">
              <label className="field-label" htmlFor="server-url">服务端地址</label>
              {meshAdvertised && easyTier.supported() && (
                <span className={`mesh-badge${meshCompleted ? ' is-done' : ''}`} role="status">
                  {meshCompleted ? '组网完成' : '自动组网'}
                </span>
              )}
            </div>
            <div className="input-shell">
              <Server size={19} />
              <input
                id="server-url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="例如 192.168.1.10:3333"
                value={serverUrl}
                disabled={loading}
                onChange={(event) => { clearServerSelection(); setServerUrl(event.target.value); setAllowUntrusted(readServerPolicy(event.target.value)) }}
              />
              <button className="icon-button server-candidate-toggle" type="button" aria-label="选择已保存的服务器"
                aria-expanded={serverMenuOpen} disabled={loading}
                onClick={() => { setServerMenuOpen(!serverMenuOpen); setPendingDeleteId(null) }}>
                <ChevronDown size={19} aria-hidden="true" />
              </button>
            </div>
            {serverMenuOpen && (
              <ul className="server-candidates">
                {!savedServers.length && <li className="server-candidates-empty">暂无已保存的服务器，登录成功后会自动保存</li>}
                {savedServers.map(entry => {
                  const selected = selectedCandidateId === entry.id
                  return (
                    <li className="server-candidate" key={entry.id}>
                      {pendingDeleteId === entry.id ? (
                        <div className="server-candidate-confirm">
                          <span>删除后不再保存此服务器的账号密码</span>
                          <button type="button" disabled={loading} onClick={() => deleteSavedServer(entry.id)}>删除</button>
                          <button type="button" disabled={loading} onClick={() => setPendingDeleteId(null)}>取消</button>
                        </div>
                      ) : (
                        <>
                          <button className="server-candidate-main" type="button" aria-pressed={selected}
                            disabled={loading} onClick={() => applySavedServer(entry)}>
                            <span>{entry.resolvedUrl}</span>
                            <small className="server-candidate-meta">
                              {entry.loginMode === 'guest' ? '游客' : `账号 ${entry.username}`}
                              {candidateAllowsUntrusted(entry) && ' · 证书例外'}
                            </small>
                            {selected && <Check size={17} aria-hidden="true" />}
                          </button>
                          <button className="icon-button server-candidate-delete" type="button" disabled={loading}
                            aria-label={`删除 ${entry.resolvedUrl} 的保存信息`} onClick={() => setPendingDeleteId(entry.id)}>
                            <Trash2 size={17} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            <label className="field-label" htmlFor="address-mode">连接模式</label>
            <div className="input-shell connection-mode-field">
              <Globe2 size={19} aria-hidden="true" />
              <select id="address-mode" value={addressMode} disabled={loading} onChange={event => { clearServerSelection(); setAddressMode(event.target.value as 'auto' | 'custom') }}>
                <option value="auto">自动（优先 HTTPS）</option><option value="custom">自定义完整地址</option>
              </select>
              <ChevronDown size={18} aria-hidden="true" />
            </div>
            <label className="connection-certificate-option"><input type="checkbox" checked={allowUntrusted} disabled={loading} onChange={event => { clearServerSelection(); setAllowUntrusted(event.target.checked) }} /><span>允许此服务器使用不受信任的证书</span></label>
            {allowUntrusted && <p className="field-label connection-certificate-note">仅为当前服务器启用证书例外；独立语音服务器仍验证证书。</p>}
            {selectedAddress && <p className="field-label">连接地址：{selectedAddress}</p>}
            <div className="mode-switch" role="tablist" aria-label="登录方式">
              <button
                type="button"
                className={mode === 'account' ? 'active' : ''}
                onClick={() => setMode('account')}
              >
                <UserRound size={17} />账号登录
              </button>
              <button
                type="button"
                className={mode === 'guest' ? 'active' : ''}
                onClick={() => setMode('guest')}
              >
                <Globe2 size={17} />游客进入
              </button>
            </div>

            {mode === 'account' ? (
              <div className="credential-fields">
                <label className="field-label" htmlFor="username">用户名</label>
                <div className="input-shell">
                  <UserRound size={19} />
                  <input
                    id="username"
                    autoCapitalize="none"
                    autoComplete="username"
                    placeholder="用户名"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </div>
                <label className="field-label" htmlFor="password">密码</label>
                <div className="input-shell">
                  <LockKeyhole size={19} />
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="密码"
                    value={password}
                    onChange={(event) => { cancelPasswordRead(); setPassword(event.target.value) }}
                  />
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((value) => !value)}
                  >
                    {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                  </button>
                </div>
              </div>
            ) : (
              <div className="guest-note">
                <ShieldCheck size={22} />
                <div>
                  <strong>以 guest 身份进入</strong>
                  <span>可以浏览和加入房间，部分管理功能不可用。</span>
                </div>
              </div>
            )}

            {error && <div className="error-banner">{error}</div>}

            <button className="primary-button" type="submit"
              disabled={loading || readingSavedPassword || connectPhase === 'detecting' || connectPhase === 'meshing'}>
              {loading || connectPhase === 'detecting' || connectPhase === 'meshing'
                ? <RefreshCw className="spin" size={19} />
                : connectPhase === 'ready' ? <LogIn size={19} /> : <RefreshCw size={19} />}
              {loading ? '正在连接'
                : connectPhase === 'detecting' ? '检测中'
                : connectPhase === 'meshing' ? '组网中'
                : connectPhase === 'ready'
                  ? (mode === 'guest' ? '游客登录' : '登录并选择房间')
                  : '连接并检测'}
              {!loading && connectPhase === 'ready' && <ArrowRight size={19} />}
            </button>
            {loading && <button type="button" className="field-label" onClick={() => connectionAttempt.current?.abort()}>取消连接</button>}
          </form>

          <div className="security-note">
            <ShieldCheck size={16} aria-hidden="true" /><span>推荐使用 HTTPS 服务地址；局域网测试可使用 HTTP。</span>
          </div>
        </section>
      ) : (
        <section className="rooms-view">
          <div className="rooms-toolbar">
            <button className="icon-button back-button" type="button" onClick={resetConnection} aria-label="更换服务器">
              <ArrowLeft size={21} />
            </button>
            <div className="server-summary">
              <span>{session?.user.username}</span>
              <small>{session?.serverUrl}</small>
              {session && readServerPolicy(session.serverUrl) && <button type="button" className="text-xs" onClick={() => { saveServerPolicy(session.serverUrl, false); setAllowUntrusted(false); setSelectedAddress(''); resetConnection() }}>证书例外已启用 · 撤销并断开</button>}
            </div>
            <button
              className="icon-button refresh-button"
              type="button"
              onClick={() => void loadRooms()}
              disabled={roomsLoading}
              aria-label="刷新房间"
            >
              <RefreshCw className={roomsLoading ? 'spin' : ''} size={20} />
            </button>
          </div>

          {session?.user.role !== 'guest' && !canCreateRoom && (
            <div className="permission-note">服务器当前仅允许管理员创建房间，请在后台开启“所有用户”权限。</div>
          )}

          {error && <div className="error-banner room-error">{error}</div>}

          <div className="rooms-group">
          <div className="rooms-heading">
            <div>
              <span className="eyebrow">在线放映室</span>
              <h1>选择房间</h1>
            </div>
            <div className="rooms-heading-actions">
              {session?.user.role !== 'guest' && (
                <button
                  className="create-room-button"
                  type="button"
                  disabled={!canCreateRoom}
                  onClick={() => setCreateOpen(true)}
                  title={canCreateRoom ? '创建房间' : '服务器当前仅允许管理员创建房间'}
                >
                  <Plus size={18} />
                  创建
                </button>
              )}
              <span className="room-count">{rooms.length}</span>
            </div>
          </div>

          <div className="room-list">
            {roomsLoading && rooms.length === 0 ? (
              <div className="empty-state"><RefreshCw className="spin" size={28} /><span>正在获取房间</span></div>
            ) : rooms.length === 0 ? (
              <div className="empty-state"><UsersRound size={30} /><strong>当前没有开放房间</strong><span>稍后刷新，或由管理员创建房间。</span></div>
            ) : (
              rooms.map((room) => (
                <button
                  className="room-row"
                  key={room.roomId}
                  type="button"
                  onClick={() => void handleOpenRoom(room)}
                  disabled={openingRoom !== null}
                >
                  <div className={`room-status ${room.sharerOnline ? 'online' : ''}`}>
                    {room.sharerOnline ? <CheckCircle2 size={20} /> : <UsersRound size={20} />}
                  </div>
                  <div className="room-copy">
                    <div className="room-title-line">
                      <strong>{room.name || `房间 ${room.roomId}`}</strong>
                      {room.hasPassword && <LockKeyhole size={14} />}
                    </div>
                    <div className="room-meta">
                      <span>{room.mode === 'screen-share' ? '屏幕共享' : room.mode === 'listen-together' ? '一起听' : '同步观影'}</span>
                      <span>{room.viewerCount}/{room.maxViewers} 人</span>
                      {room.requireApproval && <span>需批准</span>}
                    </div>
                  </div>
                  {openingRoom === room.roomId ? <RefreshCw className="spin" size={20} /> : <ArrowRight size={20} />}
                </button>
              ))
            )}
          </div>
          </div>

        </section>
      )}
      {screen === 'rooms' && createOpen && (
        <div className="sheet-backdrop" role="presentation" onClick={() => !creating && setCreateOpen(false)}>
          <form className="create-sheet" role="dialog" aria-modal="true" aria-labelledby="create-room-title" onSubmit={handleCreateRoom} onClick={(event) => event.stopPropagation()}>
            <div className="sheet-header">
              <div>
                <span className="eyebrow">新的放映室</span>
                <h2 id="create-room-title">创建房间</h2>
              </div>
              <button className="icon-button" type="button" disabled={creating} onClick={() => setCreateOpen(false)} aria-label="关闭">
                <X size={21} />
              </button>
            </div>

            <label className="field-label" htmlFor="room-name">房间名称</label>
            <div className="input-shell compact-input">
              <UsersRound size={18} />
              <input id="room-name" value={roomName} onChange={(event) => setRoomName(event.target.value)} placeholder="留空将自动生成" maxLength={80} />
            </div>

            <span className="field-label mode-label">房间模式</span>
            <div className="room-mode-grid">
              <button type="button" className={roomMode === 'watch-together' ? 'active' : ''} onClick={() => setRoomMode('watch-together')}>
                <MonitorPlay size={20} /><span>一起看</span>
              </button>
              {screenShareCapability?.video && <button type="button" className={roomMode === 'screen-share' ? 'active' : ''} onClick={() => setRoomMode('screen-share')}>
                <Cast size={20} /><span>投屏</span>
              </button>}
              <button type="button" className={roomMode === 'listen-together' ? 'active' : ''} onClick={() => setRoomMode('listen-together')}>
                <Music2 size={20} /><span>一起听</span>
              </button>
            </div>

            <div className="create-form-grid">
              <div>
                <label className="field-label" htmlFor="room-password">房间密码</label>
                <div className="input-shell compact-input">
                  <LockKeyhole size={18} />
                  <input id="room-password" type="password" value={roomPassword} onChange={(event) => setRoomPassword(event.target.value)} placeholder="可选" />
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="max-viewers">人数上限</label>
                <div className="input-shell compact-input">
                  <UsersRound size={18} />
                  <input id="max-viewers" type="number" min="1" max="100" value={maxViewers} onChange={(event) => setMaxViewers(Number(event.target.value))} />
                </div>
              </div>
            </div>

            <label className="approval-row">
              <span><strong>入房需要批准</strong><small>观众加入前由房主确认</small></span>
              <input type="checkbox" checked={requireApproval} onChange={(event) => setRequireApproval(event.target.checked)} />
              <span className="switch-track" aria-hidden="true"><span /></span>
            </label>

            <button className="primary-button sheet-submit" type="submit" disabled={creating || !connected}>
              {creating ? <RefreshCw className="spin" size={19} /> : <Plus size={19} />}
              {creating ? '正在创建' : '创建并进入房间'}
              {!creating && <ArrowRight size={19} />}
            </button>
          </form>
        </div>
      )}
      </>}
    </MobileAppearance>
  )
}
