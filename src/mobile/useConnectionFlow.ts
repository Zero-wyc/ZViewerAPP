import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { apiFetch, clearAuthTokens, getAccessToken, getLogicalApiUrl, getRefreshToken, refreshAccessToken, resetSessionExpired, saveAuthTokens, setCustomApiUrl, setCustomSocketUrl } from '@/lib/api'
import { useAuthStore } from '@/store/authStore'
import { useSocket, resetSocket, recreateSocket } from '@/hooks/useSocket'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'
import { applyServerPolicy, isActiveChannelAlive, probeServerAddress, rebindActiveServerPolicy, requestOriginalServer, selectServer, shouldRebindLoopbackOnResume, connectionUrl, readServerPolicy, saveServerPolicy, revokeServerConnection } from '../platform/serverConnection'
import { appLifecycle } from '../platform/lifecycle'
import { normalizeServerUrl } from './serverUrl'
import { listSavedServers, readSavedPassword, rememberServer, removeSavedServer, retryPendingCredentialRemovals, type SavedServer } from './savedServers'
import { easyTier } from '../platform/easytier'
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
} from './easytierMesh'

export type LoginMode = 'account' | 'guest'
export type Screen = 'connect' | 'rooms'
export type ConnectPhase = 'idle' | 'detecting' | 'meshing' | 'ready' | 'failed'
export type RoomMode = 'watch-together' | 'listen-together' | 'screen-share'

export interface AuthUser {
  id: number
  username: string
  role: 'root' | 'admin' | 'user' | 'guest'
}

export interface AuthResponse {
  success: boolean
  message?: string
  accessToken?: string
  refreshToken?: string
  user?: AuthUser
}

export interface Room {
  roomId: string
  name: string
  viewerCount: number
  maxViewers: number
  hasPassword: boolean
  requireApproval: boolean
  sharerOnline: boolean
  mode?: string
}

export interface Session {
  serverUrl: string
  accessToken: string
  refreshToken: string
  user: AuthUser
}

export interface PublicSettings {
  roomCreationMode: 'admin-only' | 'all-users'
  easytierAutoMesh?: boolean
}

const SERVER_KEY = 'zviewer-mobile-server'
const SESSION_KEY = 'zviewer-mobile-session'
const MESH_DIRECT_LOGIN_TIMEOUT_MS = 20_000

export function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

export function statusMessage(error: unknown): string {
  if (error instanceof TypeError) return error.message?.startsWith('原地址不可达') ? error.message : '无法连接服务器，请检查地址、网络或跨域设置'
  if (error instanceof Error) return error.message
  return '发生未知错误'
}

export interface MeshHintAuthPlan {
  token: string
  refresh: boolean
  allowGuest: boolean
}

/** Decide which identity may read a mesh hint before making any network call. */
export function meshHintAuthPlan(
  base: string,
  sessionServer: string | undefined,
  logicalApi: string,
  accessToken: string,
  refreshToken: string,
  role: AuthUser['role'] | undefined,
): MeshHintAuthPlan {
  const normalize = (raw: string) => {
    try { return normalizeServerUrl(raw.trim()) } catch { return '' }
  }
  const sameServer = Boolean(sessionServer) && normalize(sessionServer || '') === normalize(base) && normalize(logicalApi) === normalize(base)
  const accountSession = sameServer && role !== undefined && role !== 'guest'
  return {
    token: sameServer ? accessToken : '',
    refresh: sameServer && !accessToken && Boolean(refreshToken),
    allowGuest: !accountSession,
  }
}

export interface ConnectionFlow {
  socket: ReturnType<typeof useSocket>['socket']
  connected: boolean
  screen: Screen
  setScreen: (value: Screen) => void
  serverUrl: string
  setServerUrl: (value: string) => void
  addressMode: 'auto' | 'custom'
  setAddressMode: (value: 'auto' | 'custom') => void
  allowUntrusted: boolean
  setAllowUntrusted: (value: boolean) => void
  selectedAddress: string
  setSelectedAddress: (value: string) => void
  savedServers: SavedServer[]
  setSavedServers: React.Dispatch<React.SetStateAction<SavedServer[]>>
  serverMenuOpen: boolean
  setServerMenuOpen: (value: boolean) => void
  selectedCandidateId: string | null
  setSelectedCandidateId: (value: string | null) => void
  pendingDeleteId: string | null
  setPendingDeleteId: (value: string | null) => void
  readingSavedPassword: boolean
  mode: LoginMode
  setMode: (value: LoginMode) => void
  username: string
  setUsername: (value: string) => void
  password: string
  setPassword: (value: string) => void
  showPassword: boolean
  setShowPassword: (value: boolean) => void
  session: Session | null
  rooms: Room[]
  setRooms: React.Dispatch<React.SetStateAction<Room[]>>
  loading: boolean
  roomsLoading: boolean
  openingRoom: string | null
  setOpeningRoom: (value: string | null) => void
  restoring: boolean
  publicSettings: PublicSettings
  error: string
  setError: (value: string) => void
  connectPhase: ConnectPhase
  meshAdvertised: boolean
  meshCompleted: boolean
  canCreateRoom: boolean
  request: (path: string, init?: RequestInit, activeSession?: Session | null) => Promise<Response>
  loadRooms: (activeSession?: Session | null) => Promise<void>
  loadPublicSettings: (activeSession?: Session | null) => Promise<boolean>
  handleLogin: (event: FormEvent) => Promise<void>
  handleDirectMeshLogin: () => void
  applySavedServer: (entry: SavedServer) => Promise<void>
  clearServerSelection: () => void
  deleteSavedServer: (id: string) => Promise<void>
  resetConnection: () => void
  cancelConnection: () => void
  cancelPasswordRead: () => void
  candidateAllowsUntrusted: (entry: SavedServer) => boolean
}

