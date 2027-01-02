import assert from 'node:assert/strict'
import test from 'node:test'
import { readdir, readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'
import { selectUpdate } from '../src/mobile/appUpdates.ts'

const root = new URL('../', import.meta.url)

async function walkFiles(dirUrl, prefix = '') {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...await walkFiles(new URL(`${entry.name}/`, dirUrl), rel))
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(rel)
    }
  }
  return out
}

// Explicit whitelist of files permitted to branch directly on RuntimePlatform
// values ('android' | 'ios' | 'harmony') outside src/platform/runtime.ts.
// New files must use isCapacitorNative(), isNativeRuntime(), or
// isGlobalAppearanceRuntime(), or be consciously registered here.
const PLATFORM_COMPARISON_WHITELIST = new Set([
  'src/platform/runtime.ts',
  'src/platform/appUpdates.ts',
  'src/platform/audioRouting.ts',
  'src/platform/bilibiliProxy.ts',
  'src/platform/credentialVault.ts',
  'src/platform/easytier.ts',
  'src/platform/lifecycle.ts',
  'src/platform/mediaCapabilities.ts',
  'src/platform/mediaSession.ts',
  'src/platform/permissions.ts',
  'src/platform/playerDisplay.ts',
  'src/platform/screenShare.ts',
  'src/platform/serverConnection.ts',
  'src/mobile/AboutApp.tsx',
  'src/mobile/appUpdates.ts',
  'src/mobile/miuix/SettingsPage.tsx',
  'src/upstream/hooks/useCliAgent.ts',
  'src/upstream/modules/screen-sharing/components/WebrtcWatchPage.tsx',
])

