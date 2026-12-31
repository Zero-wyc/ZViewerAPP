// Only the selected server origin maps to the per-session native loopback channel.
let binding: { origin: string; targetOrigin: string; localOrigin: string; prefix: string; logicalPath: string; targetPath: string } | null = null
function notifyTransportChanged() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
    window.dispatchEvent(new Event('zviewer:connection-transport-changed'))
  }
}
export function bindConnectionTransport(server: string, transport: string, target = server) {
  const remote = new URL(server), local = new URL(transport), physical = new URL(target)
  binding = remote.origin === local.origin ? null : {
    origin: remote.origin, targetOrigin: physical.origin, localOrigin: local.origin,
    prefix: local.pathname.slice(0, local.pathname.length - physical.pathname.replace(/\/$/, '').length).replace(/\/$/, ''),
    logicalPath: remote.pathname.replace(/\/$/, ''), targetPath: physical.pathname.replace(/\/$/, ''),
  }
  notifyTransportChanged()
}
export function clearConnectionTransport() {
  binding = null
  notifyTransportChanged()
}
/** True when the selected requests are currently served by an installed native channel. */
export function hasConnectionTransport(): boolean {
  return binding !== null
}
/** Mesh channels use the reserved EasyTier loopback port range. */
export function isMeshConnectionTransport(): boolean {
  if (!binding) return false
  try {
    const target = new URL(binding.targetOrigin)
    const port = Number(target.port)
    return (target.hostname === '127.0.0.1' || target.hostname === 'localhost') && port >= 19333 && port <= 19400
  } catch { return false }
}
/** Strip the private connection channel before persisting or broadcasting URLs. */
export function logicalConnectionUrl(raw: string): string {
  if (!binding) return raw
  try {
    const u = new URL(raw)
    const websocket = u.protocol === 'ws:'
    if (websocket) u.protocol = 'http:'
    if (u.origin !== binding.localOrigin ||
      (u.pathname !== binding.prefix && !u.pathname.startsWith(binding.prefix + '/'))) return raw
    const path = u.pathname.slice(binding.prefix.length)
    return `${websocket ? binding.origin.replace(/^http/, 'ws') : binding.origin}${binding.logicalPath}${path.slice(binding.targetPath.length)}${u.search}${u.hash}`
  } catch { return raw }
}
export function connectionUrl(raw: string): string {
  if (!binding) return raw
  try {
    const u = new URL(raw)
    const websocket = u.protocol === 'wss:' || u.protocol === 'ws:'
    if (websocket) u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:'
    const path = u.origin === binding.origin ? binding.logicalPath : binding.targetPath
    if ((u.origin !== binding.origin && u.origin !== binding.targetOrigin) ||
      (u.pathname !== path && !u.pathname.startsWith(path + '/'))) return raw
    return `${websocket ? binding.localOrigin.replace(/^http/, 'ws') : binding.localOrigin}${binding.prefix}${binding.targetPath}${u.pathname.slice(path.length)}${u.search}${u.hash}`
  } catch { return raw }
}
