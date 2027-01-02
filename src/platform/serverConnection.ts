import { registerPlugin } from '@capacitor/core'
import { getHarmonyBridge, getRuntimePlatform, isCapacitorNative } from './runtime'
import { bindConnectionTransport, clearConnectionTransport, connectionUrl } from './connectionTransport'
import { normalizeServerUrl, serverCandidates, type ServerAddressMode } from '../mobile/serverUrl'

export interface ServerProbe { ok: boolean; code: string; status?: number }
export interface ServerConnectionPolicy { url: string; allowUntrustedCertificate: boolean }
export interface OriginalServerRequest {
  baseUrl: string
  path: string
  allowUntrustedCertificate: boolean
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}
export interface OriginalServerResponse {
  status: number
  body: string
  headers?: Record<string, string>
}
interface NativeConnection {
  configure(options: ServerConnectionPolicy): Promise<{ url: string }>
  probe(options: ServerConnectionPolicy): Promise<ServerProbe>
  requestOriginalServer(options: Omit<OriginalServerRequest, 'signal'>): Promise<OriginalServerResponse>
}
const native = registerPlugin<NativeConnection>('ServerConnection')
const POLICY_KEY = 'zviewer-server-connection-policies'
export function readServerPolicy(raw: string): boolean {
  try { return JSON.parse(localStorage.getItem(POLICY_KEY) || '{}')[new URL(normalizeServerUrl(raw)).origin] === true } catch { return false }
}
export function saveServerPolicy(raw: string, allow: boolean) {
  let map: Record<string, boolean> = {}
  try { map = JSON.parse(localStorage.getItem(POLICY_KEY) || '{}') || {} } catch { /* recover old storage */ }
  const origin = new URL(raw).origin
  if (allow) map[origin] = true; else delete map[origin]
  localStorage.setItem(POLICY_KEY, JSON.stringify(map))
}
let generation = 0
let policyQueue: Promise<void> = Promise.resolve()
let activePolicy: { url: string; allow: boolean; logicalUrl: string } | null = null

export function shouldRebindLoopbackOnResume(): boolean {
  return getRuntimePlatform() === 'ios'
}

function abortSelection(): DOMException {
  return new DOMException('服务器选择已取消', 'AbortError')
}

export function applyServerPolicy(url: string, allow: boolean, logicalUrl = url): Promise<void> {
  const current = ++generation
  const task = policyQueue.catch(() => {}).then(async () => {
    if (current !== generation) throw abortSelection()
    const platform = getRuntimePlatform()
    const options: ServerConnectionPolicy = { url, allowUntrustedCertificate: allow }
    const result = isCapacitorNative() ? await native.configure(options)
      : platform === 'harmony' ? await (() => {
        const configure = getHarmonyBridge()?.configureServerConnection
        if (!configure) throw new Error('鸿蒙原生桥缺少 ServerConnection.configure，请更新客户端原生层')
        return configure(options)
      })()
      : allow ? (() => { throw new Error('此环境不支持证书例外，请在客户端连接') })() : { url }
    if (current !== generation) throw abortSelection()
    if (url) {
      activePolicy = { url, allow, logicalUrl }
      bindConnectionTransport(logicalUrl, result.url, url)
    } else {
      activePolicy = null
      clearConnectionTransport()
    }
  })
  policyQueue = task.catch(() => {})
  return task
}

/**
 * Re-creates the native loopback channel for the currently active logical server.
 * Used when iOS resumes from background suspension and the previous loopback port
 * may have been reclaimed by the OS.
 */
export async function rebindActiveServerPolicy(): Promise<boolean> {
  const current = activePolicy
  if (!current || !current.url) return false
  await applyServerPolicy(current.url, current.allow, current.logicalUrl)
  return true
}

/**
 * Asks the native loopback channel itself, not the server: it answers OPTIONS locally. iOS only
 * reclaims the port when it really suspended the app, which background music prevents, and
 * replacing a working channel cuts the socket and stops the song.
 */
export async function isActiveChannelAlive(): Promise<boolean> {
  const current = activePolicy
  if (!current) return false
  const url = connectionUrl(`${current.logicalUrl.replace(/\/$/, '')}/`)
  // A pooled connection that died in the background can fail the first request.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { method: 'OPTIONS', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(1500) })
      if (response.status === 204) return true
    } catch { /* retried once, then treated as gone */ }
  }
  return false
}