test('platform comparison whitelist blocks accidental new raw platform checks outside runtime.ts', async () => {
  const files = await walkFiles(new URL('src/', root), 'src')
  const comparisonPattern = /(?:getRuntimePlatform\(\)|platform)\s*[!=]==?\s*['"](?:android|ios|harmony)['"]|['"](?:android|ios|harmony)['"]\s*[!=]==?\s*(?:getRuntimePlatform\(\)|platform)/
  const unexpected = []
  for (const rel of files) {
    if (PLATFORM_COMPARISON_WHITELIST.has(rel)) continue
    const text = await readFile(new URL(rel, root), 'utf8')
    if (comparisonPattern.test(text)) unexpected.push(rel)
  }
  assert.deepEqual(unexpected, [], `Unregistered raw platform comparisons found in: ${unexpected.join(', ')}`)
})

test('selectUpdate chooses unsigned IPA only for iOS while Android and Harmony reject unsigned assets', () => {
  const releases = [
    {
      tag_name: 'client-v2.9.0',
      name: 'ZViewer-Client V2.9.0',
      body: 'Release notes',
      html_url: 'https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.9.0',
      assets: [
        {
          name: 'ZViewer-Android-2.9.0-unsigned.apk',
          browser_download_url: 'https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.9.0/ZViewer-Android-2.9.0-unsigned.apk',
          size: 12345678,
        },
        {
          name: 'ZViewer-HarmonyOS-2.9.0-unsigned.hap',
          browser_download_url: 'https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.9.0/ZViewer-HarmonyOS-2.9.0-unsigned.hap',
          size: 12345678,
        },
        {
          name: 'ZViewer-iOS-2.9.0-unsigned.ipa',
          browser_download_url: 'https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.9.0/ZViewer-iOS-2.9.0-unsigned.ipa',
          size: 23456789,
        },
        {
          name: 'ZViewer-iOS-2.9.0-simulator.ipa',
          browser_download_url: 'https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.9.0/ZViewer-iOS-2.9.0-simulator.ipa',
          size: 23456789,
        },
      ],
    },
  ]

  assert.equal(selectUpdate(releases, 'android', '2.8.0'), null)
  assert.equal(selectUpdate(releases, 'harmony', '2.8.0'), null)
  const ios = selectUpdate(releases, 'ios', '2.8.0')
  assert.ok(ios)
  assert.equal(ios.version, '2.9.0')
  assert.equal(ios.assetName, 'ZViewer-iOS-2.9.0-unsigned.ipa')
  assert.equal(ios.releaseUrl, 'https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.9.0')
})

async function loadVault(platform, nativeImpl, harmonyBridge) {
  const source = stripTypeScriptTypes(await readFile(new URL('src/platform/credentialVault.ts', root), 'utf8'))
  const context = createContext({ Map, Error, Promise })
  const imports = {
    '@capacitor/core': { registerPlugin: () => nativeImpl },
    './runtime': {
      getRuntimePlatform: () => platform,
      isCapacitorNative: () => platform === 'android' || platform === 'ios',
      getHarmonyBridge: () => harmonyBridge,
    },
  }
  const mod = new SourceTextModule(source, { context })
  await mod.link(spec => {
    const dep = imports[spec]
    assert.ok(dep, `unexpected import ${spec}`)
    return new SyntheticModule(Object.keys(dep), function () {
      for (const [k, v] of Object.entries(dep)) this.setExport(k, v)
    }, { context })
  })
  await mod.evaluate()
  return mod.namespace
}

test('credentialVault never falls back to memory on iOS, Android, or Harmony', async () => {
  const id = '12345678-abcd-ef01-2345-6789abcdef01'
  for (const platform of ['ios', 'android']) {
    const failing = {
      save: async () => { throw new Error('UNIMPLEMENTED') },
      read: async () => { throw new Error('UNIMPLEMENTED') },
      remove: async () => { throw new Error('UNIMPLEMENTED') },
    }
    const vault = await loadVault(platform, failing, undefined)
    await assert.rejects(vault.saveServerPassword(id, 'secret-pass'), /UNIMPLEMENTED/)
    await assert.rejects(vault.readServerPassword(id), /UNIMPLEMENTED/)
    await assert.rejects(vault.removeServerPassword(id), /UNIMPLEMENTED/)
  }

  const harmonyVault = await loadVault('harmony', {}, {})
  await assert.rejects(harmonyVault.saveServerPassword(id, 'secret-pass'), /鸿蒙原生凭据库不可用/)
  await assert.rejects(harmonyVault.readServerPassword(id), /鸿蒙原生凭据库不可用/)

  const webVault = await loadVault('web', {}, undefined)
  await webVault.saveServerPassword(id, 'web-secret')
  assert.equal(await webVault.readServerPassword(id), 'web-secret')
  await webVault.removeServerPassword(id)
  assert.equal(await webVault.readServerPassword(id), '')
})

async function loadServerConnection(platform, nativeImpl, localFetch) {
  const source = stripTypeScriptTypes(await readFile(new URL('src/platform/serverConnection.ts', root), 'utf8'))
  const context = createContext({
    URL, Response, Error, DOMException, AbortController, AbortSignal, console,
    fetch: localFetch ?? (async () => { throw new Error('web fetch must not be called on iOS') }),
  })
  const imports = {
    '@capacitor/core': { registerPlugin: () => nativeImpl },
    './runtime': {
      getRuntimePlatform: () => platform,
      isCapacitorNative: () => platform === 'android' || platform === 'ios',
      getHarmonyBridge: () => undefined,
    },
    './connectionTransport': { bindConnectionTransport() {}, clearConnectionTransport() {}, connectionUrl: v => v },
    '../mobile/serverUrl': { normalizeServerUrl: v => v, serverCandidates: v => [v] },
  }
  const mod = new SourceTextModule(source, { context })
  await mod.link(spec => new SyntheticModule(Object.keys(imports[spec]), function () {
    for (const [k, v] of Object.entries(imports[spec])) this.setExport(k, v)
  }, { context }))
  await mod.evaluate()
  return mod.namespace
}

test('ServerConnection on iOS uses native plugin and fails closed when unimplemented', async () => {
  const calls = []
  const okNative = {
    configure: async opts => ({ url: 'http://127.0.0.1:19900/chan' }),
    probe: async opts => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async opts => {
      calls.push(opts)
      return { status: 200, body: '{"ok":true}', headers: { 'Content-Type': 'application/json' } }
    },
  }
  const conn = await loadServerConnection('ios', okNative)
  const res = await conn.requestOriginalServer('https://nas.example', '/api/auth/login', true, { method: 'POST', body: '{}' })
  assert.equal(res.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].allowUntrustedCertificate, true)

  const missingNative = {
    configure: async () => { throw Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }) },
    probe: async () => { throw Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }) },
    requestOriginalServer: async () => { throw Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }) },
  }
  const broken = await loadServerConnection('ios', missingNative)
  await assert.rejects(
    broken.requestOriginalServer('https://nas.example', '/api/auth/login', false),
    /iOS原生 ServerConnection\.requestOriginalServer 未实现/,
  )
})

