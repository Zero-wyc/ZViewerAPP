import { registerPlugin } from '@capacitor/core'
import { getRuntimePlatform } from './runtime'

export type EasyTierState = 'stopped' | 'starting' | 'running' | 'error'

export interface EasyTierStatus {
  state: EasyTierState
  available: boolean
  forwardPort: number
  virtualIp: string
  message: string
  pid: number
}

export interface EasyTierStartConfig {
  networkName: string
  networkSecret: string
  peers: string[]
  hostVirtualIP: string
  hostPort: number
  scheme?: string
  listenPort?: number
}

interface NativeEasyTier {
  status(): Promise<EasyTierStatus>
  start(options: EasyTierStartConfig): Promise<EasyTierStatus>
  stop(): Promise<EasyTierStatus>
}

const native = registerPlugin<NativeEasyTier>('EasyTier')

function isAndroid(): boolean {
  try {
    return getRuntimePlatform() === 'android'
  } catch {
    return false
  }
}

function stopFallback(): EasyTierStatus {
  return { state: 'stopped', available: false, forwardPort: 0, virtualIp: '', message: '', pid: 0 }
}

function normalizeStatus(raw: Partial<EasyTierStatus> | null | undefined): EasyTierStatus {
  const state = raw?.state
  return {
    state: state === 'starting' || state === 'running' || state === 'error' || state === 'stopped' ? state : 'stopped',
    available: raw?.available === true,
    forwardPort: typeof raw?.forwardPort === 'number' && Number.isFinite(raw.forwardPort) ? raw.forwardPort : 0,
    virtualIp: typeof raw?.virtualIp === 'string' ? raw.virtualIp : '',
    message: typeof raw?.message === 'string' ? raw.message : '',
    pid: typeof raw?.pid === 'number' && Number.isFinite(raw.pid) ? raw.pid : 0,
  }
}

function normalizeStartConfig(config: EasyTierStartConfig): EasyTierStartConfig {
  const result: EasyTierStartConfig = {
    networkName: config.networkName,
    networkSecret: config.networkSecret,
    peers: Array.isArray(config.peers) ? config.peers.filter((peer): peer is string => typeof peer === 'string') : [],
    hostVirtualIP: config.hostVirtualIP,
    hostPort: config.hostPort,
  }
  if (typeof config.scheme === 'string' && config.scheme !== '') result.scheme = config.scheme
  if (typeof config.listenPort === 'number' && Number.isFinite(config.listenPort)) result.listenPort = config.listenPort
  return result
}

export const easyTier = {
  supported(): boolean {
    return isAndroid()
  },
  async status(): Promise<EasyTierStatus> {
    if (!isAndroid()) return stopFallback()
    return normalizeStatus(await native.status())
  },
  async start(config: EasyTierStartConfig): Promise<EasyTierStatus> {
    if (!isAndroid()) return stopFallback()
    return normalizeStatus(await native.start(normalizeStartConfig(config)))
  },
  async stop(): Promise<EasyTierStatus> {
    if (!isAndroid()) return stopFallback()
    return normalizeStatus(await native.stop())
  },
}