export function useConnectionFlow(): ConnectionFlow {
  const navigate = useNavigate()
  const location = useLocation()
  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const { socket, connected } = useSocket()
  const authUser = useAuthStore(s => s.user)
  const previousSession = useMemo(readSession, [])
  const [screen, setScreen] = useState<Screen>('connect')
  const [serverUrl, setServerUrl] = useState(previousSession?.serverUrl || localStorage.getItem(SERVER_KEY) || '')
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
  const [error, setError] = useState('')
  const restoreStarted = useRef(false)
  const [connectPhase, setConnectPhase] = useState<ConnectPhase>('idle')
  const [detectNonce, setDetectNonce] = useState(0)
  const [meshAdvertised, setMeshAdvertised] = useState(false)
  const [meshCompleted, setMeshCompleted] = useState(false)
  const sessionRef = useRef<Session | null>(previousSession)
  const activeBase = useRef('')
  const logicalBase = useRef('')
  const connectDetectAbort = useRef<AbortController | null>(null)
  const meshRun = useRef(0)
  const meshTimer = useRef<number | null>(null)
  const meshDeadlineTimer = useRef<number | null>(null)
  const loginInFlight = useRef<Set<symbol>>(new Set())
  const resumeEpoch = useRef(0)
  const resumeAbort = useRef<AbortController | null>(null)
  const resumeOwner = useRef<symbol | null>(null)
  const directLoginReleased = useRef(false)
  const pendingResume = useRef<Session | null>(null)
  const pendingMesh = useRef<{ url: string; allow: boolean; generation: number } | null>(null)
  const guestHintAbort = useRef<AbortController | null>(null)

  const request = async (path: string, init: RequestInit = {}, activeSession = session) => {
    const activeServer = activeBase.current || activeSession?.serverUrl || normalizeServerUrl(serverUrl)
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (init.body) headers.set('Content-Type', 'application/json')
    return apiFetch(`${activeServer}${path}`, { ...init, headers: Object.fromEntries(headers.entries()) })
  }

  const originalBase = (fallback?: string, activeSession = session): string => {
    const candidate = logicalBase.current || fallback || activeSession?.serverUrl || serverUrl
    if (isMeshLoopbackUrl(candidate)) {
      const tunnel = normalizeTunnel(readTunnelLink())
      if (!tunnel) throw new TypeError('组网隧道链接已丢失，请重新检测服务器')
      return tunnel
    }
    return candidate.replace(/\/$/, '')
  }

  const requestOriginal = async (base: string, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (init.body) headers.set('Content-Type', 'application/json')
    return requestOriginalServer(base, path, readServerPolicy(base), {
      method: init.method,
      headers: Object.fromEntries(headers.entries()),
      body: typeof init.body === 'string' ? init.body : undefined,
      signal: init.signal ?? undefined,
    })
  }

  const inRoom = () => pathnameRef.current.startsWith('/room/')

  const loadRooms = async (activeSession = session) => {
    if (!activeSession) return
    setRoomsLoading(true)
    setError('')
    try {
      const response = await request('/api/rooms', {}, activeSession)
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; rooms?: Room[] }
      if (!response.ok || !data.success) throw new Error(data.message || `获取房间失败 (${response.status})`)
      setRooms(Array.isArray(data.rooms) ? data.rooms : [])
    } catch (requestError) {
      setError(statusMessage(requestError))
    } finally {
      setRoomsLoading(false)
    }
  }

  const loadPublicSettings = async (activeSession = session): Promise<boolean> => {
    if (!activeSession) return false
    try {
      const response = await request('/api/auth/public-settings', {}, activeSession)
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; settings?: Partial<PublicSettings> }
      if (response.ok && data.success && data.settings?.roomCreationMode) setPublicSettings({ roomCreationMode: data.settings.roomCreationMode })
      if (response.ok && data.success && typeof data.settings?.easytierAutoMesh === 'boolean') {
        setMeshAdvertised(data.settings.easytierAutoMesh)
        return data.settings.easytierAutoMesh
      }
    } catch {
      // 房间列表仍可使用，创建时服务端会再次执行最终权限校验。
    }
    return false
  }

  const stopMeshWatch = () => {
    if (meshTimer.current !== null) {
      window.clearInterval(meshTimer.current)
      meshTimer.current = null
    }
    if (meshDeadlineTimer.current !== null) {
      window.clearTimeout(meshDeadlineTimer.current)
      meshDeadlineTimer.current = null
    }
  }

  const resetMeshRun = (stopProcess: boolean) => {
    meshRun.current += 1
    pendingMesh.current = null
    stopMeshWatch()
    if (stopProcess && easyTier.supported()) void easyTier.stop().catch(() => {})
  }

  const normalizeTunnel = (raw: string): string => {
    const text = raw.trim()
    if (!text) return ''
    try { return normalizeServerUrl(text) } catch { return '' }
  }

  const detectMeshSupport = async (base: string, signal?: AbortSignal): Promise<boolean> => {
    try {
      const response = await fetch(connectionUrl(`${base}/api/auth/public-settings`), {
        cache: 'no-store', credentials: 'omit', redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000),
      })
      if (!response.ok) return false
      const data = (await response.json().catch(() => null)) as { success?: boolean; settings?: { easytierAutoMesh?: boolean } } | null
      return data?.success === true && data.settings?.easytierAutoMesh === true
    } catch {
      return false
    }
  }

  const activateBase = async (nextUrl: string, allow: boolean, generation = meshRun.current): Promise<boolean> => {
    while (loginInFlight.current.size > 0 && nextUrl !== activeBase.current) {
      await wait(50)
      if (meshRun.current !== generation) return false
    }
    if (nextUrl === activeBase.current) return true
    const effectiveAllow = isMeshLoopbackUrl(nextUrl) ? allow && nextUrl.startsWith('https:') : allow
    const logical = isMeshLoopbackUrl(nextUrl) ? (logicalBase.current || normalizeTunnel(readTunnelLink()) || nextUrl) : nextUrl
    await applyServerPolicy(nextUrl, effectiveAllow, logical)
    saveServerPolicy(nextUrl, effectiveAllow)
    activeBase.current = nextUrl
    logicalBase.current = logical
    setCustomApiUrl(logical)
    setCustomSocketUrl(logical)
    const base = sessionRef.current
    if (!base) return true
    const updated: Session = { ...base, serverUrl: logical }
    sessionRef.current = updated
    setSession(updated)
    localStorage.setItem(SERVER_KEY, logical)
    localStorage.setItem(SESSION_KEY, JSON.stringify(updated))
    recreateSocket()
    // 换通道会切断正在读取的服务器设置，它不会自己重试；先作废旧请求，否则仍算“加载中”而被跳过
    const settings = useSystemSettingsStore.getState()
    if (!settings.fetched) { settings.invalidate(); void settings.fetchSettings() }
    return true
  }

  const activateReadyMesh = async (generation = meshRun.current): Promise<boolean> => {
    const pending = pendingMesh.current
    if (!pending || pending.generation !== generation || !sessionRef.current || inRoom()) return false
    pendingMesh.current = null
    return activateBase(pending.url, pending.allow, generation)
  }

  const readMeshHint = async (base: string): Promise<EasytierHint | null> => {
    const epoch = resumeEpoch.current
    const generation = meshRun.current
    const current = () => epoch === resumeEpoch.current && generation === meshRun.current
    const requestHint = (token?: string) => requestOriginal(originalBase(base), '/api/easytier/hint', {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: AbortSignal.timeout(8000),
    })
    try {
      const identity = sessionRef.current || pendingResume.current
      const plan = meshHintAuthPlan(
        base,
        identity?.serverUrl,
        getLogicalApiUrl(),
        getAccessToken() || identity?.accessToken || '',
        getRefreshToken() || identity?.refreshToken || '',
        identity?.user.role,
      )
      const renewIdentity = async (): Promise<boolean> => {
        if (!await refreshAccessToken() || !current()) return false
        if (identity) {
          const renewed = { ...identity, accessToken: getAccessToken(), refreshToken: getRefreshToken() || identity.refreshToken }
          if (pendingResume.current === identity) pendingResume.current = renewed
          if (sessionRef.current === identity) {
            sessionRef.current = renewed
            setSession(renewed)
          }
          localStorage.setItem(SESSION_KEY, JSON.stringify(renewed))
        }
        return true
      }
      // 登录或恢复进行中，匿名读取的结果返回时身份可能已变，延后到下一轮
      if (plan.allowGuest && loginInFlight.current.size > 0) return null
      let token = plan.token
      if (plan.refresh) {
        if (!await renewIdentity()) return null
        token = getAccessToken()
      }
      if (!plan.allowGuest && !token) return null
      let response = await requestHint(token || undefined)
      if (!current()) return null
      if (response.status === 401 || response.status === 403) {
        if (!plan.allowGuest) {
          if (!await renewIdentity()) return null
          response = await requestHint(getAccessToken())
          return response.ok && current() ? normalizeEasytierHint(await response.json().catch(() => null)) : null
        }
        // 原生通道会保存游客 Cookie，不能与正在进行的登录或恢复交错
        const signedIn = sessionRef.current
        if (loginInFlight.current.size > 0 || (signedIn && signedIn.user.role !== 'guest')) return null
        const guestAbort = new AbortController()
        guestHintAbort.current = guestAbort
        const guest = await requestOriginal(originalBase(base), '/api/auth/guest', {
          method: 'POST', credentials: 'include', redirect: 'error',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}',
          signal: AbortSignal.any([guestAbort.signal, AbortSignal.timeout(8000)]),
        })
        if (!guest.ok) return null
        const data = (await guest.json().catch(() => null)) as { accessToken?: string } | null
        if (!data?.accessToken || !current()) return null
        response = await requestHint(data.accessToken)
      }
      if (!response.ok) return null
      return normalizeEasytierHint(await response.json().catch(() => null))
    } catch {
      return null
    }
  }

  const probeServerBase = async (base: string, allow: boolean): Promise<boolean> => {
    try {
      const effectiveAllow = isMeshLoopbackUrl(base) ? allow && base.startsWith('https:') : allow
      const result = await probeServerAddress(base, effectiveAllow, AbortSignal.timeout(6000))
      return result.ok
    } catch {
      return false
    }
  }

  const watchMesh = (generation: number, meshUrl: string): Promise<void> => new Promise(resolve => {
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
        const status = await easyTier.status().catch(() => null)
        if (done || meshRun.current !== generation) { finish(); return }
        if (!status || status.state !== 'running' || status.forwardPort <= 0) { finish(); return }
        if (ticks % 3 !== 0) return
        if (!isMeshLoopbackUrl(meshUrl)) { finish(); return }
        try {
          const reachable = await probeServerBase(meshUrl, meshUrl.startsWith('https:'))
          failures = reachable ? 0 : failures + 1
        } catch {
          failures += 1
        }
        if (failures >= 2) finish()
      })()
    }, 3000)
  })

  const startAutoMesh = (rawTunnel: string) => {
    if (!easyTier.supported()) return
    directLoginReleased.current = false
    const tunnel = normalizeTunnel(rawTunnel)
    if (!tunnel) return
    saveTunnelLink(tunnel)
    logicalBase.current = tunnel
    setSelectedAddress(tunnel)
    const generation = ++meshRun.current
    pendingMesh.current = null
    setConnectPhase('meshing')
    stopMeshWatch()
    const startedAt = Date.now()
    meshDeadlineTimer.current = window.setTimeout(() => {
      if (meshRun.current === generation && !sessionRef.current) {
        directLoginReleased.current = true
        setConnectPhase('ready')
        setRestoring(false)
        const resume = pendingResume.current
        if (resume) {
          pendingResume.current = null
          void resumeSessionAtBase(generation, resume, tunnel)
        }
      }
    }, MESH_DIRECT_LOGIN_TIMEOUT_MS)
    void (async () => {
      let attempt = 0
      while (meshRun.current === generation) {
        attempt += 1
        try {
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
          pendingMesh.current = { url: meshUrl, allow: hint.scheme === 'https', generation }
          attempt = 0
          setMeshCompleted(true)
          const resume = pendingResume.current
          if (resume) {
            pendingResume.current = null
            setConnectPhase('ready') // 已进入验证，收起加载页的“直接恢复”入口
            void resumeSessionAtBase(generation, resume, tunnel)
          } else if (!sessionRef.current) {
            setConnectPhase('ready')
          } else if (!inRoom()) {
            void activateReadyMesh(generation)
          }
          if (!resume && sessionRef.current) void Promise.all([loadRooms(sessionRef.current), loadPublicSettings(sessionRef.current)])
          await watchMesh(generation, meshUrl)
          if (meshRun.current !== generation) break
          throw new Error('组网连接已断开')
        } catch {
          if (meshRun.current !== generation) break
          setMeshCompleted(false)
          pendingMesh.current = null
          const fallback = Date.now() - startedAt >= MESH_DIRECT_LOGIN_TIMEOUT_MS
          // 会话恢复验证期间断网不再亮出已失效的“直接恢复”入口
          if (!sessionRef.current && !resumeOwner.current) setConnectPhase(fallback ? 'ready' : 'meshing')
          try { await easyTier.stop() } catch { /* 清理失败时直接重试 */ }
          if (meshRun.current !== generation) break
          if (isMeshLoopbackUrl(activeBase.current)) {
            try { await activateBase(tunnel, readServerPolicy(tunnel)) } catch { /* 隧道也不可用时稍后重试 */ }
          }
          await wait(Math.min(30000, 5000 * Math.max(1, attempt)))
        }
      }
    })()
  }

  const persistSession = (nextSession: Session) => {
    sessionRef.current = nextSession
    if (!activeBase.current) activeBase.current = nextSession.serverUrl
    logicalBase.current = nextSession.serverUrl
    setCustomApiUrl(nextSession.serverUrl)
    setCustomSocketUrl(nextSession.serverUrl)
    saveAuthTokens(nextSession.accessToken, nextSession.refreshToken)
    resetSessionExpired()
    useAuthStore.getState().login({ ...nextSession.user, id: String(nextSession.user.id) })
    useAuthStore.getState().markAuthResolved()
    useSystemSettingsStore.getState().invalidate()
    void useSystemSettingsStore.getState().fetchSettings()
    const displayServerUrl = isMeshLoopbackUrl(nextSession.serverUrl) ? (readTunnelLink() || nextSession.serverUrl) : nextSession.serverUrl
    localStorage.setItem(SERVER_KEY, displayServerUrl)
    localStorage.setItem(SESSION_KEY, JSON.stringify(nextSession))
    setServerUrl(displayServerUrl)
    setSession(nextSession)
  }

  const verifyOrRefreshSession = async (storedSession: Session, signal?: AbortSignal): Promise<Session> => {
    const requestBase = originalBase(storedSession.serverUrl, storedSession)
    let activeSession = storedSession
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000)
    const me = () => requestOriginal(requestBase, '/api/auth/me', {
      headers: { Accept: 'application/json', Authorization: `Bearer ${activeSession.accessToken}` },
      signal: requestSignal,
    })
    let response = await me()
    signal?.throwIfAborted()
    if (response.status >= 500) throw new TypeError('原地址不可达：服务器响应超时或暂时不可用，请重试')
    if ((response.status === 401 || response.status === 403) && activeSession.refreshToken) {
      const refreshResponse = await requestOriginal(requestBase, '/api/auth/refresh', {
        method: 'POST', credentials: 'include', redirect: 'error', signal: requestSignal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken: activeSession.refreshToken }),
      })
      if (refreshResponse.status >= 500) throw new TypeError('原地址不可达：服务器响应超时或暂时不可用，请重试')
      const refreshData = (await refreshResponse.json().catch(() => ({}))) as AuthResponse
      signal?.throwIfAborted()
      if (!refreshResponse.ok || !refreshData.success || !refreshData.accessToken) throw new Error(refreshData.message || '登录状态已过期，请重新登录')
      activeSession = { ...activeSession, accessToken: refreshData.accessToken, refreshToken: refreshData.refreshToken || activeSession.refreshToken }
      response = await me()
      if (response.status >= 500) throw new TypeError('原地址不可达：服务器响应超时或暂时不可用，请重试')
    }
    const data = (await response.json().catch(() => ({}))) as AuthResponse
    signal?.throwIfAborted()
    if (!response.ok || !data.success || !data.user) throw new Error(data.message || '登录状态已过期，请重新登录')
    return { ...activeSession, user: data.user }
  }

  const loginAgainAfterMesh = async (previous: Session, tunnelBase: string, signal: AbortSignal): Promise<Session> => {
    const guest = previous.user.role === 'guest'
    const saved = listSavedServers().find(server => server.resolvedUrl === tunnelBase && (guest ? server.loginMode === 'guest' : server.loginMode === 'account' && server.username === previous.user.username))
    const guestLogin = guest || saved?.loginMode === 'guest'
    let credentials: { username: string; password: string } | null = null
    if (!guestLogin) {
      const username = (saved?.username || previous.user.username || '').trim()
      const password = saved?.hasPassword ? await readSavedPassword(saved) : ''
      if (!username || !password) throw new Error('上次的登录状态已失效，请重新输入密码登录')
      credentials = { username, password }
    }
    signal.throwIfAborted()
    const response = await requestOriginal(tunnelBase, guestLogin ? '/api/auth/guest' : '/api/auth/login', {
      method: 'POST', credentials: 'include', redirect: 'error', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: guestLogin ? '{}' : JSON.stringify(credentials), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    })
    const data = (await response.json().catch(() => ({}))) as AuthResponse
    signal.throwIfAborted()
    if (!response.ok || !data.success || !data.user || !data.accessToken) throw new Error(data.message || `登录失败 (${response.status})`)
    return { serverUrl: tunnelBase, accessToken: data.accessToken, refreshToken: data.refreshToken || '', user: data.user }
  }

  const resumeSessionAtBase = async (generation: number, previous: Session, baseUrl: string) => {
    const tunnelBase = normalizeTunnel(baseUrl) || normalizeTunnel(previous.serverUrl)
    const ownerEpoch = ++resumeEpoch.current
    const owner = Symbol('resume')
    const controller = new AbortController()
    resumeAbort.current?.abort()
    resumeAbort.current = controller
    resumeOwner.current = owner
    loginInFlight.current.add(owner)
    activeBase.current = tunnelBase
    logicalBase.current = tunnelBase
    try {
      let restored: Session
      try { restored = await verifyOrRefreshSession(previous, controller.signal) } catch (resumeError) {
        controller.signal.throwIfAborted()
        if (resumeError instanceof TypeError) throw resumeError
        restored = await loginAgainAfterMesh(previous, tunnelBase, controller.signal)
      }
      if (meshRun.current !== generation || ownerEpoch !== resumeEpoch.current) return
      // 先取走待用的组网再保存会话：会话变化也会触发切换，两次切换会互相取消
      const readyMesh = inRoom() ? null : pendingMesh.current
      if (readyMesh) pendingMesh.current = null
      persistSession(restored)
      loginInFlight.current.delete(owner)
      if (resumeOwner.current === owner) resumeOwner.current = null
      // 先离开连接页再切换组网，避免切换期间改选服务器后又被带回旧服务器
      setScreen('rooms')
      setRestoring(false)
      let switched = false
      try {
        if (readyMesh) switched = await activateBase(readyMesh.url, readyMesh.allow, generation)
      } catch (meshError) {
        console.warn('恢复登录后的组网通道切换失败', meshError)
      }
      if (meshRun.current !== generation || ownerEpoch !== resumeEpoch.current) return // 切换期间已断开或更换服务器
      if (!switched) recreateSocket()
      await Promise.all([loadRooms(restored), loadPublicSettings(restored)])
    } catch (resumeError) {
      if (meshRun.current !== generation || ownerEpoch !== resumeEpoch.current) return
      setConnectPhase('ready')
      setRestoring(false)
      setError(statusMessage(resumeError))
    } finally {
      loginInFlight.current.delete(owner)
      if (resumeOwner.current === owner) resumeOwner.current = null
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
      void rememberServer({ address, resolvedUrl: address, addressMode: 'auto', allowUntrusted: readServerPolicy(address), loginMode, username: loginMode === 'guest' ? '' : user.username })
        .then(setSavedServers).catch(() => console.warn('候选服务器保存失败'))
    }
    let keepRestoring = false
    const ownerEpoch = ++resumeEpoch.current
    const owner = Symbol('startup-resume')
    const controller = new AbortController()
    resumeAbort.current = controller
    resumeOwner.current = owner
    loginInFlight.current.add(owner)
    const current = () => ownerEpoch === resumeEpoch.current && !controller.signal.aborted
    void (async () => {
      try {
        await applyServerPolicy(restoreSession.serverUrl, readServerPolicy(restoreSession.serverUrl))
        if (!current()) return
        activeBase.current = restoreSession.serverUrl
        logicalBase.current = restoreSession.serverUrl
        const meshSupported = easyTier.supported() && await detectMeshSupport(restoreSession.serverUrl, controller.signal)
        if (!current()) return
        if (meshSupported) {
          keepRestoring = true
          pendingResume.current = restoreSession
          sessionRef.current = null
          activeBase.current = ''
          logicalBase.current = restoreSession.serverUrl
          setSession(null)
          resetSocket()
          setCustomApiUrl(restoreSession.serverUrl)
          setCustomSocketUrl(restoreSession.serverUrl)
          setConnectPhase('idle')
          setServerUrl(restoreSession.serverUrl)
          setScreen('connect')
          loginInFlight.current.delete(owner)
          if (resumeOwner.current === owner) resumeOwner.current = null
          startAutoMesh(restoreSession.serverUrl)
          return
        }
        const restoredSession = await verifyOrRefreshSession(restoreSession, controller.signal)
        if (!current()) return
        persistSession(restoredSession)
        setScreen('rooms')
        await Promise.all([loadRooms(restoredSession), loadPublicSettings(restoredSession)])
      } catch (restoreError) {
        if (!current()) return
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
        loginInFlight.current.delete(owner)
        if (resumeOwner.current === owner) resumeOwner.current = null
        if (!keepRestoring && current()) setRestoring(false)
      }
    })()
  }, [])

  useEffect(() => {
    if (screen !== 'connect' || restoring) return
    if (directLoginReleased.current) {
      directLoginReleased.current = false
      return
    }
    const raw = serverUrl.trim()
    connectDetectAbort.current?.abort()
    const controller = new AbortController()
    connectDetectAbort.current = controller
    resetMeshRun(true)
    activeBase.current = ''
    logicalBase.current = ''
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
          logicalBase.current = normalized
          const mesh = await detectMeshSupport(normalized, controller.signal)
          if (controller.signal.aborted) return
          setMeshAdvertised(mesh)
          if (mesh && easyTier.supported()) {
            setConnectPhase('meshing')
            startAutoMesh(normalized)
          } else setConnectPhase('ready')
        } catch (detectError) {
          if (controller.signal.aborted) return
          setConnectPhase('failed')
          setError(statusMessage(detectError))
        }
      })()
    }, 600)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [serverUrl, addressMode, allowUntrusted, screen, detectNonce, restoring])

  useEffect(() => {
    if (inRoom() || !sessionRef.current || !pendingMesh.current) return
    void activateReadyMesh(meshRun.current).catch(() => {})
  }, [location.pathname, meshCompleted, session])

  useEffect(() => () => {
    meshRun.current += 1
    if (meshTimer.current !== null) window.clearInterval(meshTimer.current)
    if (meshDeadlineTimer.current !== null) window.clearTimeout(meshDeadlineTimer.current)
  }, [])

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

  const persistManualSession = (nextSession: Session) => {
    persistSession(nextSession)
  }

  const cancelPasswordRead = () => {
    ++passwordRead.current
    setReadingSavedPassword(false)
  }

  const cancelResume = () => {
    resumeEpoch.current += 1
    resumeAbort.current?.abort()
    resumeAbort.current = null
    if (resumeOwner.current) loginInFlight.current.delete(resumeOwner.current)
    resumeOwner.current = null
    pendingResume.current = null
  }

  const clearServerSelection = () => {
    connectionAttempt.current?.abort()
    cancelPasswordRead()
    cancelResume()
    directLoginReleased.current = false
    activeBase.current = ''
    logicalBase.current = ''
    setError('')
    setSelectedAddress('')
    setSelectedCandidateId(null)
    if (savedPasswordUrl.current) {
      savedPasswordUrl.current = ''
      passwordCandidateId.current = null
      setPassword('')
    }
  }

  const candidateAllowsUntrusted = (entry: SavedServer) => entry.allowUntrusted && readServerPolicy(entry.resolvedUrl)

  const cancelConnection = () => {
    connectionAttempt.current?.abort()
  }

  const applySavedServer = async (entry: SavedServer) => {
    connectionAttempt.current?.abort()
    const read = ++passwordRead.current
    cancelResume()
    directLoginReleased.current = false
    activeBase.current = ''
    logicalBase.current = ''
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
      activeBase.current = ''
      logicalBase.current = ''
      setSelectedAddress('')
      setSelectedCandidateId(null)
      // 地址框仍保留原地址，必须重新检测，否则登录没有可用的目标地址
      directLoginReleased.current = false
      setConnectPhase('idle')
      setDetectNonce(value => value + 1)
    }
    setSavedServers(servers => servers.filter(server => server.id !== id))
    try { setSavedServers(await removeSavedServer(id)) } catch {
      setSavedServers(listSavedServers())
      console.warn('候选服务器删除失败')
    }
  }

  const handleLogin = async (event: FormEvent) => {
    event.preventDefault()
    if (loading || readingSavedPassword) return
    const directMeshLogin = connectPhase === 'meshing'
    if (connectPhase === 'idle' || connectPhase === 'failed') {
      setError('')
      if (!serverUrl.trim()) { setError('请输入服务端地址'); return }
      directLoginReleased.current = false // 组网计时器可能留下“跳过下次检测”标记，主动重试必须真正检测
      setDetectNonce(value => value + 1)
      return
    }
    if (connectPhase !== 'ready' && !directMeshLogin) return
    setError('')
    setLoading(true)
    const attempt = new AbortController()
    connectionAttempt.current?.abort()
    connectionAttempt.current = attempt
    cancelResume()
    guestHintAbort.current?.abort()
    const tunnelBase = selectedAddress
    const owner = Symbol('manual')
    loginInFlight.current.add(owner)
    try {
      resetSocket()
      const normalizedServer = originalBase(tunnelBase)
      if (!normalizedServer) throw new Error('请输入服务端地址')
      if (!tunnelBase) throw new Error('请先检测服务器地址')
      const logicalServer = normalizedServer
      clearAuthTokens()
      setCustomApiUrl(logicalServer)
      setCustomSocketUrl(logicalServer)
      resetSessionExpired()
      if (savedPasswordUrl.current && savedPasswordUrl.current !== tunnelBase) {
        savedPasswordUrl.current = ''
        setPassword('')
        if (mode === 'account') throw new Error('请输入用户名和密码')
      }
      if (mode === 'account' && (!username.trim() || !password)) throw new Error('请输入用户名和密码')
      const endpoint = mode === 'guest' ? '/api/auth/guest' : '/api/auth/login'
      const response = await requestOriginal(normalizedServer, endpoint, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: mode === 'guest' ? '{}' : JSON.stringify({ username: username.trim(), password }),
        redirect: mode === 'guest' ? 'follow' : 'error', signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(15000)]),
      })
      if (response.status === 502) {
        const body = (await response.clone().text()).trim()
        if (!body || body === '服务器连接失败') throw new TypeError('原地址不可达，认证请求未通过组网通道发送')
      }
      const data = (await response.json().catch(() => ({}))) as AuthResponse
      attempt.signal.throwIfAborted()
      if (!response.ok || !data.success || !data.user || !data.accessToken) throw new Error(data.message || `登录失败 (${response.status})`)
      attempt.signal.throwIfAborted()
      const nextSession: Session = { serverUrl: logicalServer, accessToken: data.accessToken, refreshToken: data.refreshToken || '', user: data.user }
      persistManualSession(nextSession)
      if (mode === 'account') {
        savedPasswordUrl.current = tunnelBase
        passwordCandidateId.current = savedServers.find(server => server.resolvedUrl === tunnelBase && server.loginMode === 'account' && server.username === username.trim())?.id ?? null
      }
      const entry = { address: serverUrl.trim(), resolvedUrl: tunnelBase, addressMode, allowUntrusted, loginMode: mode, username: mode === 'account' ? username.trim() : '' }
      void rememberServer(entry, mode === 'account' ? password : undefined).then(servers => {
        setSavedServers(servers)
        const saved = servers.find(server => server.resolvedUrl === entry.resolvedUrl && server.loginMode === entry.loginMode && server.username === entry.username)
        if (saved && mode === 'account' && passwordCandidateId.current === null && savedPasswordUrl.current === entry.resolvedUrl) passwordCandidateId.current = saved.id
        if (!attempt.signal.aborted) setSelectedCandidateId(saved?.id ?? null)
      }).catch(() => console.warn('候选服务器保存失败'))
      await Promise.all([loadRooms(nextSession), loadPublicSettings(nextSession)])
      loginInFlight.current.delete(owner)
      // 在房间里登录时留着，离开房间后再切换
      const readyMesh = inRoom() ? null : pendingMesh.current
      if (readyMesh) {
        pendingMesh.current = null
        try {
          await activateBase(readyMesh.url, readyMesh.allow, readyMesh.generation)
        } catch (meshError) {
          console.warn('登录成功后的组网通道切换失败', meshError)
        }
      }
      setScreen('rooms')
    } catch (requestError) {
      if (attempt.signal.aborted) return
      if (requestError instanceof TypeError || (requestError instanceof Error && requestError.name === 'TimeoutError')) setConnectPhase('failed')
      setError(statusMessage(requestError))
    } finally {
      setLoading(false)
      loginInFlight.current.delete(owner)
    }
  }

  const handleDirectMeshLogin = () => {
    const resume = pendingResume.current
    if (restoring && resume) {
      pendingResume.current = null
      directLoginReleased.current = true
      setConnectPhase('ready')
      setRestoring(false)
      void resumeSessionAtBase(meshRun.current, resume, normalizeTunnel(resume.serverUrl))
      return
    }
    if (restoring) return // 恢复已在进行，不能当作手动登录取消它
    void handleLogin({ preventDefault() {} } as FormEvent)
  }

  const resetConnection = () => {
    connectionAttempt.current?.abort()
    cancelPasswordRead()
    resetMeshRun(true)
    cancelResume()
    directLoginReleased.current = false
    activeBase.current = ''
    logicalBase.current = ''
    sessionRef.current = null
    void revokeServerConnection(session?.serverUrl || '')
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

  useEffect(() => {
    if (!shouldRebindLoopbackOnResume()) return
    let disposed = false
    let wasBackground = false
    let removeListener: (() => void) | undefined
    void appLifecycle.addAppStateListener((isActive) => {
      if (disposed) return
      if (!isActive) {
        wasBackground = true
        return
      }
      if (!wasBackground) return
      wasBackground = false
      if (!activeBase.current) return
      void (async () => {
        try {
          if (await isActiveChannelAlive() || disposed) return
          const rebound = await rebindActiveServerPolicy()
          if (!disposed && rebound && sessionRef.current) {
            recreateSocket()
          }
        } catch (err) {
          console.warn('前台恢复重绑回环通道失败', err)
        }
      })()
    }).then((remove) => {
      if (disposed) remove()
      else removeListener = remove
    }).catch(() => {})
    return () => {
      disposed = true
      removeListener?.()
    }
  }, [])

  const canCreateRoom = Boolean(session && session.user.role !== 'guest' && (session.user.role === 'root' || session.user.role === 'admin' || publicSettings.roomCreationMode === 'all-users'))

  return {
    socket, connected, screen, setScreen, serverUrl, setServerUrl, addressMode, setAddressMode, allowUntrusted, setAllowUntrusted,
    selectedAddress, setSelectedAddress, savedServers, setSavedServers, serverMenuOpen, setServerMenuOpen, selectedCandidateId, setSelectedCandidateId,
    pendingDeleteId, setPendingDeleteId, readingSavedPassword, mode, setMode, username, setUsername, password, setPassword,
    showPassword, setShowPassword, session, rooms, setRooms, loading, roomsLoading, openingRoom, setOpeningRoom, restoring,
    publicSettings, error, setError, connectPhase, meshAdvertised, meshCompleted, canCreateRoom, request, loadRooms,
    loadPublicSettings, handleLogin, handleDirectMeshLogin, applySavedServer, clearServerSelection, deleteSavedServer, resetConnection,
    cancelConnection, cancelPasswordRead, candidateAllowsUntrusted,
  }
}
