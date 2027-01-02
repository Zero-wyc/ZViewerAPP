import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'

const localStorage = {
  values: new Map([['zviewer-access-token', 'fixture-token-with-中文']]),
  getItem(key) { return this.values.get(key) ?? null },
  setItem(key, value) { this.values.set(key, String(value)) },
  removeItem(key) { this.values.delete(key) },
}
const base = 'https://viewer.example.com/prefix'
const bili = 'https://i0.hdslb.com/bfs/archive/fixture.jpg@640w_400h.webp?quality=80'

async function loadSource(file, imports, globals = {}) {
  const context = createContext({ URL, URLSearchParams, Response, console, ...globals })
  const code = stripTypeScriptTypes(await readFile(new URL(file, import.meta.url), 'utf8'))
  const module = new SourceTextModule(code, { context })
  await module.link(name => {
    const values = imports[name]
    assert.ok(values, `Unexpected import ${name} in ${file}`)
    return new SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  return module.namespace
}

function authProxyImports(authenticatedMediaUrl) {
  return {
    '../../../../platform/connectionTransport': {
      connectionUrl: value => value,
      logicalConnectionUrl: value => value,
    },
    '@/lib/api': { getApiUrl: () => base },
    '../../../../mobile/serverUrl': { authenticatedMediaUrl },
  }
}

test('public artwork URLs exclude access tokens from persisted and broadcast data', async () => {
  const serverUrl = await loadSource('../src/mobile/serverUrl.ts', {
    '../platform/connectionTransport': { connectionUrl: value => value },
  }, { localStorage })
  const authProxy = await loadSource('../src/upstream/modules/player/services/url-proxy.ts',
    authProxyImports(serverUrl.authenticatedMediaUrl), { localStorage, window: { location: new URL(base) } })
  const artwork = await loadSource('../src/upstream/modules/music/utils/neteaseImage.ts', {}, { localStorage })
  const emby = await loadSource('../src/upstream/modules/emby/embyApi.ts', {
    './mediaLibraryUrl': { normalizeMediaLibraryDirectUrl: value => value },
    '@/lib/api': { apiFetch: async () => { throw new Error('unused') }, getApiUrl: () => base },
    '../../../platform/connectionTransport': { connectionUrl: value => value },
    '@/modules/player/services/url-proxy': { appendAuthToken: authProxy.appendAuthToken },
    '@/modules/direct-link/directLinkApi': { buildProxyUrl: value => value },
  }, { localStorage })
  const resolveSource = await loadSource('../src/upstream/modules/room/watch-together/resolveSource.ts', {
    '@/lib/api': { apiFetch: async () => { throw new Error('unused') }, getApiUrl: () => base, safeJson: async () => ({}) },
    '@/modules/player/services/url-proxy': { appendAuthToken: authProxy.appendAuthToken },
    '@/modules/bilibili/parseOptions': { getBilibiliParseOptions() {}, setBilibiliParseOptions() {} },
    '@/modules/bilibili/bilibiliApi': {
      resolveBilibili() {}, resolveBilibiliWithOptions() {}, getBilibiliUserInfo() {}, getBilibiliQrCode() {},
      pollBilibiliQrCode() {}, getBilibiliLoginStatus() {}, loginBilibiliWithCookie() {}, logoutBilibili() {}, getBilibiliCookie() {},
    },
  }, { localStorage })
  const serverResource = await loadSource('../src/mobile/serverUrl.ts', {
    '../platform/connectionTransport': { connectionUrl: value => value },
  }, { localStorage })
  const mediaSession = await loadSource('../src/mobile/useSystemMediaSession.ts', {
    './serverUrl': serverResource,
    react: { useEffect() {}, useRef() {}, useState() {} },
    '@/lib/api': { getApiUrl: () => base },
    '../platform/mediaSession': { clearSystemMedia() {}, isWebKitMediaHost() {}, listenSystemMedia() {}, updateSystemMedia() {}, usesNativeMediaSession() {} },
    '../platform/runtime': { isGlobalAppearanceRuntime: () => true },
    '../upstream/modules/music/utils/neteaseImage': artwork,
    '../upstream/modules/player/services/url-proxy': { appendAuthToken: authProxy.appendAuthToken },
  }, { localStorage })

  const urls = [
    emby.buildEmbyImageUrl(7, 'movie-1', 'tag-1'),
    resolveSource.buildBilibiliImageProxyUrl(bili),
    artwork.musicCoverUrl(bili, 600, base),
    mediaSession.systemArtworkUrl(bili),
  ]
  for (const value of urls) {
    assert.equal(new URL(value).searchParams.get('token'), null, `unexpected token in ${value}`)
    assert.equal(value.includes('fixture-token-with-中文'), false, `unexpected raw token in ${value}`)
  }
  const protectedMedia = authProxy.resolveMediaRoute(`${base}/api/emby/mounts/7/media/item-1`, undefined, 'mp4').url
  assert.equal(new URL(protectedMedia).searchParams.get('token'), 'fixture-token-with-中文')
})
