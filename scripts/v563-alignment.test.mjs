// 服务端 v5.6.2 / v5.6.3 对齐：AniCh 片源与自动弹幕、取消 Beta 门控、多 P 定位。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { parse } from '@babel/parser'
import * as target from '../src/upstream/modules/bilibili/resolve-target.ts'
import { buildHlsProxyRequest, readHlsProxySource } from '../src/upstream/modules/player/services/hls-proxy.ts'

const text = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

async function load(path, imports = {}) {
  const context = createContext({ URL, URLSearchParams, Error, Response, console: { ...console, warn() {} } })
  const source = stripTypeScriptTypes(await text(`src/upstream/${path}`))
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
const root = '/api/stream/anich'
const episode = { id: '12-3', title: '第 3 集', episodeNumber: 3, playbackParams: { bangumiId: 12, episode: 3, bangumiTitle: '番剧' } }
const movie = {
  sourceType: 'anich', url: 'anich://anich/12-3', title: '番剧 第 3 集',
  sourceMeta: { kind: 'anich', sourceId: 'anich', episode, originalTitle: '番剧 第 3 集' },
}

async function resolverFixture(resolve) {
  const api = { getApiUrl: () => origin, apiFetch: async (url, options) => resolve(new URL(url), options) }
  const proxy = await load('lib/antileech-proxy-url.ts', { './api': api })
  const anich = await load('modules/anich/api.ts', { '@/lib/api': api, '@/lib/antileech-proxy-url': proxy })
  const resolver = await load('modules/room/watch-together/movie-source-resolver.ts', {
    '@/modules/anich': anich,
    '@/modules/movie-source/media-policy': await load('modules/movie-source/media-policy.ts'),
    '@/lib/mediaFormat': { detectMediaFormat: () => 'hls' },
    '../../../../platform/bilibiliProxy': { subscribeEmbeddedProxy() {} },
  })
  return { anich, ...resolver }
}

test('AniCh 每次播放都重新解析，中转开关即时生效', async () => {
  let count = 0
  const { resolveMovieSource, resolveViewerMovieSource } = await resolverFixture((url, options) => {
    assert.equal(url.pathname, `${root}/resolve`)
    assert.deepEqual(JSON.parse(options.body), { source: 'anich', episode })
    return Response.json({ success: true, url: `https://cdn.example/v.m3u8?t=${++count}`, format: 'hls', headers: { Referer: 'https://ref.example/' } })
  })
  const direct = await resolveMovieSource({ movie, sourceType: 'anich', recovery: { sourceUrl: 'https://cdn.example/old.m3u8' } })
  assert.equal(direct.sourceUrl, 'https://cdn.example/v.m3u8?t=1')
  assert.equal(direct.noProxyFallback, true)
  const relayed = await resolveMovieSource({ movie: { ...movie, serverProxy: true }, sourceType: 'anich' })
  assert.ok(relayed.sourceUrl.startsWith(`${root}/proxy?`), '房间状态里只放相对地址')
  assert.equal(new URL(relayed.sourceUrl, origin).searchParams.get('referer'), 'https://ref.example/')
  // 观众按房主广播的线路解析，不看自己片单里的旧值
  const viewer = await resolveViewerMovieSource(movie, { noProxyFallback: false })
  assert.ok(viewer.sourceUrl.startsWith(`${root}/proxy?`))
})

test('AniCh 解析失败时退回已存的真实地址，占位地址不能拿去播放', async () => {
  const { resolveMovieSource } = await resolverFixture(() => Response.json({ success: false, message: '上游限流' }, { status: 502 }))
  const stored = `${root}/proxy?url=${encodeURIComponent('https://cdn.example/saved.m3u8')}&referer=r`
  const source = await resolveMovieSource({ movie: { ...movie, url: stored }, sourceType: 'anich' })
  assert.equal(source.sourceUrl, 'https://cdn.example/saved.m3u8')
  await assert.rejects(resolveMovieSource({ movie, sourceType: 'anich' }), /上游限流/)
})

test('旧服务端没有 AniCh 接口时说明所需版本', async () => {
  for (const response of [() => new Response('404 page not found', { status: 404 }), () => new Response('<!doctype html>')]) {
    const { anich } = await resolverFixture(response)
    await assert.rejects(anich.getAnichSources(), /需要服务端 v5\.6\.2/)
  }
  const { anich } = await resolverFixture(() => Response.json({ success: false, message: '请先登录' }, { status: 401 }))
  await assert.rejects(anich.getAnichSources(), /请先登录/)
})

test('服务端改写过的 AniCh 播放列表不会被重复包代理', () => {
  const segment = 'https://cdn.example/a/1.ts'
  const source = readHlsProxySource(`${root}/proxy?url=${encodeURIComponent('https://cdn.example/a/v.m3u8')}&referer=r`, origin)
  // 服务端给出的是相对代理地址，hls.js 会按源站清单地址补全主机名
  const child = new URL(`${root}/proxy?url=${encodeURIComponent(segment)}&referer=r`, source.url).href
  const inner = readHlsProxySource(child, origin)
  assert.equal(inner.url, segment)
  const request = new URL(buildHlsProxyRequest(inner.url, source))
  assert.equal(request.origin + request.pathname, `${origin}${root}/proxy`)
  assert.equal(request.searchParams.get('url'), segment)
})

async function danmakuFixture(fetchDanmaku) {
  const state = {
    roomId: 'room-a', tracks: [],
    async addTrack(trackId, label, source, items) { state.tracks = [...state.tracks, { trackId, label, source, items }] },
    async removeTrack(trackId) { state.tracks = state.tracks.filter(track => track.trackId !== trackId) },
  }
  const auto = await load('modules/anich/autoDanmaku.ts', {
    '@/modules/danmaku/api': { fetchDanmaku },
    '@/store/danmakuStore': { useDanmakuStore: { getState: () => state } },
  })
  return { auto, state, ids: () => state.tracks.map(track => track.trackId) }
}
const items = [{ id: '1', content: 'hi', time: 1, mode: 1, color: 0, size: 25 }]

test('自动弹幕切集时只清理自己挂的轨道', async () => {
  const { auto, state, ids } = await danmakuFixture(async () => items)
  state.tracks = [{ trackId: 'anich:manual' }]
  assert.equal(await auto.syncAutoAnichDanmaku(episode), true)
  assert.equal(state.tracks[1].label, '番剧 · 第 3 集')
  assert.equal(await auto.syncAutoAnichDanmaku(episode), false, '同一集不重复添加')
  await auto.syncAutoAnichDanmaku({ ...episode, id: '12-4' })
  assert.deepEqual(ids(), ['anich:manual', 'anich:12-4'])
  await auto.clearAutoAnichDanmaku()
  assert.deepEqual(ids(), ['anich:manual'])
})

test('自动弹幕：同一集只请求一次，切走、离开或换房后丢弃迟到结果', async () => {
  const pending = []
  const { auto, state, ids } = await danmakuFixture(() => new Promise(resolve => pending.push(resolve)))
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)) }
  const first = auto.syncAutoAnichDanmaku(episode)
  assert.equal(auto.syncAutoAnichDanmaku(episode), first)
  await settle()
  assert.equal(pending.length, 1)
  state.roomId = 'room-b'
  pending[0](items)
  assert.equal(await first, false, '换房后不能写进新房间')

  const second = auto.syncAutoAnichDanmaku(episode)
  await settle()
  auto.cancelAutoAnichDanmaku()
  pending[1](items)
  assert.equal(await second, false)
  assert.deepEqual(ids(), [])
})

