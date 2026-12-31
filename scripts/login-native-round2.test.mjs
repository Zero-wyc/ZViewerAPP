import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'

const root = new URL('../', import.meta.url)

async function source(relative) {
  return readFile(new URL(relative, root), 'utf8')
}

function section(text, start, end) {
  const begin = text.indexOf(start)
  assert.notEqual(begin, -1, `missing source marker: ${start}`)
  const finish = end ? text.indexOf(end, begin + start.length) : text.length
  assert.notEqual(finish, -1, `missing source marker: ${end}`)
  return text.slice(begin, finish)
}

test('Android original requests are concurrent while configure and probe stay serialized', async () => {
  const text = await source('ZV-Android/app/src/main/java/com/zviewer/mobile/ServerConnectionPlugin.java')
  assert.match(text, /private final ExecutorService worker = Executors\.newSingleThreadExecutor\(\)/)
  assert.match(text, /private final ExecutorService originalServerWorker = Executors\.(?:newCachedThreadPool|newFixedThreadPool\(\s*\d+\s*\))/)
  const requestMethod = section(text, '@PluginMethod public void requestOriginalServer', '@Override protected void handleOnDestroy')
  assert.match(requestMethod, /originalServerWorker\.execute\(/)
  assert.doesNotMatch(requestMethod, /worker\.execute\(/)
})

test('mesh failure clears pending state and successful login isolates mesh activation failure', async () => {
  const text = await source('src/mobile/useConnectionFlow.ts')
  const meshStart = section(text, 'const startAutoMesh', 'const persistSession')
  const failureBranch = section(meshStart, '} catch {', '          await wait(')
  assert.match(failureBranch, /pendingMesh\.current\s*=\s*null/)

  const login = section(text, 'const handleLogin', 'const handleDirectMeshLogin')
  assert.match(login, /const readyMesh = pendingMesh\.current\s*\n\s*pendingMesh\.current = null/)
  assert.match(login, /try \{\s*await activateBase\(readyMesh\.url, readyMesh\.allow, readyMesh\.generation\)\s*\} catch \(meshError\)\s*\{/)
})

test('session restore preserves state for 5xx responses from me and refresh', async () => {
  const text = await source('src/mobile/useConnectionFlow.ts')
  const verify = section(text, 'const verifyOrRefreshSession', 'const loginAgainAfterMesh')
  assert.match(verify, /if \(response\.status >= 500\) throw new TypeError\(/)
  assert.match(verify, /if \(refreshResponse\.status >= 500\) throw new TypeError\(/)

  const resume = section(text, 'const resumeSessionAtBase', 'useEffect\(\(\) =>')
  assert.match(resume, /catch \(resumeError\)/)
  assert.match(resume, /instanceof TypeError/)
  assert.doesNotMatch(resume, /catch \{\s*controller\.signal\.throwIfAborted\(\)\s*restored = await loginAgainAfterMesh/)
})

test('ordinary refresh keeps 5xx retryable and only marks explicit auth denial expired', async () => {
  const text = await source('src/upstream/lib/api.ts')
  assert.match(text, /res\.status === 401 \|\| res\.status === 403/)
  assert.doesNotMatch(text, /res\.status >= 500[^\n]*sessionExpired\s*=\s*true/)
  assert.match(text, /catch \{\s*\/\/ 网络错误（服务器重启中）→ 不登出/s)
})

test('mesh health watching reuses the native-aware probe path', async () => {
  const text = await source('src/mobile/useConnectionFlow.ts')
  const watch = section(text, 'const watchMesh', 'const startAutoMesh')
  assert.match(watch, /probeServerBase\(meshUrl, meshUrl\.startsWith\('https:'\)\)/)
  assert.doesNotMatch(watch, /fetch\(/)
})

test('a missing mesh tunnel is a hard error and cannot send credentials to loopback', async () => {
  const text = await source('src/mobile/useConnectionFlow.ts')
  const original = section(text, 'const originalBase', 'const requestOriginal')
  assert.match(original, /if \(!tunnel\) throw new TypeError\('组网隧道链接已丢失，请重新检测服务器'\)/)
  assert.doesNotMatch(original, /normalizeTunnel\(readTunnelLink\(\)\) \|\| candidate/)
})

test('manual cancellation exits before displaying a connection error', async () => {
  const text = await source('src/mobile/useConnectionFlow.ts')
  const login = section(text, 'const handleLogin', 'const handleDirectMeshLogin')
  assert.match(login, /catch \(requestError\) \{\s*if \(attempt\.signal\.aborted\) return\s*if \(requestError instanceof TypeError/s)
})

async function loadServerConnection(platform, native, getHarmonyBridge = () => native, pluginRegister = () => native) {
  const text = stripTypeScriptTypes(await source('src/platform/serverConnection.ts'))
  const context = createContext({ URL, Response, Error, DOMException, AbortController, AbortSignal, console, fetch })
  const imports = {
    '@capacitor/core': { registerPlugin: pluginRegister },
    './runtime': { getRuntimePlatform: () => platform, getHarmonyBridge },
    './connectionTransport': { bindConnectionTransport() {}, clearConnectionTransport() {}, connectionUrl: value => value },
    '../mobile/serverUrl': {
      normalizeServerUrl: value => String(value).trim().replace(/\/$/, ''),
      serverCandidates: value => [String(value).replace(/\/$/, '')],
    },
  }
  const module = new SourceTextModule(text, { context })
  await module.link(specifier => {
    const dependency = imports[specifier]
    assert.ok(dependency, `unexpected import ${specifier}`)
    return new SyntheticModule(Object.keys(dependency), function () {
      for (const [key, value] of Object.entries(dependency)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  return module.namespace
}

test('native request timeout is classified as unreachable timeout and abort listeners are removed', async () => {
  const native = {
    configure: async () => ({ url: 'http://127.0.0.1:19010/channel' }),
    probe: async () => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async () => {
      const error = new Error('native timeout')
      error.name = 'TimeoutError'
      throw error
    },
  }
  const connection = await loadServerConnection('android', native)
  await assert.rejects(
    connection.requestOriginalServer('https://origin.example', '/api/auth/me', false),
    error => error?.name === 'TypeError' && error.message === '原地址不可达：请求超时，请重试',
  )

  let added = 0
  let removed = 0
  const signal = {
    aborted: false,
    reason: undefined,
    throwIfAborted() {},
    addEventListener(type, listener) { assert.equal(type, 'abort'); added += 1; this.listener = listener },
    removeEventListener(type, listener) { assert.equal(type, 'abort'); assert.equal(listener, this.listener); removed += 1 },
  }
  const successNative = {
    configure: async () => ({ url: 'http://127.0.0.1:19010/channel' }),
    probe: async () => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async () => ({ status: 200, body: 'ok', headers: { 'Content-Type': 'text/plain' } }),
  }
  const success = await loadServerConnection('android', successNative)
  await success.requestOriginalServer('https://origin.example', '/api/auth/me', false, { signal })
  assert.equal(added, 1)
  assert.equal(removed, 1)
})

test('cancelling an in-flight request permits an immediate retry', async () => {
  let calls = 0
  let releaseFirst
  const native = {
    configure: async () => ({ url: 'http://127.0.0.1:19010/channel' }),
    probe: async () => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async () => {
      calls += 1
      if (calls === 1) return new Promise(resolve => { releaseFirst = resolve })
      return { status: 200, body: 'retried', headers: { 'Content-Type': 'text/plain' } }
    },
  }
  const connection = await loadServerConnection('android', native)
  const controller = new AbortController()
  const first = connection.requestOriginalServer('https://origin.example', '/api/auth/login', false, { signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort(new DOMException('cancelled', 'AbortError'))
  await assert.rejects(first, error => error?.name === 'AbortError')
  releaseFirst?.({ status: 200, body: 'late', headers: {} })
  const second = await connection.requestOriginalServer('https://origin.example', '/api/auth/login', false)
  assert.equal(await second.text(), 'retried')
  assert.equal(calls, 2)
})

test('both native response bridges expose only Content-Type', async () => {
  const android = await source('native/bilicore/mobile/server_connection.go')
  const harmony = await source('ZV-HarmonyOS/entry/src/main/ets/services/ServerConnection.ets')
  assert.match(android, /func responseHeaders\(header http\.Header\) map\[string\]string/)
  assert.match(android, /if lower != "content-type" \{\s*continue\s*\}/s)
  assert.match(harmony, /if \(lower !== 'content-type'\) continue/)
})

test('EasyTier removes stale config files before writing a new private config', async () => {
  const text = await source('ZV-Android/app/src/main/java/com/zviewer/mobile/EasyTierPlugin.java')
  assert.match(text, /cleanupStaleProcess\(context, core\)\s*;\s*deleteStaleConfigFiles\(context\)/s)
  assert.match(text, /private static void deleteStaleConfigFiles\(Context context\)/)
  assert.match(text, /name\.startsWith\("config"\) && name\.endsWith\("\.toml"\)/)
})

test('Go original requests reject credential-bearing redirects and filter hop-by-hop headers', async () => {
  const text = await source('native/bilicore/mobile/server_connection.go')
  assert.match(text, /CheckRedirect: func\(\*http\.Request, \[\]\*http\.Request\) error \{\s*return http\.ErrUseLastResponse\s*\}/s)
  assert.match(text, /case "cookie", "host", "content-length", "connection":/)
  assert.ok(text.indexOf('// RequestServer performs') > text.indexOf('func responseHeaders'), 'RequestServer comment must remain with RequestServer')
})
