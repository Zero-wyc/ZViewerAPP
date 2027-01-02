import { serverResource } from './serverUrl'
import { useEffect, useRef, useState } from 'react'
import { getApiUrl } from '@/lib/api'
import type { SystemMediaAction, SystemMediaCommand, SystemMediaState } from '../platform/contracts'
import { clearSystemMedia, isWebKitMediaHost, listenSystemMedia, updateSystemMedia, usesNativeMediaSession } from '../platform/mediaSession'
import { musicCoverUrl } from '../upstream/modules/music/utils/neteaseImage'

type MediaSnapshot = Omit<SystemMediaState, 'sessionId'>
interface MediaBinding {
  getSnapshot(): MediaSnapshot | null
  onAction(action: SystemMediaAction, position?: number): void
}

export function systemArtworkUrl(cover?: string | null): string {
  if (!cover) return ''
  try {
    const base = getApiUrl() || location.origin
    const artwork = musicCoverUrl(cover, 600, base)
    const resource = serverResource(base, artwork)
    const url = new URL(resource.startsWith('//') ? `https:${resource}` : resource, `${base}/`)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : ''
  } catch { return '' }
}

const WEB_ACTIONS: MediaSessionAction[] = ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward']

/**
 * iOS shows only a title and an artist line, with no lyrics field. Songs with lyrics put
 * "song - artist" in the title and the current line below it.
 */
export function webKitNowPlayingText({ title, artist, lyric, lyricLine }: Pick<MediaSnapshot, 'title' | 'artist' | 'lyric' | 'lyricLine'>) {
  if (!lyric) return { title, artist }
  return { title: artist ? `${title} - ${artist}` : title, artist: lyricLine || artist }
}

/** iOS replaces the previous/next buttons with ±10s ones as soon as both kinds are registered. */
export function webActionSupported(action: MediaSessionAction, supported: SystemMediaAction[], webKitHost: boolean): boolean {
  if (action !== 'seekbackward' && action !== 'seekforward') return supported.includes(action as SystemMediaAction)
  return supported.includes('seekto') && !(webKitHost && supported.includes('nexttrack'))
}

/** One owner per player. Native sessions also own the background playback lease. */
export function useSystemMediaSession(binding: MediaBinding): void {
  const [sessionId] = useState(() => `zv-${crypto.randomUUID()}`)
  const current = useRef(binding)
  useEffect(() => { current.current = binding })
  useEffect(() => {
    const native = usesNativeMediaSession()
    const webKitHost = isWebKitMediaHost()
    const web = !native && 'mediaSession' in navigator ? navigator.mediaSession : null
    let disposed = false
    let removeListener: (() => void) | undefined
    let reportedError = false
    const report = (error: unknown) => {
      if (!reportedError && !disposed) console.warn('System media session unavailable', error)
      reportedError = true
    }
    const command = ({ sessionId: owner, action, position }: SystemMediaCommand) => {
      if (owner !== sessionId || disposed) return
      const snapshot = current.current.getSnapshot()
      if (!snapshot?.actions.includes(action)) return
      current.current.onAction(action, position)
    }
    if (native) {
      void listenSystemMedia(command).then(remove => {
        if (disposed) remove()
        else removeListener = remove
      }).catch(report)
    }
    const onWebAction = (action: MediaSessionAction, details: MediaSessionActionDetails) => {
      const snapshot = current.current.getSnapshot()
      if (!snapshot) return
      let translated: SystemMediaAction = action as SystemMediaAction
      let position = details.seekTime
      if (action === 'seekbackward' || action === 'seekforward') {
        translated = 'seekto'
        position = snapshot.position + (action === 'seekbackward' ? -1 : 1) * (details.seekOffset ?? 10)
      }
      if (position !== undefined) position = Math.max(0, Math.min(position, snapshot.duration || Infinity))
      command({ sessionId, action: translated, position })
    }
    const registered = new Set<MediaSessionAction>()
    const syncWebActions = (supported: SystemMediaAction[]) => {
      for (const action of WEB_ACTIONS) {
        const wanted = webActionSupported(action, supported, webKitHost)
        if (wanted === registered.has(action)) continue
        if (wanted) registered.add(action)
        else registered.delete(action)
        try { web?.setActionHandler(action, wanted ? details => onWebAction(action, details) : null) } catch { /* Optional browser action. */ }
      }
    }
    let metadata: MediaMetadata | null = null
    let metadataArtwork = ''
    const syncWebMetadata = (snapshot: MediaSnapshot | null) => {
      if (!web) return
      if (!snapshot || typeof MediaMetadata !== 'function') {
        metadata = web.metadata = null
        return
      }
      const text = webKitHost ? webKitNowPlayingText(snapshot) : { title: snapshot.title, artist: snapshot.artist }
      // A new object downloads the cover again, so lyric changes only edit the current one.
      if (!metadata || metadataArtwork !== snapshot.artwork) {
        metadataArtwork = snapshot.artwork
        metadata = web.metadata = new MediaMetadata({
          ...text, album: snapshot.album, artwork: snapshot.artwork ? [{ src: snapshot.artwork }] : [],
        })
        return
      }
      if (metadata.title !== text.title) metadata.title = text.title
      if (metadata.artist !== text.artist) metadata.artist = text.artist
      if (metadata.album !== snapshot.album) metadata.album = snapshot.album
    }
    const update = () => {
      const snapshot = current.current.getSnapshot()
      if (native) {
        void (snapshot ? updateSystemMedia({ ...snapshot, sessionId }) : clearSystemMedia(sessionId)).catch(report)
        return
      }
      if (!web) return
      syncWebActions(snapshot?.actions ?? [])
      syncWebMetadata(snapshot)
      web.playbackState = snapshot ? snapshot.playing ? 'playing' : 'paused' : 'none'
      try {
        web.setPositionState(snapshot?.duration ? {
          duration: snapshot.duration, position: Math.min(snapshot.position, snapshot.duration), playbackRate: snapshot.playbackRate,
        } : undefined)
      } catch { /* Unknown duration/live media. */ }
    }
    update()
    const timer = window.setInterval(update, 1000)
    window.addEventListener('zviewer:media-refresh', update)
    document.addEventListener('visibilitychange', update)
    // Media events keep firing on the lock screen and follow lyric lines closer than the timer.
    const onTimeUpdate = () => syncWebMetadata(current.current.getSnapshot())
    // WebKit drops handlers registered before the first playback and shows its own ±10s buttons.
    const onPlaying = () => {
      registered.clear()
      syncWebActions(current.current.getSnapshot()?.actions ?? [])
    }
    if (webKitHost) {
      document.addEventListener('timeupdate', onTimeUpdate, true)
      document.addEventListener('playing', onPlaying, true)
    }
    return () => {
      disposed = true
      clearInterval(timer)
      removeListener?.()
      window.removeEventListener('zviewer:media-refresh', update)
      document.removeEventListener('visibilitychange', update)
      document.removeEventListener('timeupdate', onTimeUpdate, true)
      document.removeEventListener('playing', onPlaying, true)
      if (native) void clearSystemMedia(sessionId).catch(() => {})
      else if (web) {
        syncWebActions([])
        syncWebMetadata(null)
        web.playbackState = 'none'
        try { web.setPositionState() } catch { /* optional */ }
      }
    }
  }, [sessionId])
  useEffect(() => { window.dispatchEvent(new Event('zviewer:media-refresh')) }, [binding])
}
