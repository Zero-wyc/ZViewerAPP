import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { assDialogueLine, assScriptPrologue } from '../src/upstream/modules/subtitles/ass-source.ts'
import {
  SUBTITLE_FONT_SCALE_DEFAULT,
  SUBTITLE_FONT_SCALE_MAX,
  SUBTITLE_FONT_SCALE_MIN,
  SUBTITLE_STYLE_REFERENCE_HEIGHT,
  clampFontScale,
  resolveSubtitleRenderMetrics,
} from '../src/upstream/modules/subtitles/render-metrics.ts'
import { SUBTITLE_SETTINGS_DEBOUNCE_MS } from '../src/upstream/modules/subtitles/sync-payload.ts'

const upstream = new URL('../src/upstream/', import.meta.url)
const sources = new Map(await Promise.all([
  'hooks/useSubtitles.ts',
  'lib/subtitleParser.ts',
  'modules/subtitles/render-metrics.ts',
  'modules/subtitles/sync-payload.ts',
].map(async path => [
  path, stripTypeScriptTypes(await readFile(new URL(path, upstream), 'utf8')),
])))

async function mount({ isHost = true, mkv = {} } = {}) {
  let state
  const emitted = []
  const handlers = new Map()
  const effects = []
  const cleanups = []
  const socket = {
    emit: (event, payload) => emitted.push([event, structuredClone(payload)]),
    on: (event, handler) => handlers.set(event, handler),
    off(event, handler) {
      assert.equal(handlers.get(event), handler)
      handlers.delete(event)
    },
  }
  const context = createContext({
    AbortController, setTimeout, clearTimeout, console: { ...console, error() {} },
  })
  const mocks = {
    react: {
      useEffect: effect => effects.push(effect),
      useCallback: fn => fn,
      useMemo: compute => compute(),
      useRef: current => ({ current }),
      useState(initial) {
        state = initial()
        return [state, update => { state = update(state) }]
      },
    },
    '@/hooks/useSocket': { useSocket: () => ({ socket }) },
    '@/lib/api': { apiFetch: () => assert.fail('unexpected apiFetch') },
    '@/modules/server-files/serverFilesApi': { buildServerFileProxyUrl: path => path },
    '@/modules/subtitles/mkv-embedded': {
      probeMkvSubtitleTracks: () => assert.fail('unexpected MKV probe'),
      streamMkvSubtitleTrack: () => assert.fail('unexpected MKV stream'),
      ...mkv,
    },
    '@/modules/subtitles/emby-mkv-match': {
      matchEmbyTrackToMkvTrack: () => assert.fail('unexpected Emby fallback'),
    },
    '@/modules/player/services/url-proxy': { appendAuthToken: url => url },
  }
  const module = new SourceTextModule(sources.get('hooks/useSubtitles.ts'), { context })
  await module.link(specifier => {
    const source = sources.get(`${specifier.slice(2)}.ts`)
    if (source) return new SourceTextModule(source, { context })
    const exports = mocks[specifier]
    assert.ok(exports, `unexpected import ${specifier}`)
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  const hook = module.namespace.useSubtitles({ isHost, roomId: 'room' })
  for (const effect of effects) {
    const cleanup = effect()
    if (cleanup) cleanups.push(cleanup)
  }
  return {
    hook, emitted, handlers,
    state: () => structuredClone(state),
    receive: (event, payload) => handlers.get(event)(payload),
    unmount: () => cleanups.forEach(cleanup => cleanup()),
  }
}

const prologue = assScriptPrologue('[Script Info]\r\nTitle: Fixture\r\n')
const dialogue = `${assDialogueLine('0,0,Default,,0,0,0,,Hello, world', 1000, 2000)}\n`
const ass = prologue + dialogue
const cue = { start: 1, end: 2, text: 'Hello' }

test('host font changes coalesce into one scalar-only settings payload at 180 ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { hook, emitted } = await mount()
  assert.equal(SUBTITLE_SETTINGS_DEBOUNCE_MS, 180)
  hook.setFontScale(7)
  t.mock.timers.tick(90)
  hook.setFontScale(8.5)
  t.mock.timers.tick(89)
  assert.deepEqual(emitted, [])
  t.mock.timers.tick(1)
  assert.deepEqual(emitted, [['subtitle-settings', {
    roomId: 'room', enabled: false, activeIndex: -1, fontScale: 8.5, offset: 0,
    shiftX: 0, shiftY: 0, strokeWidth: 0, shadowBlur: 4, fontFamily: '',
  }]])
})

test('adding an ASS/SSA track sends current settings and track contents immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { hook, emitted, state } = await mount()
  hook.setFontScale(9)
  hook.addTrackFromContent(ass, 'fixture.ssa', 'ssa')

  const [track] = state().subtitleTracks
  assert.equal(track.cues[0].text, 'Hello, world')
  assert.deepEqual(track.source, { format: 'ass', text: ass })
  assert.equal(track.sourceComplete, true)
  assert.deepEqual(emitted.map(([event]) => event), ['subtitle-settings', 'subtitle-tracks'])
  assert.equal(emitted[0][1].fontScale, 9)
  assert.equal(emitted[0][1].enabled, true)
  assert.equal(emitted[0][1].activeIndex, 0)
  assert.equal('tracks' in emitted[0][1], false)
  assert.deepEqual(emitted[1][1], { roomId: 'room', tracks: [track] })
  t.mock.timers.tick(180)
  assert.equal(emitted.length, 2)
})

