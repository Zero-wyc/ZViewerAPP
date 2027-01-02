import { getRuntimePlatform } from './runtime'
import { installedAppVersion } from './appUpdates'

export interface DiagnosticLogEntry {
  at: string
  level: 'info' | 'warn' | 'error'
  scope: string
  message: string
}

const MAX_ENTRIES = 300
const MAX_LINE_LEN = 600
const entries: DiagnosticLogEntry[] = []
let installed = false

/**
 * Redacts credentials, tokens, cookies, ICE/SDP secrets, and userinfo in URLs
 * before storing or exporting diagnostic logs for real-device troubleshooting.
 */
export function sanitizeDiagnosticText(input: string): string {
  let text = String(input ?? '')
  if (text.length > MAX_LINE_LEN) text = `${text.slice(0, MAX_LINE_LEN)}…`
  text = text
    // URL user:pass@host
    .replace(/(https?|wss?|capacitor):\/\/[^/\s@]+@/gi, '$1://[redacted]@')
    // Authorization / Bearer headers
    .replace(/(Authorization["']?\s*[:=]\s*["']?\s*)(?:Bearer\s+)?[^\s"',;}\]]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    // Query params carrying tokens/secrets/tickets/passwords
    .replace(/([?&](?:token|access_token|refresh_token|ticket|auth|password|secret|key|sessdata|bili_jct|cookie)=)[^&\s"']+/gi, '$1[redacted]')
    // JSON / key=value sensitive fields
    .replace(/(["']?(?:password|pass|passwd|secret|networkSecret|refreshToken|accessToken|access_token|refresh_token|cookie|set-cookie|sessdata|bili_jct|credential)["']?\s*[:=]\s*["']?)[^"',\s}\]]+/gi, '$1[redacted]')
    // WebRTC SDP / ICE credentials
    .replace(/(a=(?:ice-pwd|ice-ufrag|fingerprint):)[^\r\n\s]+/gi, '$1[redacted]')
  return text
}

function formatArgs(args: unknown[]): string {
  return args.map((item) => {
    if (item instanceof Error) return `${item.name}: ${item.message}`
    if (typeof item === 'string') return item
    try {
      return JSON.stringify(item)
    } catch {
      return String(item)
    }
  }).join(' ')
}

export function recordDiagnosticLog(level: DiagnosticLogEntry['level'], scope: string, message: string) {
  entries.push({
    at: new Date().toISOString(),
    level,
    scope: sanitizeDiagnosticText(scope).slice(0, 48),
    message: sanitizeDiagnosticText(message),
  })
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES)
  }
}

export function getDiagnosticEntries(): readonly DiagnosticLogEntry[] {
  return entries
}

export function clearDiagnosticLogs() {
  entries.length = 0
}

export function installDiagnosticLogCapture() {
  if (installed || typeof window === 'undefined') return
  installed = true
  const origWarn = console.warn.bind(console)
  const origError = console.error.bind(console)
  console.warn = (...args: unknown[]) => {
    recordDiagnosticLog('warn', 'console', formatArgs(args))
    origWarn(...args)
  }
  console.error = (...args: unknown[]) => {
    recordDiagnosticLog('error', 'console', formatArgs(args))
    origError(...args)
  }
  window.addEventListener('error', (event) => {
    recordDiagnosticLog('error', 'window.error', event.message || String(event.error || 'Unknown error'))
  })
  window.addEventListener('unhandledrejection', (event) => {
    recordDiagnosticLog('error', 'unhandledrejection', formatArgs([event.reason]))
  })
}

function probeMediaCapabilitiesSummary(): Record<string, unknown> {
  if (typeof window === 'undefined') return {}
  const video = typeof document !== 'undefined' ? document.createElement('video') : null
  let volumeWritable: boolean | null = null
  if (video) {
    try {
      video.volume = 0.5
      volumeWritable = Math.abs(video.volume - 0.5) < 0.05
    } catch {
      volumeWritable = false
    }
  }
  return {
    isSecureContext: window.isSecureContext,
    origin: window.location?.origin ?? '',
    protocol: window.location?.protocol ?? '',
    viewport: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio || 1}`,
    MediaSource: typeof (window as unknown as { MediaSource?: unknown }).MediaSource !== 'undefined',
    ManagedMediaSource: typeof (window as unknown as { ManagedMediaSource?: unknown }).ManagedMediaSource !== 'undefined',
    videoVolumeWritable: volumeWritable,
    captureStream: Boolean(video && (typeof (video as HTMLVideoElement & { captureStream?: unknown }).captureStream === 'function')),
    OffscreenCanvas: typeof OffscreenCanvas !== 'undefined',
  }
}

export async function buildDiagnosticReport(): Promise<string> {
  const platform = getRuntimePlatform()
  let version = { version: '', build: '' }
  try {
    version = await installedAppVersion()
  } catch { /* fallback empty */ }
  const header = [
    '# ZViewer Sanitized Diagnostic Report',
    `generatedAt: ${new Date().toISOString()}`,
    `platform: ${platform}`,
    `version: ${version.version}${version.build ? ` (${version.build})` : ''}`,
    `userAgent: ${typeof navigator !== 'undefined' ? navigator.userAgent : ''}`,
    `capabilities: ${JSON.stringify(probeMediaCapabilitiesSummary())}`,
    `entries: ${entries.length}`,
    '---',
  ]
  const body = entries.length === 0
    ? ['(no warnings or errors captured)']
    : entries.map(e => `${e.at} [${e.level.toUpperCase()}] [${e.scope}] ${e.message}`)
  return [...header, ...body].join('\n')
}