async function loadUrlProxy(locationObj) {
  const source = stripTypeScriptTypes(await readFile(new URL('src/upstream/modules/player/services/url-proxy.ts', root), 'utf8'))
  const context = createContext({
    URL,
    console: { warn() {}, log() {}, error() {} },
    localStorage: { getItem: () => 'tok123' },
    window: { location: locationObj },
  })
  const imports = {
    '../../../../platform/connectionTransport': { connectionUrl: v => v, logicalConnectionUrl: v => v },
    '@/lib/api': { getApiUrl: () => 'https://nas.example' },
    '../../../../mobile/serverUrl': { authenticatedMediaUrl: (_base, url) => url },
  }
  const mod = new SourceTextModule(source, { context })
  await mod.link(spec => new SyntheticModule(Object.keys(imports[spec]), function () {
    for (const [k, v] of Object.entries(imports[spec])) this.setExport(k, v)
  }, { context }))
  await mod.evaluate()
  return mod.namespace
}

test('url-proxy handles capacitor://localhost same-origin and proxies external HTTP media', async () => {
  // Note: in Node.js, new URL('capacitor://localhost/foo').origin is literally "null",
  // exercising the exact cross-engine bug that protocol+host comparison fixes.
  assert.equal(new URL('capacitor://localhost/foo').origin, 'null')
  const proxy = await loadUrlProxy({
    href: 'capacitor://localhost/',
    origin: 'capacitor://localhost',
    protocol: 'capacitor:',
    host: 'localhost',
    hostname: 'localhost',
  })

  assert.equal(proxy.isLocalUrl('capacitor://localhost/assets/app.js'), true)
  assert.equal(proxy.isLocalUrl('capacitor://other/assets/app.js'), false)
  assert.equal(proxy.isLocalUrl('https://localhost/assets/app.js'), false)

  // External HTTP media on capacitor: is proactively proxied like https:
  const httpMedia = proxy.resolveMediaRoute('http://media.lan:8096/video.mp4', undefined, 'mp4')
  assert.match(httpMedia.url, /^https:\/\/nas\.example\/api\/stream\/proxy\?url=/)
  assert.equal(httpMedia.allowFallback, false)

  // Mounted direct link (noProxyFallback) stays direct
  const direct = proxy.resolveMediaRoute('http://media.lan:8096/video.mp4', undefined, 'mp4', { noProxyFallback: true })
  assert.equal(direct.url, 'http://media.lan:8096/video.mp4')
  assert.equal(direct.allowFallback, false)

  // Local CLI proxy stays direct
  const cli = proxy.resolveMediaRoute('http://127.0.0.1:9333/proxy?url=abc', undefined, 'mp4')
  assert.equal(cli.url, 'http://127.0.0.1:9333/proxy?url=abc')
})

