import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'
import {
  extractTwitchLogin,
  extractTwitchVodId,
  isTwitchLiveUrl,
  isTwitchVodUrl,
  twitchVodUrl,
} from '../src/upstream/modules/twitch/live.ts'

const root = new URL('../', import.meta.url)
const text = path => readFile(new URL(path, root), 'utf8')

async function load(file, imports, globals = {}) {
  const context = createContext({ Response, URL, URLSearchParams, AbortController, DOMException, setTimeout, clearTimeout, ...globals })
  const module = new SourceTextModule(stripTypeScriptTypes(await text(file)), { context })
  await module.link(specifier => {
    const values = imports[specifier]
    assert.ok(values, `Unexpected import ${specifier}`)
    return new SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  return module.namespace
}

const t = (value, values = {}) => value.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''))

test('录播链接与频道链接按服务端同一套规则区分', () => {
  assert.equal(extractTwitchVodId('https://www.twitch.tv/videos/2345678901?t=1h2m'), '2345678901')
  assert.equal(extractTwitchVodId('2345678901'), '2345678901')
  assert.equal(extractTwitchVodId('https://www.twitch.tv/shroud'), '')
  assert.equal(extractTwitchVodId('https://example.com/videos/1'), '')
  assert.equal(isTwitchVodUrl(twitchVodUrl('42')), true)
  // 录播不能标「直播」，也不能被当成频道
  assert.equal(isTwitchLiveUrl('https://www.twitch.tv/videos/42'), false)
  assert.equal(extractTwitchLogin('https://www.twitch.tv/videos/42'), '')
})

test('解析接口带影片编号、透传往期直播字段并使用服务端错误文案', async () => {
  const calls = []
  let next = Response.json({ login: 'shroud', liveStatus: 1, videoUrl: 'https://usher.invalid/a.m3u8', isVod: false })
  const api = await load('src/upstream/modules/twitch/api.ts', {
    '@/lib/api': { apiFetch: async (url, options) => { calls.push({ url, options }); return next } },
    '@/i18n': { t },
  })
  const live = await api.resolveTwitchLive('https://www.twitch.tv/shroud', { movieId: 7 })
  assert.equal(calls[0].url, '/api/stream/resolve-twitch-live?url=https%3A%2F%2Fwww.twitch.tv%2Fshroud&movieId=7')
  assert.ok(calls[0].options.signal)
  assert.equal(live.format, 'hls')
  assert.equal(live.uname, 'shroud')
  assert.equal(live.isVod, false)

  next = Response.json({ message: '频道不存在' }, { status: 404 })
  await assert.rejects(api.resolveTwitchLive('https://www.twitch.tv/none'), /频道不存在/)

  next = Response.json({ channels: [{ login: 'a', displayName: 'A', live: false, url: 'https://www.twitch.tv/a' }] })
  const channels = await api.searchTwitchChannels('a b')
  assert.equal(calls.at(-1).url, '/api/stream/twitch/search?query=a%20b&limit=20')
  assert.equal(channels.length, 1)
})

async function submitModule(resolveTwitchLive, warnings) {
  const live = await import('../src/upstream/modules/twitch/live.ts')
  return load('src/upstream/modules/room/components/twitch-submit.ts', {
    '@/components/ui/message': { message: { warning: text => warnings.push(text) } },
    '@/modules/twitch/api': { resolveTwitchLive },
    '@/modules/twitch/live': live,
  })
}

test('频道按直播入库、录播按点播入库，线路默认服务器中转', async () => {
  const warnings = []
  const added = []
  const progress = []
  const responses = {
    'https://www.twitch.tv/Shroud': { login: 'shroud', displayName: 'Shroud', title: '', liveStatus: 0, videoUrl: '', avatar: 'a.png' },
    'https://www.twitch.tv/videos/99': { isVod: true, videoUrl: 'https://usher.invalid/vod/99.m3u8', title: 'Past', duration: 3600, cover: 'c.jpg' },
  }
  const { addTwitchMovie } = await submitModule(async input => responses[input], warnings)
  const ctx = input => ({ roomId: 'r1', input, setResolveProgress: value => progress.push(value),
    addMovie: async (roomId, payload) => { added.push(JSON.parse(JSON.stringify({ roomId, payload }))) } })

  // 未开播也允许添加（开播后点开即可看）
  assert.equal(await addTwitchMovie(ctx(' https://www.twitch.tv/Shroud ')), true)
  assert.deepEqual(added[0], { roomId: 'r1', payload: {
    url: 'https://www.twitch.tv/shroud', title: 'Shroud', source: 'twitch', cover: 'a.png', format: 'hls', duration: 0, serverProxy: true } })

  assert.equal(await addTwitchMovie(ctx('https://www.twitch.tv/videos/99')), true)
  assert.deepEqual(added[1].payload, {
    url: 'https://www.twitch.tv/videos/99', title: 'Past', source: 'twitch', cover: 'c.jpg', format: 'hls', duration: 3600, serverProxy: true })
  assert.deepEqual(progress, ['正在解析 Twitch 直播间...', '正在解析 Twitch 往期直播...'])

  assert.equal(await addTwitchMovie(ctx('https://www.twitch.tv/directory/gaming')), false)
  assert.equal(await addTwitchMovie(ctx('   ')), false)
  assert.deepEqual(warnings, ['无法识别 Twitch 频道，请检查链接', '请输入 Twitch 频道链接或频道名'])
  assert.equal(added.length, 2)
})

