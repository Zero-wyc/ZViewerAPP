export type RuntimePlatform = 'web' | 'android' | 'ios' | 'harmony'

export interface BilibiliProxyStatus {
  supported: boolean
  ready: boolean
  loggedIn: boolean
  proxyUrl: string
  sessionVersion: number
  user?: { name?: string; vipStatus?: number; valid?: boolean }
  error?: string
}

export interface BilibiliQrSession {
  qrcodeKey: string
  qrDataUrl: string
}

export interface HarmonyBilibiliQrSession {
  qrcodeKey: string
  qrUrl: string
}

export interface PlayerDisplayPort {
  toggleOrientation(isLandscape: boolean): Promise<void>
  setImmersive(enabled: boolean): Promise<void>
  unlockOrientation(): Promise<void>
}

export interface AudioRoutingPort {
  setMediaPlaybackPreferred(enabled: boolean): Promise<void>
  /** iOS suspends a background app as soon as it falls silent; true asks for time to load the next track. */
  setTrackChanging(changing: boolean): Promise<void>
}

export interface AppLifecyclePort {
  addBackListener(listener: () => void): Promise<() => void>
  minimize(): Promise<void>
  addAppStateListener(listener: (active: boolean) => void): Promise<() => void>
  getActiveState(): Promise<boolean | undefined>
}

export interface PermissionsPort {
  supportsMicrophoneCapture(): boolean
  requestMicrophoneStream(constraints: MediaStreamConstraints): Promise<MediaStream>
}

/** The platform backend owns capture, tracks, codecs and every PeerConnection. UI only relays signaling. */
export type ScreenShareState = 'idle' | 'requesting-permission' | 'starting' | 'sharing' | 'paused' | 'stopping' | 'stopped' | 'error'
export type ScreenShareErrorCode = 'unsupported' | 'permission-denied' | 'capture-start-failed' | 'capture-ended' | 'encoder-failed' | 'transport-failed' | 'cancelled'
export interface ScreenShareCapabilities {
  video: boolean
  microphone: boolean
  systemAudio: boolean
  background: boolean
  experimental: boolean
  maxFrameRate?: number
  reason?: string
}
export interface ScreenShareSession { sessionId: string }
export interface ScreenSharePeer extends ScreenShareSession {
  connectionId: string
  remotePeerId: string
  revision: number
  iceServers?: RTCIceServer[]
}
export interface ScreenShareAudioOptions { systemAudio: boolean; microphone: boolean }
export type ScreenShareResolution = 'native' | '720p' | '1080p' | '1440p' | '2160p'
export interface ScreenShareVideoOptions { resolution: ScreenShareResolution; frameRate: number }
export interface ScreenShareStart extends ScreenShareSession { iceServers: RTCIceServer[]; systemAudio?: boolean; microphone?: boolean; resolution?: ScreenShareResolution; frameRate?: number }
export interface ScreenShareConnectionStats {
  timestamp: number
  connectionId: string
  reports: Record<string, string | number | boolean>[]
}
export interface ScreenShareSettings {
  width: number
  height: number
  /** Measured capture rate; zero until measured. Never report the requested rate as measured. */
  frameRate: number
  /** Requested ceiling and native track configuration are distinct from measured capture FPS. */
  targetFrameRate?: number
  configuredFrameRate?: number
  frameRateMeasured?: boolean
  videoOptions?: ScreenShareVideoOptions
  videoReason?: string
  encoders?: ScreenShareEncoderSettings[]
  audio: boolean
  systemAudio?: boolean
  microphone?: boolean
  microphoneSuppressed?: boolean
  microphoneSuppressionReason?: 'voice' | 'admin-muted'
}
export interface ScreenShareEncoderSettings {
  connectionId: string
  maxFrameRate?: number
  maxBitrate?: number
  scaleResolutionDownBy?: number
  active?: boolean
  degradationPreference?: string
  reason?: string
}
export interface ScreenShareEvent extends ScreenShareSession {
  type: 'state' | 'capture-ended' | 'error' | 'ice' | 'peer-state' | 'stats'
  state?: ScreenShareState
  code?: ScreenShareErrorCode
  connectionId?: string
  remotePeerId?: string
  revision?: number
  candidate?: RTCIceCandidateInit
  connectionState?: RTCPeerConnectionState
  settings?: ScreenShareSettings
}
export interface ScreenShareNativePort {
  getCapabilities(): Promise<ScreenShareCapabilities>
  start(options: ScreenShareStart): Promise<ScreenShareSettings>
  stop(options: ScreenShareSession): Promise<void>
  pause(options: ScreenShareSession): Promise<void>
  resume(options: ScreenShareSession): Promise<void>
  setAudioOptions(options: ScreenShareSession & ScreenShareAudioOptions): Promise<ScreenShareSettings>
  setVideoOptions(options: ScreenShareSession & ScreenShareVideoOptions): Promise<ScreenShareSettings>
  getConnectionStats(options: ScreenSharePeer): Promise<ScreenShareConnectionStats>
  createOffer(options: ScreenSharePeer): Promise<RTCSessionDescriptionInit>
  setAnswer(options: ScreenSharePeer & { description: RTCSessionDescriptionInit }): Promise<void>
  addIceCandidate(options: ScreenSharePeer & { candidate: RTCIceCandidateInit }): Promise<void>
  removePeer(options: ScreenSharePeer): Promise<void>
}