test('自动弹幕拉取失败不抛错', async () => {
  const { auto } = await danmakuFixture(async () => { throw new Error('429') })
  assert.equal(await auto.syncAutoAnichDanmaku(episode), false)
})

test('片源入口不再受 Beta 开关限制，AniCh 接入每个按片源判断的位置', async () => {
  const push = await text('src/upstream/modules/room/components/MoviePushPanel.tsx')
  assert.doesNotMatch(push + await text('src/upstream/store/systemSettingsStore.ts'), /betaFeaturesEnabled/)
  assert.match(push, /\{ value: 'anich', label: 'AniCh 番剧源' \}/)
  assert.match(push, /<AnichSelector/)
  for (const path of ['room/components/MoviePushPanel.tsx', 'room/components/MovieRuntimeSettings.tsx', 'movie-source/media-policy.ts',
    'sync-playback/hooks/useVideoSource.ts', 'room/watch-together/movie-source-resolver.ts']) {
    const source = await text(`src/upstream/modules/${path}`)
    const lists = source.match(/\[[^\]\n]*'kazumi'[^\]\n]*\]/g) ?? []
    assert.ok(lists.length, path)
    for (const list of lists) assert.match(list, /'anich'/, `${path}: ${list}`)
  }
})

test('多 P 影片的 page 与 cid 指向同一分 P', async () => {
  const pages = [{ page: 1, cid: 100 }, { page: 2, cid: 200 }]
  const stale = { cid: 999, currentPage: 2, pages }
  assert.deepEqual([target.resolveMovieTargetPage(stale), target.resolveMovieTargetCid(stale)], [2, undefined])
  for (const path of ['room/watch-together/movie-source-resolver.ts', 'bilibili/useBilibiliQuality.ts', 'room/components/MovieListPanel.tsx']) {
    const source = await text(`src/upstream/modules/${path}`)
    assert.doesNotMatch(source, /page: (?:options\?\.page \?\? )?movie\.currentPage/, `${path} 仍直接使用 currentPage`)
  }
})

test('鸿蒙分 P 定位与安卓 selectUgcTarget 一致', async () => {
  const source = await text('ZV-HarmonyOS/entry/src/main/ets/services/BilibiliResolver.ets')
  const start = source.indexOf('  const matched = requestedCid'), end = source.indexOf('  const pgc = !!pgcData;')
  assert.ok(start > 0 && end > start)
  const select = new Function('requestedCid', 'requestedPage', 'pgcData', 'pages', 'info',
    stripTypeScriptTypes(`interface VideoPage { cid: number; page: number }\n${source.slice(start, end)}`) + '\nreturn [cid, page && page.page]')
  const pages = [{ cid: 101, page: 1 }, { cid: 202, page: 2 }, { cid: 303, page: 3 }]
  const run = (cid, page, pgc) => select(cid, page, pgc, pages, { cid: pgc ? 202 : 101 })
  assert.deepEqual(run(202, 0), [202, 2])
  assert.deepEqual(run(0, 2), [202, 2])
  assert.deepEqual(run(999, 3), [303, 3])
  assert.deepEqual(run(303, 2), [303, 3])
  assert.deepEqual(run(0, 99), [303, 3])
  assert.deepEqual(run(0, 0), [101, 1])
  assert.deepEqual(run(0, 1, {}), [202, 2], '番剧以接口返回的集为准')
  assert.throws(() => run(999, 0), /分集不属于该视频/)
})