test('录播解析失败不入库', async () => {
  const { addTwitchMovie } = await submitModule(async () => ({ isVod: true, videoUrl: '', message: '录播已删除' }), [])
  const added = []
  await assert.rejects(addTwitchMovie({ roomId: 'r', input: 'https://www.twitch.tv/videos/5', setResolveProgress() {},
    addMovie: async (...args) => { added.push(args) } }), /录播已删除/)
  assert.equal(added.length, 0)
})

test('播放解析：每次重新取流，录播为点播，线路意图来自影片 serverProxy', async () => {
  const resolver = await text('src/upstream/modules/room/watch-together/movie-source-resolver.ts')
  const branch = resolver.slice(resolver.indexOf('async function resolveTwitchOnline'), resolver.indexOf('/** Playback broadcasts'))
  assert.match(resolver, /if \(sourceType === 'twitch'\) return resolveTwitchOnline\(movie\)/)
  assert.match(branch, /resolveTwitchLive\(movie\.url, \{ movieId: movie\.id \}\)/)
  assert.match(branch, /const liveDirect = movie\.serverProxy === false/)
  assert.match(branch, /isLive: false, liveDirect/)
  assert.match(branch, /isLive: true, liveDirect/)
  assert.match(branch, /主播当前未开播/)
  assert.doesNotMatch(branch, /recovery/)
})

test('移动端 Twitch 线路始终经服务器中转：内置代理只接 B站 直播 FLV', async () => {
  const source = await text('src/upstream/modules/sync-playback/hooks/useVideoSource.ts')
  assert.match(source, /liveDirect: state\.liveDirect === true && \(state\.isLive === true \|\| state\.sourceType === 'twitch'\)/)
  assert.match(source, /state\.isLive !== true \|\| state\.sourceType !== 'bilibili' \|\| state\.format === 'hls'\s*\? null/)
  assert.match(source, /source\.liveDirect = false/)
})

test('添加面板与片单：Beta 门控、搜索弹窗、线路面板替代运行设置', async () => {
  const push = await text('src/upstream/modules/room/components/MoviePushPanel.tsx')
  assert.match(push, /BETA_ONLY_OPTIONS = new Set\(\[[^\]]*'twitch'/)
  assert.match(push, /\{ value: 'twitch', label: 'Twitch 直播' \}/)
  assert.match(push, /CRAWL_GROUP_SOURCES\.has\(sourceType\) \|\| sourceType === 'twitch'/)
  assert.match(push, /<TwitchSearchModal/)
  assert.match(push, /input: overrideUrl \?\? url/)
  assert.match(push, /payload\.source === 'twitch' \? false/)
  assert.doesNotMatch(push, /onClick=\{handleAddMovie\}/)

  const list = await text('src/upstream/modules/room/components/MovieListPanel.tsx')
  assert.match(list, /movie\.sourceType !== 'bilibili' && movie\.sourceType !== 'twitch' && !isScreenShare && <MovieRuntimeSettings/)
  assert.match(list, /movie\.sourceType === 'twitch' && !isScreenShare && <TwitchRouteSettings/)
  assert.match(list, /movie\.sourceType === 'twitch' && isTwitchLiveUrl\(movie\.url\)/)

  const route = await text('src/upstream/modules/room/components/TwitchRouteSettings.tsx')
  assert.match(route, /saveMoviePlaybackSettings\(movie\.id, \{ serverProxy: target \}\)/)
  assert.match(route, /const serverProxy = movie\.serverProxy !== false/)
})

test('服务端 v5.4.3 已删除 B站 下载接口，客户端不再保留调用', async () => {
  const api = await text('src/upstream/modules/server-files/serverFilesApi.ts')
  const types = await text('src/upstream/modules/server-files/types.ts')
  assert.doesNotMatch(api, /bilibili-download|downloadBilibiliVideo/)
  assert.doesNotMatch(types, /BilibiliDownload/)
})