test('sanitizeDiagnosticText redacts tokens, passwords, secrets, cookies and ICE credentials', async () => {
  const source = stripTypeScriptTypes(await readFile(new URL('src/platform/diagnosticLog.ts', root), 'utf8'))
  const context = createContext({ Date, JSON, Math, String, Error, console })
  const mod = new SourceTextModule(source, { context })
  await mod.link(spec => new SyntheticModule(
    spec === './runtime' ? ['getRuntimePlatform'] : ['installedAppVersion'],
    function () {
      if (spec === './runtime') this.setExport('getRuntimePlatform', () => 'ios')
      else this.setExport('installedAppVersion', async () => ({ version: '2.8.0', build: '280' }))
    },
    { context },
  ))
  await mod.evaluate()
  const { sanitizeDiagnosticText } = mod.namespace

  const raw = [
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'https://alice:topsecret@nas.example/api/stream?token=abc123&x=1',
    '{"password":"mypass","refreshToken":"rt_xyz","networkSecret":"mesh_key"}',
    'a=ice-pwd:supersecreticepwd a=fingerprint:sha-256:AA:BB:CC',
  ].join(' | ')
  const clean = sanitizeDiagnosticText(raw)
  for (const leaked of ['eyJhbGciOiJIUzI1NiJ9', 'topsecret', 'abc123', 'mypass', 'rt_xyz', 'mesh_key', 'supersecreticepwd', 'AA:BB:CC']) {
    assert.ok(!clean.includes(leaked), `sensitive value leaked: ${leaked} in ${clean}`)
  }
  assert.match(clean, /nas\.example\/api\/stream\?token=\[redacted\]&x=1/)
})

test('rebindActiveServerPolicy refreshes the active loopback channel and clears after revoke', async () => {
  const configured = []
  let port = 19100
  const conn = await loadServerConnection('ios', {
    configure: async opts => {
      configured.push(opts)
      port += 1
      return { url: opts.url ? `http://127.0.0.1:${port}/chan` : '' }
    },
    probe: async () => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async () => ({ status: 200, body: '{}' }),
  })
  assert.equal(conn.shouldRebindLoopbackOnResume(), true)
  assert.equal(await conn.rebindActiveServerPolicy(), false)

  await conn.applyServerPolicy('https://nas.example', true)
  assert.equal(await conn.rebindActiveServerPolicy(), true)
  assert.equal(configured.length, 2)
  assert.deepEqual({ ...configured[1] }, { url: 'https://nas.example', allowUntrustedCertificate: true })

  await conn.revokeServerConnection('https://nas.example')
  assert.equal(await conn.rebindActiveServerPolicy(), false)
})

test('coming back to the foreground keeps a loopback channel that still answers', async () => {
  const native = {
    configure: async opts => ({ url: opts.url ? 'http://127.0.0.1:19101/chan' : '' }),
    probe: async () => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async () => ({ status: 200, body: '{}' }),
  }
  let answers = []
  const asked = []
  const conn = await loadServerConnection('ios', native, async (url, init) => {
    asked.push([url, init.method])
    const answer = answers.shift()
    if (answer instanceof Error) throw answer
    return { status: answer }
  })
  assert.equal(await conn.isActiveChannelAlive(), false)
  assert.equal(asked.length, 0)
  await conn.applyServerPolicy('https://nas.example/', false)

  answers = [204]
  assert.equal(await conn.isActiveChannelAlive(), true)
  assert.deepEqual(asked, [['https://nas.example/', 'OPTIONS']])
  answers = [new TypeError('Load failed'), 204]
  assert.equal(await conn.isActiveChannelAlive(), true)
  answers = [new TypeError('Load failed'), new TypeError('Load failed')]
  assert.equal(await conn.isActiveChannelAlive(), false)
  // Another process may have taken the port.
  answers = [403, 200]
  assert.equal(await conn.isActiveChannelAlive(), false)

  const flow = (await readFile(new URL('src/mobile/useConnectionFlow.ts', root), 'utf8')).replaceAll('\r\n', '\n')
  assert.match(flow, /if \(await isActiveChannelAlive\(\) \|\| disposed\) return\n\s+const rebound = await rebindActiveServerPolicy\(\)/)
})

