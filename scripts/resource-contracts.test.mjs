import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'

async function load(file, imports = {}) {
  const context = createContext({ URL, URLSearchParams, Response, Error, TextEncoder, AbortController, console })
  const module = new SourceTextModule(stripTypeScriptTypes(await readFile(new URL(file, import.meta.url), 'utf8')), { context })
  await module.link(name => new SyntheticModule(Object.keys(imports[name]), function () {
    for (const [key, value] of Object.entries(imports[name])) this.setExport(key, value)
  }, { context }))
  await module.evaluate()
  return module.namespace
}

test('WHIP configuration returns a publish server, bearer token and stream key', async () => {
  const requested = []
  const controller = new AbortController()
  const api = await load('../src/upstream/modules/screen-sharing/streamPushApi.ts', {
    '@/i18n': { t: value => value },
    '@/lib/api': {
      apiFetch: async (path, opts) => { requested.push({ path, opts }); return Response.json({ success: true, server: 'https://media.example/whip/AB12CD34', token: 'bearer-token', key: 'AB12CD34' }) },
    },
  })
  const config = await api.getPublishConfiguration('ROOM', controller.signal)
  assert.equal(config.server, 'https://media.example/whip/AB12CD34')
  assert.equal(config.token, 'bearer-token')
  assert.equal(config.key, 'AB12CD34')
  assert.equal(requested[0].path, '/api/stream-push/obs-config/ROOM')
  assert.equal(requested[0].opts.signal, controller.signal)
})

test('denied or incomplete WHIP configuration fails without inventing a fallback URL', async () => {
  for (const response of [Response.json({ success: false, message: '仅房主可获取' }, { status: 403 }), Response.json({ success: true, server: 'https://media.example/whip/AB12CD34' })]) {
    let requests = 0
    const api = await load('../src/upstream/modules/screen-sharing/streamPushApi.ts', {
      '@/i18n': { t: value => value },
      '@/lib/api': { apiFetch: async () => { requests++; return response } },
    })
    await assert.rejects(api.getPublishConfiguration('ROOM'))
    assert.equal(requests, 1)
  }
})

test('local movie playback binds movieId while unpublished root previews retain path', async () => {
  const api = await load('../src/upstream/modules/server-files/serverFilesApi.ts', { '@/lib/api': { apiFetch() {}, getApiUrl() {}, buildAuthHeaders() { return {} } } })
  assert.equal(api.buildServerFileProxyUrl('uploads:/private-note.txt', 17), '/api/server-files/proxy?movieId=17')
  assert.equal(api.buildServerFileProxyUrl('uploads:/preview.mkv'), '/api/server-files/proxy?path=uploads%3A%2Fpreview.mkv')
})

test('subtitle failure and oversized content are rejected before any parsing or selection', async () => {
  const api = await load('../src/upstream/components/VideoPlayer/subtitleResponse.ts')
  for (const response of [Response.json({ success: false, code: 'SUBTITLE_TOO_LARGE' }, { status: 413 }), Response.json({ success: false, message: '权限已失效' }, { status: 403 }), Response.json({ success: true, content: 'x'.repeat(2 * 1024 * 1024 + 1), format: 'srt' }), Response.json({ success: true, content: 'inert fixture', format: 'html' })]) await assert.rejects(api.readSubtitleLoadResponse(response))
  const result = await api.readSubtitleLoadResponse(Response.json({ success: true, content: '1\n00:00:00,000 --> 00:00:01,000\nfixture', filename: 'ok.srt', format: 'srt' }))
  assert.equal(result.filename, 'ok.srt')
})
