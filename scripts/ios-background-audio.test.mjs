import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'

const root = new URL('../', import.meta.url)
const source = path => readFile(new URL(path, root), 'utf8')

/** Runs the module against a fake clock and fake media elements. */
async function startKeepAlive() {
  let now = 0, nextId = 1
  const timers = new Map(), logs = [], created = []
  const schedule = (callback, delay, repeat) => { timers.set(nextId, { callback, at: now + delay, repeat: repeat && delay }); return nextId++ }
  const advance = ms => {
    const end = now + ms
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      const [id, timer] = due
      now = timer.at
      if (timer.repeat) timer.at += timer.repeat
      else timers.delete(id)
      timer.callback()
    }
    now = end
  }
  class HTMLAudioElement extends EventTarget {
    paused = true; ended = false; error = null; currentTime = 0; duration = 200; marked = false
    constructor(src) { super(); this.src = src; created.push(this) }
    hasAttribute(name) { return name === 'data-lt-media' && this.marked }
    async play() { this.paused = false }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
  }
  const songs = [], listeners = new Map()
  const document = {
    hidden: false,
    querySelectorAll: () => songs,
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: type => listeners.delete(type),
  }
  const context = createContext({
    console, document, HTMLAudioElement, Audio: HTMLAudioElement, Blob, Uint8Array, DataView, Math,
    Date: { now: () => now }, URL: { createObjectURL: () => 'blob:silence', revokeObjectURL() {} },
    setTimeout: (callback, delay) => schedule(callback, delay, false), clearTimeout: id => timers.delete(id),
    setInterval: (callback, delay) => schedule(callback, delay, true), clearInterval: id => timers.delete(id),
  })
  const module = new SourceTextModule(stripTypeScriptTypes(await source('src/mobile/backgroundAudioKeepAlive.ts')), { context })
  await module.link(() => new SyntheticModule(['recordDiagnosticLog'], function () {
    this.setExport('recordDiagnosticLog', (_level, _scope, message) => logs.push(message))
  }, { context }))
  await module.evaluate()
  const stop = module.namespace.startBackgroundAudioKeepAlive()
  const silence = created[0]
  const addSong = () => { const song = new HTMLAudioElement('song'); song.marked = true; songs.push(song); return song }
  const fire = (song, type) => listeners.get(type)?.({ type, target: song })
  return { ...module.namespace, silence, addSong, fire, advance, stop, logs, document, listeners, timers }
}

test('silence starts after the tap has expired and keeps running across a track change', async () => {
  const run = await startKeepAlive()
  const first = run.addSong()
  first.paused = false
  run.fire(first, 'play')
  run.advance(run.START_DELAY_MS - 1)
  assert.equal(run.silence.paused, true)
  run.advance(1)
  assert.equal(run.silence.paused, false)

  // End of the song: pause comes first, then ended; the next song needs 40 seconds to load.
  first.ended = first.paused = true
  run.fire(first, 'pause')
  run.fire(first, 'ended')
  run.advance(40_000)
  assert.equal(run.silence.paused, false)
  first.ended = first.paused = false
  run.fire(first, 'playing')
  run.advance(run.TRACK_CHANGE_GRACE_MS * 3)
  assert.equal(run.silence.paused, false)
})

test('silence stops when the user pauses, when nothing follows, and on cleanup', async () => {
  const run = await startKeepAlive()
  const song = run.addSong()
  const play = () => { song.paused = song.ended = false; run.fire(song, 'play'); run.advance(run.START_DELAY_MS) }
  play()
  song.paused = true
  run.fire(song, 'pause')
  run.advance(run.PAUSE_SETTLE_MS)
  assert.equal(run.silence.paused, true)

  play()
  song.paused = song.ended = true
  run.fire(song, 'ended')
  run.advance(run.TRACK_CHANGE_GRACE_MS)
  assert.equal(run.silence.paused, true)

  play()
  run.stop()
  assert.equal(run.silence.paused, true)
  assert.equal(run.listeners.size, 0)
  assert.equal(run.timers.size, 0)
})

test('a failing preload or an unrelated element does not stop the silence', async () => {
  const run = await startKeepAlive()
  const song = run.addSong(), preload = run.addSong()
  song.paused = false
  run.fire(song, 'play')
  run.advance(run.START_DELAY_MS)
  preload.error = { code: 4 }
  run.fire(preload, 'error')
  run.fire(preload, 'emptied')
  const voice = new song.constructor('voice')
  run.fire(voice, 'pause')
  run.advance(run.TRACK_CHANGE_GRACE_MS * 2)
  assert.equal(run.silence.paused, false)
})

test('the silent track rewinds before its end and never uses the loop attribute', async () => {
  const run = await startKeepAlive()
  run.silence.currentTime = 39
  run.silence.dispatchEvent(new Event('timeupdate'))
  assert.equal(run.silence.currentTime, 39)
  run.silence.currentTime = 40.1
  run.silence.dispatchEvent(new Event('timeupdate'))
  assert.equal(run.silence.currentTime, 0)
  assert.notEqual(run.silence.loop, true)
  const wav = run.createSilentWav(2, 8000)
  assert.equal(wav.length, 44 + 32_000)
  assert.ok(wav.subarray(44).every(byte => byte === 0))
})

test('background track changes are written to the diagnostic log', async () => {
  const run = await startKeepAlive()
  const song = run.addSong()
  run.fire(song, 'playing')
  assert.equal(run.logs.length, 0)
  run.document.hidden = true
  run.fire(song, 'ended')
  assert.match(run.logs[0], /^ended at 0\.0\/200\.0, silence off$/)
})

test('only iOS starts the silent track', async () => {
  const hook = await source('src/mobile/useMusicAudioRouting.ts')
  assert.match(hook, /if \(music && isWebKitMediaHost\(\)\) return startBackgroundAudioKeepAlive\(\)/)
})

test('iOS uses easing curves that WebKit can hand to the compositor', async () => {
  const css = await source('src/mobile/miuix/motion.css')
  const at = css.indexOf('@supports')
  assert.match(css.slice(at), /^@supports \(transition-timing-function: linear\(0, 1\)\) and \(not \(-webkit-touch-callout: none\)\) \{/)
  assert.ok(!css.slice(0, at).includes(': linear('))
})
