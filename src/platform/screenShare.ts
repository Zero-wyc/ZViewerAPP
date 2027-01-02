import { registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import type { ScreenShareCapabilities, ScreenShareEvent, ScreenShareNativePort } from './contracts'
import { getRuntimePlatform, isCapacitorNative } from './runtime'
import { createHarmonyScreenShare } from './harmonyScreenShare'

interface CapacitorScreenShare extends ScreenShareNativePort {
  addListener(name: 'screenShareEvent', callback: (event: ScreenShareEvent) => void): Promise<PluginListenerHandle>
}
const capacitorScreenShare = registerPlugin<CapacitorScreenShare>('ScreenShare')
let harmony: ScreenShareNativePort | undefined
const unsupported: ScreenShareCapabilities = {
  video: false, microphone: false, systemAudio: false, background: false, experimental: true,
  reason: '此安装包尚未提供原生屏幕共享，请使用已支持的电脑房主共享。',
}

export function getScreenShareNative(): ScreenShareNativePort | undefined {
  if (isCapacitorNative()) return capacitorScreenShare
  if (getRuntimePlatform() === 'harmony') return harmony ??= createHarmonyScreenShare()
  return undefined
}

export async function getScreenShareCapabilities(): Promise<ScreenShareCapabilities> {
  try { return await getScreenShareNative()?.getCapabilities() ?? unsupported }
  catch { return unsupported }
}

export async function subscribeScreenShare(listener: (event: ScreenShareEvent) => void): Promise<() => void> {
  if (isCapacitorNative()) {
    const handle = await capacitorScreenShare.addListener('screenShareEvent', listener)
    return () => { void handle.remove().catch(() => {}) }
  }
  const receive = (event: Event) => listener((event as CustomEvent<ScreenShareEvent>).detail)
  window.addEventListener('zviewer:screen-share', receive)
  return () => window.removeEventListener('zviewer:screen-share', receive)
}