async function probe(url: string, signal: AbortSignal, allow: boolean): Promise<ServerProbe> {
  const platform = getRuntimePlatform()
  if (isCapacitorNative() || platform === 'harmony') {
    const diagnostic = await probeNative(url, signal, allow)
    if (diagnostic) return diagnostic
  }
  const endpoint = url + '/api/auth/public-settings'
  let response: Response | undefined
  try {
    response = await fetch(endpoint, {
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error('连接超时')
  }
  if (!response) throw new Error('无法连接；请检查 TLS 证书、网络或跨域设置')
  const data = await response.json().catch(() => null) as { success?: boolean; settings?: { roomCreationMode?: string; registrationMode?: string } } | null
  return { ok: response.ok && data?.success === true && !!data.settings &&
    (typeof data.settings.roomCreationMode === 'string' || typeof data.settings.registrationMode === 'string'), code: 'response', status: response.status }
}
async function probeNative(url: string, signal: AbortSignal, allow: boolean): Promise<ServerProbe | null> {
  signal.throwIfAborted()
  const platform = getRuntimePlatform()
  const options: ServerConnectionPolicy = { url, allowUntrustedCertificate: allow }
  const result = isCapacitorNative() ? await native.probe(options)
    : platform === 'harmony' ? await getHarmonyBridge()!.probeServerConnection!(options) : null
  signal.throwIfAborted()
  return result
}
export async function probeServerAddress(url: string, allow: boolean, signal: AbortSignal): Promise<ServerProbe> {
  return probe(url, signal, allow)
}

function isUnimplementedNativeMethod(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
  const message = error instanceof Error ? error.message : String(error)
  return code === 'UNIMPLEMENTED' || /unimplemented|not implemented/i.test(message)
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'TimeoutError') return true
  return /timeout|timed out|超时/i.test(error instanceof Error ? error.message : String(error))
}

function nativeRequestFailure(platform: 'android' | 'ios' | 'harmony', method: string, error: unknown): Error {
  if (isUnimplementedNativeMethod(error)) {
    const label = platform === 'android' ? '安卓' : platform === 'ios' ? 'iOS' : '鸿蒙'
    return new Error(`${label}原生 ServerConnection.${method} 未实现，请更新客户端原生层`)
  }
  if (isTimeoutError(error)) return new TypeError('原地址不可达：请求超时，请重试')
  return new TypeError('原地址不可达，认证请求未通过组网通道发送')
}

async function raceNativeRequest(
  task: Promise<OriginalServerResponse>,
  signal: AbortSignal | undefined,
): Promise<OriginalServerResponse> {
  if (!signal) return task
  return new Promise<OriginalServerResponse>((resolve, reject) => {
    let settled = false
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(signal.reason || new DOMException('请求已取消', 'AbortError'))
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    task.then(value => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }, error => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
  })
}

/**
 * Run one authentication request against the logical server address. Native
 * runtimes own a short-lived isolated transport, so an active mesh channel and
 * its media or socket connections remain untouched.
 */
export async function requestOriginalServer(
  baseUrl: string,
  path: string,
  allowUntrustedCertificate: boolean,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  const platform = getRuntimePlatform()
  const options: OriginalServerRequest = {
    baseUrl: baseUrl.replace(/\/$/, ''),
    path: path.startsWith('/') ? path : `/${path}`,
    allowUntrustedCertificate,
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  }
  const capacitor = isCapacitorNative()
  const nativeRequest = capacitor ? native.requestOriginalServer
    : platform === 'harmony' ? getHarmonyBridge()?.requestOriginalServer
    : undefined
  if (capacitor || platform === 'harmony') {
    const bridge = platform === 'harmony' ? getHarmonyBridge() : undefined
    if (platform === 'harmony' && typeof nativeRequest !== 'function') {
      throw new Error('鸿蒙原生桥缺少 ServerConnection.requestOriginalServer，请更新客户端原生层')
    }
    options.signal?.throwIfAborted()
    try {
      const { signal: _signal, ...nativeOptions } = options
      // Capacitor returns a truthy proxy for any property. The native call is
      // intentionally direct so a missing plugin method remains UNIMPLEMENTED.
      const task = capacitor
        ? native.requestOriginalServer(nativeOptions)
        : nativeRequest!.call(bridge, nativeOptions)
      const result = await raceNativeRequest(task, options.signal)
      options.signal?.throwIfAborted()
      const body = [204, 205, 304].includes(result.status) ? null : result.body
      return new Response(body, { status: result.status, headers: result.headers })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      throw nativeRequestFailure(platform as 'android' | 'ios' | 'harmony', 'requestOriginalServer', error)
    }
  }
  const endpoint = `${options.baseUrl}${options.path}`
  try {
    return await fetch(endpoint, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      credentials: 'include',
      redirect: 'error',
      signal: options.signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    if (isTimeoutError(error)) throw new TypeError('原地址不可达：请求超时，请重试')
    throw new TypeError('原地址不可达，认证请求未通过组网通道发送')
  }
}
export async function selectServer(raw: string, mode: ServerAddressMode, allow: boolean, signal: AbortSignal): Promise<string> {
  const candidates = serverCandidates(raw, mode)
  for (const url of candidates) {
    signal.throwIfAborted()
    let exception = allow && url.startsWith('https:')
    let result = await probe(url, signal, exception)
    signal.throwIfAborted()
    if (exception && !result.ok && !result.code.startsWith('certificate') && (result.code !== 'response' || result.status === 502)) {
      // An exception probe may only see its own tunnel's failure. Plain HTTP
      // needs strict TLS to confirm that HTTPS is unavailable; a conflicting
      // verdict (certificate error, any response) must never downgrade.
      const strict = await probeNative(url, signal, false)
      if (strict && ['tls_unavailable', 'port_unavailable'].includes(strict.code)) result = strict
      else if (strict?.ok) {
        result = strict
        exception = false // HTTPS verified without the exception
      } else if (['tls_unavailable', 'port_unavailable'].includes(result.code)) result = { ok: false, code: 'network' }
    }
    if (result.ok) {
      await applyServerPolicy(url, exception)
      signal.throwIfAborted()
      return url
    }
    if (result.code.startsWith('certificate')) throw new Error('HTTPS 证书验证失败；可为此服务器启用不受信任证书连接')
    if (!['tls_unavailable', 'port_unavailable'].includes(result.code)) {
      throw new Error(result.code === 'response' ? `服务器响应不是可用的 ZViewer 接口 (${result.status})` : '无法确定 HTTPS 是否可用，请检查网络或使用自定义完整地址')
    }
  }
  throw new Error('服务器端口不可用或没有提供对应协议')
}
export async function revokeServerConnection(_url: string) {
  await applyServerPolicy('', false)
}
export { connectionUrl }
