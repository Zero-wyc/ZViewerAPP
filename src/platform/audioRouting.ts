import { registerPlugin } from '@capacitor/core'
import type { AudioRoutingPort } from './contracts'
import { getHarmonyBridge, getRuntimePlatform, isCapacitorNative } from './runtime'

interface CapacitorAudioRouting {
  setMediaOnly(options: { enabled: boolean }): Promise<void>
  /** iOS only. */
  setTrackChanging(options: { changing: boolean }): Promise<void>
}

const capacitorAudioRouting = registerPlugin<CapacitorAudioRouting>('AudioRouting')

export const audioRouting: AudioRoutingPort = {
  async setMediaPlaybackPreferred(enabled) {
    if (isCapacitorNative()) {
      await capacitorAudioRouting.setMediaOnly({ enabled })
    } else if (getRuntimePlatform() === 'harmony') {
      await getHarmonyBridge()?.setMediaPlaybackPreferred?.(enabled)
    }
  },
  async setTrackChanging(changing) {
    if (getRuntimePlatform() === 'ios') await capacitorAudioRouting.setTrackChanging({ changing })
  },
}
