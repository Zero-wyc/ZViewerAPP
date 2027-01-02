import { useEffect } from 'react'
import { audioRouting } from '../platform/audioRouting'
import { isWebKitMediaHost } from '../platform/mediaSession'
import { startBackgroundAudioKeepAlive } from './backgroundAudioKeepAlive'

export function useMusicAudioRouting(music: boolean, voiceActive: boolean) {
  useEffect(() => {
    const enabled = music && !voiceActive
    const apply = () => {
      void audioRouting.setMediaPlaybackPreferred(enabled).catch(error => {
        console.warn('[audio-routing] Unable to apply media policy', error)
      })
    }
    apply()
    // Media events do not bubble; capture also covers preloaded replacement audio.
    document.addEventListener('playing', apply, true)
    return () => {
      document.removeEventListener('playing', apply, true)
      void audioRouting.setMediaPlaybackPreferred(false).catch(() => {})
    }
  }, [music, voiceActive])

  useEffect(() => {
    if (music && isWebKitMediaHost()) return startBackgroundAudioKeepAlive()
  }, [music])

  useEffect(() => {
    if (!music) return
    const set = (changing: boolean) => { void audioRouting.setTrackChanging(changing).catch(() => {}) }
    const onEvent = (event: Event) => {
      // The muted background video must not end the grace period of the song.
      if (event.target instanceof HTMLAudioElement) set(event.type !== 'playing')
    }
    const events = ['ended', 'emptied', 'playing']
    events.forEach(type => document.addEventListener(type, onEvent, true))
    return () => {
      events.forEach(type => document.removeEventListener(type, onEvent, true))
      set(false)
    }
  }, [music])
}
