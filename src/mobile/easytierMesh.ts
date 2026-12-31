import { easyTier, type EasyTierStartConfig, type EasyTierStatus } from '../platform/easytier'

/**
 * EasyTier 自动组网（客户端）：
 * - 后端开启自动组网后，会通过 /api/easytier/hint 下发网络名/密钥/对端/宿主虚拟 IP；
 * - App 用内置的 easytier-core（no_tun + 本机端口转发）加入虚拟网络；
 * - 就绪后把服务端地址从「隧道链接」切换到 127.0.0.1:<转发端口>，断线时再回退到隧道链接
 *   重新同步信息并重新组网。
 */
export interface EasytierHint {
  ready: boolean
  networkName?: string
  networkSecret?: string
  peers?: string[]
  hostVirtualIP?: string
  hostPort?: number
  scheme?: string
  accessURL?: string
  updatedAt?: number
  reason?: string
}

export const MESH_TUNNEL_LINK_KEY = 'zviewer-mesh-tunnel-link'
export const MESH_HINT_PATH = '/api/easytier/hint'
/** 与 ZViewer CLI 保持一致：本机转发端口落在 19333–19400。 */
export const MESH_LOOPBACK_PORT_MIN = 19333
export const MESH_LOOPBACK_PORT_MAX = 19400
export const MESH_LOOPBACK_PORT_COUNT = MESH_LOOPBACK_PORT_MAX - MESH_LOOPBACK_PORT_MIN + 1
/** EasyTier 在 guest 侧写死的协议默认值。 */
const DEFAULT_SCHEME = 'http'
const DEFAULT_HOST_PORT = 3333

export function readTunnelLink(): string {
  try { return localStorage.getItem(MESH_TUNNEL_LINK_KEY) || '' } catch { return '' }
}

export function saveTunnelLink(raw: string): string {
  const text = raw.trim()
  try {
    if (text) localStorage.setItem(MESH_TUNNEL_LINK_KEY, text)
    else localStorage.removeItem(MESH_TUNNEL_LINK_KEY)
  } catch { /* storage 不可用时只影响记住能力 */ }
  return text
}

/** 判断地址是不是本机 EasyTier 转发端口（19333–19400）。 */
export function isMeshLoopbackUrl(raw: string): boolean {
  let parsed: URL
  try { parsed = new URL(raw) } catch { return false }
  const host = parsed.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') return false
  const port = Number(parsed.port)
  return Number.isInteger(port) && port >= MESH_LOOPBACK_PORT_MIN && port <= MESH_LOOPBACK_PORT_MAX
}

/** 本机转发地址：服务端协议 + 127.0.0.1 + 转发端口。 */
export function meshLoopbackUrl(scheme: string | undefined, forwardPort: number): string {
  if (!Number.isInteger(forwardPort) || forwardPort < MESH_LOOPBACK_PORT_MIN || forwardPort > MESH_LOOPBACK_PORT_MAX) return ''
  const protocol = scheme === 'https' ? 'https' : DEFAULT_SCHEME
  return `${protocol}://127.0.0.1:${forwardPort}`
}

export function normalizeEasytierHint(data: unknown): EasytierHint | null {
  if (!data || typeof data !== 'object') return null
  const source = data as Record<string, unknown>
  const nested = source.hint
  const hint = (nested && typeof nested === 'object' ? nested : source) as Record<string, unknown>
  const ready = hint.ready === true
  const out: EasytierHint = { ready }
  if (typeof hint.networkName === 'string') out.networkName = hint.networkName
  if (typeof hint.networkSecret === 'string') out.networkSecret = hint.networkSecret
  if (Array.isArray(hint.peers)) out.peers = hint.peers.filter((item): item is string => typeof item === 'string')
  if (typeof hint.hostVirtualIP === 'string') out.hostVirtualIP = hint.hostVirtualIP
  if (typeof hint.hostPort === 'number') out.hostPort = hint.hostPort
  if (typeof hint.scheme === 'string') out.scheme = hint.scheme
  if (typeof hint.accessURL === 'string') out.accessURL = hint.accessURL
  if (typeof hint.updatedAt === 'number') out.updatedAt = hint.updatedAt
  if (typeof hint.reason === 'string') out.reason = hint.reason
  return out
}

export function hintIsUsable(hint: EasytierHint | null): hint is EasytierHint & Required<Pick<EasytierHint, 'networkName' | 'networkSecret' | 'hostVirtualIP' | 'hostPort'>> {
  return Boolean(
    hint && hint.ready &&
    hint.networkName?.trim() && hint.networkSecret &&
    hint.hostVirtualIP?.trim() && hint.hostPort && hint.hostPort > 0 && hint.hostPort <= 65535,
  )
}

export function hintToStartConfig(hint: EasytierHint): EasyTierStartConfig | null {
  if (!hintIsUsable(hint)) return null
  const hostPort = hint.hostPort && hint.hostPort > 0 ? hint.hostPort : DEFAULT_HOST_PORT
  const hintPeers = (Array.isArray(hint.peers) ? hint.peers : [])
    .filter(peer => typeof peer === 'string')
  const publicPeers = hintPeers.filter(peer => !isLan192168Peer(peer))
  return {
    networkName: hint.networkName.trim().toLowerCase(),
    networkSecret: hint.networkSecret,
    // Keep a LAN-only hint usable when the phone is on the same LAN. If a
    // public or relay peer exists, omit 192.168/16 entries that cannot help a
    // phone connecting through a tunnel or cellular network.
    peers: publicPeers.length ? publicPeers : hintPeers,
    hostVirtualIP: hint.hostVirtualIP.trim(),
    hostPort,
    scheme: hint.scheme || DEFAULT_SCHEME,
  }
}

/** 192.168.0.0/16 只有同一局域网里的设备能连上，手机走蜂窝/公网时永远连不上，只会让 EasyTier 一直重试。 */
export function isLan192168Peer(peer: string): boolean {
  try { return new URL(peer.trim()).hostname.startsWith('192.168.') } catch { return false }
}

export function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** 一直轮询原生插件状态，直到 EasyTier 进程就绪（拿到转发端口）或报错/超时。 */
export async function waitForMeshReady(timeoutMs = 30000, onUpdate?: (status: EasyTierStatus) => void): Promise<EasyTierStatus> {
  const deadline = Date.now() + timeoutMs
  let last: EasyTierStatus = await easyTier.status()
  while (Date.now() < deadline) {
    last = await easyTier.status()
    onUpdate?.(last)
    if (last.state === 'running' && last.forwardPort > 0) return last
    if (last.state === 'error') throw new Error(last.message || 'EasyTier 启动失败')
    await wait(900)
  }
  throw new Error(last.message || 'EasyTier 启动超时')
}

export function describeMeshStatus(status: EasyTierStatus | null): string {
  if (!status) return '未组网'
  if (!status.available) return 'EasyTier 不可用'
  switch (status.state) {
    case 'running': return status.forwardPort > 0 ? `组网已连接 · 127.0.0.1:${status.forwardPort}` : '组网已启动'
    case 'starting': return '正在加入组网'
    case 'error': return status.message || '组网异常'
    default: return '组网已断开'
  }
}