export interface HarmonyNativeBridge {
  easyTierAvailable?: boolean
  easyTierStatus?(): Promise<EasyTierStatusContract>
  easyTierStart?(options: EasyTierStartOptionsContract): Promise<EasyTierStatusContract>
  easyTierStop?(): Promise<EasyTierStatusContract>
  getScreenShareCaptureSupport?(): Promise<{ supported: boolean }>
  armScreenShareCapture?(options: ScreenShareSession): Promise<void>
  cancelScreenShareCapture?(options: ScreenShareSession): Promise<void>
  screenShareCaptureStarted?(options: ScreenShareSession): Promise<void>
  getAppInfo?(): Promise<{ version: string; build: string }>
  openExternalUrl?(url: string): Promise<void>
  configureServerConnection?(policy: { url: string; allowUntrustedCertificate: boolean }): Promise<{ url: string }>
  probeServerConnection?(options: { url: string; allowUntrustedCertificate: boolean }): Promise<{ ok: boolean; code: string; status?: number }>
  requestOriginalServer?(options: {
    baseUrl: string
    path: string
    allowUntrustedCertificate: boolean
    method?: string
    headers?: Record<string, string>
    body?: string
  }): Promise<{ status: number; body: string; headers?: Record<string, string> }>
  saveServerCredential?(options: { id: string; secret: string }): Promise<void>
  readServerCredential?(options: { id: string }): Promise<{ secret: string }>
  removeServerCredential?(options: { id: string }): Promise<void>
  platform?: 'harmony'
  updateMediaSession?(state: SystemMediaState): Promise<void>
  clearMediaSession?(sessionId: string): Promise<void>
  toggleOrientation?(isLandscape: boolean): void | Promise<void>
  getBrightness?(): Promise<{ brightness: number; override: number }>
  setBrightness?(brightness: number): Promise<void>
  setImmersive?(enabled: boolean): void | Promise<void>
  setSystemBarStyle?(dark: boolean): void | Promise<void>
  unlockOrientation?(): void | Promise<void>
  setMediaPlaybackPreferred?(enabled: boolean): void | Promise<void>
  minimizeApp?(): void | Promise<void>
  requestMicrophonePermission?(): boolean | Promise<boolean>
  bilibiliStart?(): Promise<BilibiliProxyStatus>
  bilibiliRegisterHostMedia?(media: BilibiliHostMedia): Promise<void>
  bilibiliStatus?(): Promise<BilibiliProxyStatus>
  bilibiliCreateQr?(): Promise<HarmonyBilibiliQrSession>
  bilibiliPollQr?(key: string): Promise<{ status: number; message?: string; loggedIn?: boolean; proxyStatus?: BilibiliProxyStatus }>
  bilibiliCancelQr?(): Promise<void>
  bilibiliLogout?(): Promise<BilibiliProxyStatus>
}

export interface EasyTierStatusContract {
  state: 'stopped' | 'starting' | 'running' | 'error'
  available: boolean
  forwardPort: number
  virtualIp: string
  message: string
  pid: number
}

export interface EasyTierStartOptionsContract {
  networkName: string
  networkSecret: string
  peers: string[]
  hostVirtualIP: string
  hostPort: number
  scheme?: string
  listenPort?: number
}

export interface BilibiliHostMedia {
  videoUrl: string
  audioUrl: string
  videoBackupUrls?: string[]
  audioBackupUrls?: string[]
  sessionVersion: number
}

export type SystemMediaAction = 'play' | 'pause' | 'stop' | 'previoustrack' | 'nexttrack' | 'seekto'
export interface SystemMediaState {
  sessionId: string
  mediaId: string
  kind: 'audio' | 'video'
  title: string
  artist: string
  album: string
  artwork: string
  /** Standard LRC and the current line; absent for video/no-lyric tracks. */
  lyric?: string
  lyricLine?: string
  playing: boolean
  position: number
  duration: number
  playbackRate: number
  actions: SystemMediaAction[]
}
export interface SystemMediaCommand {
  sessionId: string
  action: SystemMediaAction
  position?: number
}

declare global {
  interface Window {
    zviewerNative?: HarmonyNativeBridge
  }
}
