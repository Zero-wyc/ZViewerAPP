import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { parse } from '@babel/parser'

async function load(path, imports = {}) {
  const context = createContext({ URL, URLSearchParams, Error })
  const source = stripTypeScriptTypes(await readFile(new URL(`../src/upstream/${path}`, import.meta.url), 'utf8'))
  const declarations = new Map(parse(source, { sourceType: 'module' }).program.body
    .filter(node => node.type === 'ImportDeclaration')
    .map(node => [node.source.value, node.specifiers.map(spec => spec.imported?.name ?? 'default')]))
  const module = new SourceTextModule(source, { context })
  await module.link(specifier => new SyntheticModule(declarations.get(specifier), function () {
    for (const key of declarations.get(specifier)) {
      this.setExport(key, imports[specifier]?.[key] ?? (() => assert.fail(`Unexpected ${specifier}:${key}`)))
    }
  }, { context }))
  await module.evaluate()
  return module.namespace
}

const origin = 'https://room.example'
const mediaUrl = 'https://cdn.example/video.m3u8'
const root = '/api/stream/hghub'
const movie = {
  sourceType: 'hghub',
  url: `${mediaUrl}?stored=1`,
  sourceMeta: { kind: 'hghub', plugin: 'plugin-a', mediaId: 'media-a', episodeId: 'episode-a', playlistId: 'line-a' },
}
const recovery = { sourceUrl: `${mediaUrl}?expired=1`, currentTime: 42 }

async function fixture() {
  const calls = []
  const api = {
    getApiUrl: () => origin,
    apiFetch: async (raw, options) => {
      const url = new URL(raw)
      assert.equal(url.origin, origin)
      calls.push({ url, options })
      switch (url.pathname) {
        case `${root}/resolve`:
          return Response.json({ success: true, streams: [
            { kind: 'external', url: 'https://external.example/video' },
            { kind: 'media', format: 'hls', url: `${mediaUrl}?token=${calls.length}`, headers: { Referer: origin } },
          ] })
        case `${root}/sources`:
          return Response.json({ success: true, sources: [{ id: 'plugin-a', name: 'Plugin A' }] })
        case `${root}/search`:
          return Response.json({ success: true, results: [{ id: 'media-a', title: 'Film A', plugin: 'plugin-a', pluginName: 'Plugin A' }] })
        case `${root}/detail`:
          return Response.json({ success: true, detail: { playlists: [
            { id: 'line-a', episodes: [{ id: 'episode-a', index: 1 }], next: 'next-page' },
            { id: 'line-b', episodes: [{ id: 'episode-a', index: 1 }] },
          ] } })
        case `${root}/episodes`:
          return Response.json({ success: true, episodes: [{ id: 'episode-b', index: 2 }] })
        default:
          assert.fail(`Unexpected request ${url.pathname}`)
      }
    },
  }
  const proxy = await load('lib/antileech-proxy-url.ts', { './api': api })
  const hghub = await load('modules/hghub/api.ts', {
    '@/lib/api': api,
    '@/lib/antileech-proxy-url': proxy,
  })
  const policy = await load('modules/movie-source/media-policy.ts')
  const resolver = await load('modules/room/watch-together/movie-source-resolver.ts', {
    '@/modules/hghub/api': hghub,
    '@/modules/movie-source/media-policy': policy,
    '../../../../platform/bilibiliProxy': { subscribeEmbeddedProxy: () => {} },
  })
  return { calls, hghub, policy, ...resolver }
}

test('HGhub resolves the plugin identity on each load and ignores the recovery and stored URLs', async () => {
  const { resolveMovieSource, calls } = await fixture()
  for (const token of [1, 2]) {
    const source = await resolveMovieSource({ movie, sourceType: 'hghub', recovery })
    assert.equal(source.sourceUrl, `${mediaUrl}?token=${token}`)
    assert.equal(source.reusedRecoveryUrl, false)
    assert.equal(source.noProxyFallback, true)
    assert.equal(source.format, 'hls')
    const { url, options } = calls[token - 1]
    assert.equal(url.pathname, `${root}/resolve`)
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), {
      plugin: 'plugin-a', mediaId: 'media-a', episodeId: 'episode-a', playlistId: 'line-a', reason: 'play',
    })
  }
  assert.equal(calls.length, 2)
})