test('getMediaSourceConstructor and playsvideo codec-probe support ManagedMediaSource fallback', async () => {
  const source = stripTypeScriptTypes(await readFile(new URL('src/platform/mediaCapabilities.ts', root), 'utf8'))
  const mms = { isTypeSupported: mime => mime.includes('avc1'), prototype: {} }
  const ms = { isTypeSupported: mime => mime.includes('hvc1'), prototype: {} }
  const context = createContext({ Math, globalThis: {} })
  const mod = new SourceTextModule(source, { context })
  await mod.link(() => new SyntheticModule(['getRuntimePlatform'], function () {
    this.setExport('getRuntimePlatform', () => 'ios')
  }, { context }))
  await mod.evaluate()
  const { getMediaSourceConstructor, isIosMseFlvRuntime } = mod.namespace

  assert.equal(getMediaSourceConstructor({ ManagedMediaSource: mms }), mms)
  assert.equal(getMediaSourceConstructor({ MediaSource: ms, ManagedMediaSource: mms }), ms)
  assert.equal(getMediaSourceConstructor({}), null)
  assert.equal(isIosMseFlvRuntime(), true)

  // Verify vendor/playsvideo codec-probe works when only ManagedMediaSource exists
  const prevMS = globalThis.MediaSource
  const prevMMS = globalThis.ManagedMediaSource
  delete globalThis.MediaSource
  globalThis.ManagedMediaSource = mms
  try {
    const probeMod = await import('../vendor/playsvideo/dist/pipeline/codec-probe.js')
    const prober = probeMod.createBrowserProber()
    assert.equal(prober.canPlayVideo('avc'), true)
    assert.equal(prober.canPlayVideo('vp9'), false)
  } finally {
    if (prevMS === undefined) delete globalThis.MediaSource
    else globalThis.MediaSource = prevMS
    if (prevMMS === undefined) delete globalThis.ManagedMediaSource
    else globalThis.ManagedMediaSource = prevMMS
  }
})

async function runSystemMediaSession(platform, snapshot) {
  const context = createContext({ console, URL, Set, Math, Number, Infinity, crypto: { randomUUID: () => 'id' } })
  const nativeCalls = []
  const handlers = new Map()
  const created = []
  const document = new EventTarget()
  const window = Object.assign(new EventTarget(), { setInterval: () => 1 })
  const mediaSession = {
    metadata: null,
    setActionHandler(action, handler) { if (handler) handlers.set(action, handler); else handlers.delete(action) },
    setPositionState() {},
  }
  Object.assign(context, {
    document, window, navigator: { mediaSession }, clearInterval() {}, Event,
    MediaMetadata: class { constructor(init) { Object.assign(this, init); created.push(this) } },
  })
  const runtime = {
    getRuntimePlatform: () => platform, isNativeRuntime: () => platform !== 'web', getHarmonyBridge: () => undefined,
  }
  const plugin = {
    update: async state => { nativeCalls.push(state) }, clear: async () => {}, addListener: async () => ({ remove() {} }),
  }
  const load = async (path, imports) => {
    const mod = new SourceTextModule(stripTypeScriptTypes(await readFile(new URL(path, root), 'utf8')), { context })
    await mod.link(spec => {
      const dep = imports[spec]
      assert.ok(dep, `unexpected import ${spec}`)
      return new SyntheticModule(Object.keys(dep), function () {
        for (const [k, v] of Object.entries(dep)) this.setExport(k, v)
      }, { context })
    })
    await mod.evaluate()
    return mod.namespace
  }
  const session = await load('src/platform/mediaSession.ts', { '@capacitor/core': { registerPlugin: () => plugin }, './runtime': runtime })
  const cleanups = []
  const hook = await load('src/mobile/useSystemMediaSession.ts', {
    './serverUrl': { serverResource: (_base, value) => value },
    react: { useEffect: run => { const stop = run(); if (stop) cleanups.push(stop) }, useRef: value => ({ current: value }), useState: init => [init()] },
    '@/lib/api': { getApiUrl: () => 'https://nas.example' },
    '../platform/mediaSession': { ...session },
    '../upstream/modules/music/utils/neteaseImage': { musicCoverUrl: value => value },
  })
  const actions = []
  hook.useSystemMediaSession({ getSnapshot: () => snapshot, onAction: (action, position) => actions.push([action, position]) })
  return { nativeCalls, handlers, created, document, mediaSession, actions, stop: () => cleanups.forEach(stop => stop()) }
}