test('viewer requests cached subtitles and merges each split packet independently', async () => {
  const { emitted, handlers, receive, state, unmount } = await mount({ isHost: false })
  assert.deepEqual(emitted, [['subtitle-request', { roomId: 'room' }]])
  assert.equal(new Set(handlers.values()).size, 1)
  const tracks = [
    { label: 'ASS', cues: [cue], source: { format: 'ass', text: ass }, sourceComplete: true },
    { label: 'PGS', cues: [cue], bitmap: true },
  ]
  receive('subtitle-settings', { enabled: true, activeIndex: 1, fontScale: 8, offset: 1 })
  assert.deepEqual(state().subtitleTracks, [])
  const settings = state()
  receive('subtitle-tracks', { tracks })
  assert.deepEqual(state(), { ...settings, subtitleTracks: tracks })
  receive('subtitle-settings', { shadowBlur: 0 })
  assert.deepEqual(state(), { ...settings, subtitleTracks: tracks, subtitleShadowBlur: 0 })
  unmount()
  assert.equal(handlers.size, 0)
})

test('a legacy full update without fontScale retains the viewer scale', async () => {
  const { receive, state } = await mount({ isHost: false })
  assert.equal(state().subtitleFontScale, 6)
  receive('subtitle-settings', { fontScale: 7.5 })
  const tracks = [{ label: 'Legacy', cues: [cue] }]
  receive('subtitle-update', { enabled: true, activeIndex: 0, tracks, fontSize: 30 })
  assert.equal(state().subtitleFontScale, 7.5)
  assert.equal(state().subtitleEnabled, true)
  assert.equal(state().activeTrackIndex, 0)
  assert.deepEqual(state().subtitleTracks, tracks)
})

test('viewer local preferences survive host settings while tracks still update', async () => {
  const { hook, receive, state, emitted } = await mount({ isHost: false })
  hook.setFontScale(10)
  receive('subtitle-settings', { fontScale: 4, enabled: true, offset: 2 })
  const tracks = [{ label: 'Host', cues: [cue] }]
  receive('subtitle-tracks', { tracks })
  assert.equal(state().subtitleFontScale, 10)
  assert.equal(state().subtitleEnabled, false)
  assert.equal(state().subtitleOffset, 0)
  assert.deepEqual(state().subtitleTracks, tracks)
  assert.equal(emitted.length, 1)
})

test('unmount cancels pending host settings', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { hook, emitted, unmount } = await mount()
  hook.setEnabled(true)
  unmount()
  t.mock.timers.tick(180)
  assert.deepEqual(emitted, [])
})

test('font size follows picture height and 720p is the stroke and shadow baseline', () => {
  for (const pictureHeight of [180, 200, 360, 720, 900, 1080, 2160]) {
    assert.equal(resolveSubtitleRenderMetrics({ fontScale: 6, pictureHeight }).fontSizePx,
      pictureHeight * 6 / 100)
  }
  for (const [pictureHeight, fontSizePx, strokeWidthPx, shadowBlurPx] of [
    [0, 20, 2, 4],
    [360, 21.6, 1, 2],
    [SUBTITLE_STYLE_REFERENCE_HEIGHT, 43.2, 2, 4],
  ]) {
    assert.deepEqual(resolveSubtitleRenderMetrics({
      fontScale: 6, pictureHeight, strokeWidth: 2, shadowBlur: 4,
    }), { fontSizePx, strokeWidthPx, shadowBlurPx })
  }
  assert.deepEqual(resolveSubtitleRenderMetrics({ fontScale: 6, pictureHeight: 360 }), {
    fontSizePx: 21.6, strokeWidthPx: 0, shadowBlurPx: 0,
  })
})