test('HGhub serverProxy uses a relative authenticated proxy route', async () => {
  const { resolveMovieSource } = await fixture()
  const source = await resolveMovieSource({ movie: { ...movie, serverProxy: true }, sourceType: 'hghub' })
  assert.ok(source.sourceUrl.startsWith(`${root}/proxy?`))
  const url = new URL(source.sourceUrl, origin)
  assert.equal(url.searchParams.get('url'), `${mediaUrl}?token=1`)
  assert.equal(url.searchParams.get('referer'), origin)
  assert.equal(source.noProxyFallback, false)
})

test('HGhub viewer resolver uses broadcast serverProxy policy and resolves a fresh address', async () => {
  const { resolveViewerMovieSource, calls } = await fixture()
  const viaServer = await resolveViewerMovieSource(movie, { ...recovery, noProxyFallback: false })
  const direct = await resolveViewerMovieSource({ ...movie, serverProxy: true }, { ...recovery, noProxyFallback: true })
  assert.ok(viaServer.sourceUrl.startsWith(`${root}/proxy?`))
  assert.equal(direct.sourceUrl, `${mediaUrl}?token=2`)
  assert.deepEqual(calls.map(({ url }) => url.pathname), [`${root}/resolve`, `${root}/resolve`])
})

test('HGhub direct media policy honors serverProxy and recognizes its proxy URL', async () => {
  const { policy: { usesDirectMedia, isDirectPlayback } } = await fixture()
  assert.equal(usesDirectMedia(movie), true)
  assert.equal(usesDirectMedia({ ...movie, serverProxy: true, directLink: true }), false)
  assert.equal(isDirectPlayback({ sourceUrl: mediaUrl }, movie), true)
  assert.equal(isDirectPlayback({ sourceUrl: `${root}/proxy?url=x`, noProxyFallback: true }, movie), false)
})

test('HGhub rejects missing plugin or mediaId before resolving', async () => {
  const { resolveMovieSource, calls } = await fixture()
  for (const field of ['plugin', 'mediaId']) {
    const sourceMeta = { ...movie.sourceMeta }
    delete sourceMeta[field]
    await assert.rejects(
      resolveMovieSource({ movie: { ...movie, sourceMeta }, sourceType: 'hghub', recovery }),
      { message: '插件源影片元数据缺失，请重新添加该影片' },
    )
  }
  assert.equal(calls.length, 0)
})

test('HGhub public sources, search and paginated episodes preserve plugin and playlist identity', async () => {
  const { hghub, calls } = await fixture()
  assert.equal((await hghub.getHghubSources())[0].id, 'plugin-a')
  const [result] = await hghub.searchHghub('plugin-a', '片 名')
  assert.equal(result.source, 'plugin-a')
  assert.equal(result.sourceName, 'Plugin A')
  const episodes = await hghub.getHghubEpisodes(result.source, result.id)
  assert.deepEqual(Array.from(episodes, item => item.id), ['line-a::episode-a', 'line-a::episode-b', 'line-b::episode-a'])
  assert.equal(episodes[2].playbackParams.playlistId, 'line-b')
  assert.equal(episodes[2].playbackParams.episodeId, 'episode-a')
  assert.deepEqual(calls.map(({ url }) => url.pathname), ['sources', 'search', 'detail', 'episodes'].map(path => `${root}/${path}`))
  assert.equal(calls[1].url.searchParams.get('keyword'), '片 名')
  assert.equal(calls[2].url.searchParams.get('plugin'), 'plugin-a')
  assert.equal(calls[3].url.searchParams.get('cursor'), 'next-page')
})