const song = () => ({
  mediaId: '1', kind: 'audio', title: '歌名', artist: '歌手', album: '专辑', artwork: 'https://img.example/a.jpg', playing: true,
  lyric: '[00:01.000]第一句\n', lyricLine: '', position: 5, duration: 100, playbackRate: 1,
  actions: ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto'],
})

test('iOS publishes now playing through WebKit, keeps one cover and shows the current lyric line', async () => {
  const snapshot = song()
  const run = await runSystemMediaSession('ios', snapshot)
  assert.equal(run.nativeCalls.length, 0)
  assert.equal(run.mediaSession.metadata.title, '歌名 - 歌手')
  assert.equal(run.mediaSession.metadata.artist, '歌手')
  snapshot.lyricLine = '第一句'
  run.document.dispatchEvent(new Event('timeupdate'))
  assert.equal(run.mediaSession.metadata.artist, '第一句')
  assert.equal(run.created.length, 1, 'a lyric change must not reload the cover')
  snapshot.artwork = 'https://img.example/b.jpg'
  run.document.dispatchEvent(new Event('timeupdate'))
  assert.equal(run.created.length, 2)
  run.stop()
  assert.equal(run.mediaSession.metadata, null)
  assert.equal(run.handlers.size, 0)
})

test('iOS offers previous/next for songs, ±10s for videos, and registers them again once playback starts', async () => {
  const music = await runSystemMediaSession('ios', song())
  assert.deepEqual([...music.handlers.keys()].sort(), ['nexttrack', 'pause', 'play', 'previoustrack', 'seekto', 'stop'])
  music.handlers.clear() // WebKit forgets handlers that were set before the first playback.
  music.document.dispatchEvent(new Event('playing'))
  music.handlers.get('nexttrack')({ action: 'nexttrack' })
  assert.deepEqual(music.actions, [['nexttrack', undefined]])

  const video = await runSystemMediaSession('ios', { ...song(), kind: 'video', lyric: undefined, actions: ['play', 'pause', 'stop', 'seekto'] })
  assert.deepEqual([...video.handlers.keys()].sort(), ['pause', 'play', 'seekbackward', 'seekforward', 'seekto', 'stop'])
  assert.equal(video.mediaSession.metadata.title, '歌名')
  video.handlers.get('seekforward')({ action: 'seekforward' })
  assert.deepEqual(video.actions, [['seekto', 15]])
})

test('Android keeps the native media session', async () => {
  const run = await runSystemMediaSession('android', song())
  assert.ok(run.nativeCalls.length > 0)
  assert.equal(run.handlers.size, 0)
  assert.equal(run.created.length, 0)
})

test('the track change grace period exists on both sides of the iOS bridge', async () => {
  const js = await readFile(new URL('src/platform/audioRouting.ts', root), 'utf8')
  const swift = await readFile(new URL('ZV-iOS/App/App/Plugins/AudioRoutingPlugin.swift', root), 'utf8')
  assert.match(js, /=== 'ios'\) await capacitorAudioRouting\.setTrackChanging\(\{ changing \}\)/)
  assert.match(swift, /CAPPluginMethod\(name: "setTrackChanging"/)
  assert.match(swift, /beginBackgroundTask[\s\S]*endBackgroundTask/)
})