test('clampFontScale handles the bounds, fractional values and non-finite input', () => {
  assert.equal(clampFontScale(1), SUBTITLE_FONT_SCALE_MIN)
  assert.equal(clampFontScale(20), SUBTITLE_FONT_SCALE_MAX)
  assert.equal(clampFontScale(6.5), 6.5)
  assert.equal(clampFontScale(Number.NaN), SUBTITLE_FONT_SCALE_DEFAULT)
  assert.equal(resolveSubtitleRenderMetrics({ fontScale: 20, pictureHeight: 1000 }).fontSizePx, 120)
})

test('ASS stream finalizes and broadcasts the assembled source once on success or interruption', async () => {
  for (const interrupted of [false, true]) {
    let deliver, complete, fail
    const { hook, emitted, state } = await mount({
      mkv: {
        streamMkvSubtitleTrack: (_url, _trackNumber, options) => {
          deliver = options
          return new Promise((resolve, reject) => { complete = resolve; fail = reject })
        },
      },
    })
    const extract = hook.extractEmbeddedTrack(
      { kind: 'server-files', path: '/fixture.mkv' },
      { frontend: true, trackNumber: 1, label: 'ASS' },
    )
    deliver.onSource({ first: true, text: ass })
    deliver.onChunk({ format: 'ass', text: ass })
    assert.equal(await extract, 1)
    assert.equal(state().subtitleTracks[0].sourceComplete, false)
    const tail = `${assDialogueLine('1,0,Default,,0,0,0,,Second', 3000, 4000)}\n`
    deliver.onSource({ first: false, text: tail })
    deliver.onChunk({ format: 'ass', text: prologue + tail })
    assert.deepEqual(emitted, [])
    if (interrupted) fail(new Error('stream interrupted'))
    else complete()
    await Promise.resolve()

    const [track] = state().subtitleTracks
    assert.deepEqual(track.source, { format: 'ass', text: ass + tail })
    assert.equal(track.sourceComplete, true)
    assert.deepEqual(track.cues.map(({ text }) => text), ['Hello, world', 'Second'])
    assert.equal(emitted.length, 2)
    assert.equal(emitted[0][0], 'subtitle-settings')
    assert.deepEqual(emitted[1], ['subtitle-tracks', { roomId: 'room', tracks: [track] }])
  }
})

test('viewer retains richer local cues and host metadata until an empty tracks packet cancels extraction', async () => {
  const started = Promise.withResolvers()
  const stream = Promise.withResolvers()
  const { hook, receive, state } = await mount({
    isHost: false,
    mkv: {
      probeMkvSubtitleTracks: async () => [{ trackNumber: 1, label: 'Local', supported: true }],
      streamMkvSubtitleTrack: (_url, _trackNumber, options) => {
        started.resolve(options)
        return stream.promise
      },
    },
  })
  const extract = hook.loadEmbeddedSubtitles('/fixture.mkv')
  const deliver = await started.promise
  const later = { start: 3, end: 4, text: 'Later' }
  deliver.onChunk({ format: 'srt', cues: [cue, later], bitmap: true })
  assert.equal(await extract, 1)
  assert.equal(state().subtitleTracks[0].bitmap, true)
  receive('subtitle-tracks', {
    tracks: [{ label: 'Local', cues: [cue], lang: 'eng', bitmap: true, sourceComplete: true }],
  })
  const [track] = state().subtitleTracks
  assert.deepEqual(track.cues, [cue, later])
  assert.equal(track.lang, 'eng')
  assert.equal(track.bitmap, true)
  assert.equal(track.sourceComplete, true)
  receive('subtitle-tracks', { tracks: [] })
  assert.equal(deliver.signal.aborted, true)
  deliver.onChunk({ format: 'srt', cues: [later] })
  stream.resolve()
  await Promise.resolve()
  assert.deepEqual(state().subtitleTracks, [])
})
