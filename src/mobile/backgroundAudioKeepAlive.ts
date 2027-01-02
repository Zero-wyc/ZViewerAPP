import { recordDiagnosticLog } from '../platform/diagnosticLog'

/**
 * Keeps a silent track playing next to the song on iOS.
 *
 * When the last playing media element of a background page stops, WebKit deactivates the audio
 * session at once (MediaSessionManageriOS::sessionWillEndPlayback), even if the next song starts a
 * moment later. iOS then suspends the app and does not let it take the session back from the
 * background, so the next song never starts. A second element that keeps playing avoids the gap.
 */

/** How long the next song may take to start before the silence is given up. */
export const TRACK_CHANGE_GRACE_MS = 60_000
/** A pause followed by a play within this time is a track change, not the user pausing. */
export const PAUSE_SETTLE_MS = 1_500
/**
 * The silence starts after the tap that started the song has expired. WebKit shows the element the
 * user touched last on the lock screen, which has to stay the song.
 */
export const START_DELAY_MS = 6_000

const SILENCE_SECONDS = 60
/** Jump back long before the end: the loop attribute sometimes leaves WebKit stuck at 0. */
const REWIND_AT_SECONDS = 40
const SAMPLE_RATE = 8_000

/** 16-bit mono PCM: an all-zero payload is silence. */
export function createSilentWav(seconds = SILENCE_SECONDS, sampleRate = SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const dataLength = seconds * sampleRate * 2
  const bytes = new Uint8Array(44 + dataLength)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i) }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, dataLength, true)
  return bytes
}

const FREEZE_CHECK_MS = 5_000

/** The preloaded next song carries the mark too, and fires emptied or error while the current one plays. */
const songPlaying = () => [...document.querySelectorAll<HTMLAudioElement>('audio[data-lt-media]')]
  .some(song => !song.paused && !song.ended && !song.error)

const SONG_EVENTS = ['play', 'playing', 'pause', 'ended', 'emptied', 'error']

const log = (message: string) => recordDiagnosticLog('info', 'music-background', message)

/** Follows the listen-together player (elements marked data-lt-media). Returns the cleanup. */
export function startBackgroundAudioKeepAlive(): () => void {
  const url = URL.createObjectURL(new Blob([createSilentWav()], { type: 'audio/wav' }))
  // Stays out of the document, so its events never reach the listeners that follow the song.
  const silence = new Audio(url)
  silence.addEventListener('timeupdate', () => { if (silence.currentTime >= REWIND_AT_SECONDS) silence.currentTime = 0 })
  let startTimer: ReturnType<typeof setTimeout> | undefined
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  const start = () => {
    startTimer = undefined
    void silence.play().catch(error => console.warn('[audio-keep-alive] Unable to start', error))
  }
  silence.addEventListener('ended', start)
  const stop = () => {
    clearTimeout(startTimer)
    startTimer = undefined
    silence.pause()
  }
  const onSongEvent = (event: Event) => {
    const song = event.target
    if (!(song instanceof HTMLAudioElement) || !song.hasAttribute('data-lt-media')) return
    if (document.hidden) log(`${event.type} at ${song.currentTime.toFixed(1)}/${song.duration.toFixed(1)}${song.error ? ` code ${song.error.code}` : ''}, silence ${silence.paused ? 'off' : 'on'}`)
    clearTimeout(stopTimer)
    if (event.type === 'play' || event.type === 'playing') {
      if (silence.paused) startTimer ??= setTimeout(start, START_DELAY_MS)
      return
    }
    // A song that reaches its end fires pause as well.
    stopTimer = setTimeout(() => { if (!songPlaying()) stop() }, event.type === 'pause' && !song.ended ? PAUSE_SETTLE_MS : TRACK_CHANGE_GRACE_MS)
  }
  // A late timer means iOS froze the page: the one thing that cannot be seen in a simulator.
  let lastTick = Date.now()
  const freezeTimer = setInterval(() => {
    const late = Date.now() - lastTick - FREEZE_CHECK_MS
    lastTick = Date.now()
    if (late > FREEZE_CHECK_MS) log(`page was frozen for ${Math.round(late / 1000)}s, silence ${silence.paused ? 'off' : 'on'}`)
  }, FREEZE_CHECK_MS)
  SONG_EVENTS.forEach(type => document.addEventListener(type, onSongEvent, true))
  return () => {
    SONG_EVENTS.forEach(type => document.removeEventListener(type, onSongEvent, true))
    clearTimeout(stopTimer)
    clearInterval(freezeTimer)
    stop()
    silence.removeAttribute('src')
    silence.load()
    URL.revokeObjectURL(url)
  }
}
