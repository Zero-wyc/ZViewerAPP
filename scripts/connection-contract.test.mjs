import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'
import * as transport from '../src/platform/connectionTransport.ts'

const root = new URL('../', import.meta.url)

async function source(relative) {
  return readFile(new URL(relative, root), 'utf8')
}

function collectPluginMethods(text, variable) {
  const methods = new Set()
  const pattern = new RegExp(`\\b${variable}\\.([A-Za-z_$][\\w$]*)\\s*(?:\\(|\\b)`, 'g')
  for (const match of text.matchAll(pattern)) {
    if (!['then', 'catch', 'finally', 'call', 'apply', 'bind', 'addListener', 'removeListener'].includes(match[1])) methods.add(match[1])
  }
  return methods
}

function registeredPlugin(text) {
  const match = text.match(/const\s+(\w+)\s*=\s*registerPlugin(?:<[\s\S]*>)?\(\s*['"]([^'"]+)['"]\s*\)/)
  assert.ok(match, 'platform module must register a Capacitor plugin')
  return { variable: match[1], name: match[2] }
}

function collectHarmonyMethods(text) {
  const methods = new Set()
  for (const match of text.matchAll(/(?:getHarmonyBridge\(\)|harmonyBridge\(\))!?\??\.([A-Za-z_$][\w$]*)/g)) methods.add(match[1])
  return methods
}

function collectAndroidMethods(files) {
  const methods = new Map()
  for (const [file, text] of files) {
    const plugin = text.match(/@CapacitorPlugin\(name\s*=\s*"([^"]+)"[^)]*\)/)?.[1]
    if (!plugin) continue
    const names = new Set()
    for (const marker of text.matchAll(/@PluginMethod/g)) {
      const declaration = text.slice(marker.index, marker.index + 500).match(/\b(?:public|private|protected)\s+(?:[\w<>\[\]]+\s+)+([A-Za-z_$][\w$]*)\s*\(/)
      assert.ok(declaration, `${file}: @PluginMethod has no method declaration within the supported source range`)
      names.add(declaration[1])
    }
    methods.set(plugin, { file, names })
  }
  return methods
}

function collectSwiftMethods(files) {
  const methods = new Map()
  for (const [file, text] of files) {
    const jsName = text.match(/\bpublic\s+let\s+jsName\s*=\s*"([^"]+)"/)?.[1]
    if (!jsName) continue
    const names = new Set()
    for (const m of text.matchAll(/CAPPluginMethod\s*\(\s*name\s*:\s*"([^"]+)"/g)) {
      const name = m[1]
      const funcPattern = new RegExp(`@objc\\s+(?:public\\s+)?func\\s+${name}\\s*\\(`)
      assert.ok(funcPattern.test(text), `${file}: CAPPluginMethod("${name}") has no matching @objc func ${name}(`)
      names.add(name)
    }
    methods.set(jsName, { file, names })
  }
  return methods
}

test('Android contract parser rejects an @PluginMethod without a declaration', () => {
  assert.throws(
    () => collectAndroidMethods([['BrokenPlugin.java', '@CapacitorPlugin(name = "Broken")\n@PluginMethod\n' + 'x'.repeat(501)]]),
    /BrokenPlugin\.java: @PluginMethod has no method declaration/,
  )
})

test('Swift contract parser rejects a CAPPluginMethod without a matching @objc func', () => {
  assert.throws(
    () => collectSwiftMethods([['BrokenPlugin.swift', 'public let jsName = "Broken"\nCAPPluginMethod(name: "missing", returnType: CAPPluginReturnPromise)']]),
    /BrokenPlugin\.swift: CAPPluginMethod\("missing"\) has no matching @objc func missing\(/,
  )
})

async function loadServerConnection(platform, native, getHarmonyBridge = () => native, pluginRegister = () => native) {
  const { stripTypeScriptTypes } = await import('node:module')
  const text = stripTypeScriptTypes(await source('src/platform/serverConnection.ts'))
  const context = createContext({ URL, Response, Error, DOMException, AbortController, AbortSignal, console, fetch })
  const imports = {
    '@capacitor/core': { registerPlugin: pluginRegister },
    './runtime': {
      getRuntimePlatform: () => platform,
      isCapacitorNative: () => platform === 'android' || platform === 'ios',
      getHarmonyBridge,
    },
    './connectionTransport': transport,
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

test('native contracts match web calls, Android methods, and Harmony bridge actions', async () => {
  const moduleSpecs = [
    ['src/platform/serverConnection.ts', 'android', 'harmony'],
    ['src/platform/credentialVault.ts', 'android', 'harmony'],
    ['src/platform/easytier.ts', 'android', null],
    ['src/platform/bilibiliProxy.ts', 'android', 'harmony'],
    ['src/platform/mediaSession.ts', 'android', 'harmony'],
    ['src/platform/playerDisplay.ts', 'android', 'harmony'],
    ['src/platform/appUpdates.ts', 'android', 'harmony'],
    ['src/platform/screenShare.ts', 'android', null],
    ['src/platform/roomMicrophoneCoordination.ts', 'android', null],
    ['src/platform/webrtcPictureInPicture.ts', 'android', null],
  ]
  const androidFiles = await (await import('node:fs/promises')).readdir(new URL('ZV-Android/app/src/main/java/com/zviewer/mobile/', root))
  const androidSources = await Promise.all(androidFiles.filter(file => file.endsWith('.java')).map(async file => [file, await source(`ZV-Android/app/src/main/java/com/zviewer/mobile/${file}`)]))
  const android = collectAndroidMethods(androidSources)

  const swiftDir = new URL('ZV-iOS/App/App/Plugins/', root)
  const swiftFiles = await (await import('node:fs/promises')).readdir(swiftDir)
  const swiftSources = await Promise.all(swiftFiles.filter(file => file.endsWith('.swift')).map(async file => [file, await source(`ZV-iOS/App/App/Plugins/${file}`)]))
  const swift = collectSwiftMethods(swiftSources)
  // EasyTier is intentionally deferred to Stage 5 on iOS so easyTier.supported()
  // stays synchronously false via Capacitor.isPluginAvailable('EasyTier').
  const iosDeferredPlugins = new Set(['EasyTier'])

  for (const [relative, platform, harmonyPlatform] of moduleSpecs) {
    const text = await source(relative)
    const { variable, name } = registeredPlugin(text)
    const expected = collectPluginMethods(text, variable)
    if (platform === 'android') {
      for (const method of expected) assert.ok(android.get(name)?.names.has(method), `${relative}: Android ${name}.${method} is missing`)
      if (!iosDeferredPlugins.has(name)) {
        for (const method of expected) assert.ok(swift.get(name)?.names.has(method), `${relative}: iOS Swift ${name}.${method} is missing`)
      }
    }
    if (harmonyPlatform === 'harmony') {
      const harmonyMethods = collectHarmonyMethods(text)
      const bridge = await source('ZV-HarmonyOS/scripts/bridge-bootstrap.js')
      const exposed = new Set([...bridge.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:/gm)].map(match => match[1]))
      for (const method of harmonyMethods) assert.ok(exposed.has(method), `${relative}: Harmony bridge method ${method} is missing`)
    }
  }

  const bridgeVc = await source('ZV-iOS/App/App/ZViewerBridgeViewController.swift')
  for (const [pluginName] of swift) {
    assert.match(bridgeVc, new RegExp(`registerPluginInstance\\(${pluginName}Plugin\\(\\)\\)`), `iOS bridge controller must register ${pluginName}Plugin`)
  }
  assert.doesNotMatch(bridgeVc, /EasyTierPlugin/, 'EasyTierPlugin must not be registered on iOS before Stage 5')

  const swiftConn = await source('ZV-iOS/App/App/Plugins/ServerConnectionPlugin.swift')
  assert.match(swiftConn, /private let controlQueue = DispatchQueue\(label:/)
  assert.match(swiftConn, /private let originalServerQueue = DispatchQueue\(label:[^\n]*attributes:\s*\.concurrent\)/)
  assert.match(swiftConn, /func requestOriginalServer[\s\S]*originalServerQueue\.async/)

  const bridge = await source('ZV-HarmonyOS/scripts/bridge-bootstrap.js')
  const index = await source('ZV-HarmonyOS/entry/src/main/ets/pages/Index.ets')
  const requestedActions = new Set([...bridge.matchAll(/^[ \t]*[A-Za-z_$][\w$]*\s*:\s*[^\n]*?request\(['"]([^'"]+)['"]/gm)].map(match => match[1]))
  const handledActions = new Set([...index.matchAll(/action\s*===\s*['"]([^'"]+)['"]/g)].map(match => match[1]))
  assert.deepEqual([...requestedActions].sort(), [...handledActions].sort(), 'Harmony bridge request actions and Index.ets handlers differ')
})

test('Harmony EasyTier methods and actions stay connected to the native service', async () => {
  const platform = await source('src/platform/easytier.ts')
  const bridge = await source('ZV-HarmonyOS/scripts/bridge-bootstrap.js')
  const index = await source('ZV-HarmonyOS/entry/src/main/ets/pages/Index.ets')
  const service = await source('ZV-HarmonyOS/entry/src/main/ets/services/EasyTierService.ets')
  for (const method of ['easyTierStatus', 'easyTierStart', 'easyTierStop']) {
    assert.match(platform, new RegExp(`\\b${method}\\b`), `web Harmony EasyTier method ${method} missing`)
    assert.match(bridge, new RegExp(`\\b${method}\\s*:`), `bridge method ${method} missing`)
    assert.match(index, new RegExp(`action === '${method}'`), `Index action ${method} missing`)
  }
  assert.match(index, /easyTierService\.(status|start|stop)/)
  assert.match(service, /state: 'starting'/)
  assert.match(service, /state: 'error'/)
  assert.match(service, /state: 'stopped'/)
  assert.match(service, /if \(this\.snapshotValue\.state === 'starting' \|\| this\.snapshotValue\.state === 'running'\)/)
})

test('ServerConnection request and response fields stay aligned across web, Android, Harmony, and Go', async () => {
  const web = await source('src/platform/serverConnection.ts')
  const harmony = await source('ZV-HarmonyOS/entry/src/main/ets/services/ServerConnection.ets')
  const android = await source('ZV-Android/app/src/main/java/com/zviewer/mobile/ServerConnectionPlugin.java')
  const bridge = await source('ZV-HarmonyOS/scripts/bridge-bootstrap.js')
  const go = await source('native/bilicore/mobile/server_connection.go')
  const requestFields = ['baseUrl', 'path', 'allowUntrustedCertificate', 'method', 'headers', 'body']
  for (const field of requestFields) {
    assert.match(web, new RegExp(`\\b${field}\\??\\s*:`), `web request field ${field} missing`)
    assert.match(harmony, new RegExp(`\\b${field}\\??\\s*:`), `Harmony request field ${field} missing`)
    const getter = field === 'allowUntrustedCertificate' ? `getBoolean\\("${field}"` : field === 'headers' ? `getObject\\("${field}"` : `getString\\("${field}"`
    assert.match(android, new RegExp(getter), `Android request field ${field} missing`)
  }
  for (const field of ['status', 'body', 'headers']) {
    assert.match(web, new RegExp(`\\b${field}\\??\\s*:`), `web response field ${field} missing`)
    assert.match(harmony, new RegExp(`\\b${field}\\??\\s*:`), `Harmony response field ${field} missing`)
    assert.match(go, new RegExp(`"${field}"`), `Go response field ${field} missing`)
  }

  const bridgeTimeout = Number(bridge.match(/action === 'requestOriginalServer' \? (\d+)/)?.[1])
  const harmonyTimeouts = [...harmony.matchAll(/(?:connectTimeout|readTimeout):\s*(\d+)/g)].map(match => Number(match[1]))
  const goTimeout = Number(go.match(/context\.WithTimeout\(context\.Background\(\), (\d+)\*time\.Second\)/)?.[1]) * 1000
  assert.ok(Number.isFinite(bridgeTimeout), 'Harmony bridge request timeout is missing')
  assert.ok(harmonyTimeouts.length > 0, 'Harmony native request timeout is missing')
  assert.ok(Number.isFinite(goTimeout), 'Go native request timeout is missing')
  assert.ok(bridgeTimeout >= Math.max(...harmonyTimeouts, goTimeout), 'Harmony bridge timeout is shorter than native request timeout')
})

test('real Capacitor registration dispatches ServerConnection.requestOriginalServer', async () => {
  const calls = []
  const previousPlatform = globalThis.CapacitorCustomPlatform
  const previousCapacitor = globalThis.Capacitor
  globalThis.CapacitorCustomPlatform = { name: 'android', plugins: {} }
  globalThis.Capacitor = {
    PluginHeaders: [{ name: 'ServerConnection', methods: [{ name: 'requestOriginalServer', rtype: 'promise' }] }],
    nativePromise(plugin, method, options) {
      calls.push({ plugin, method, options })
      return Promise.resolve({ status: 200, body: '{"success":true}', headers: { 'Content-Type': 'application/json' } })
    },
  }
  try {
    const capacitor = await import('@capacitor/core')
    const serverConnection = await loadServerConnection('android', {}, () => undefined, capacitor.registerPlugin)
    const response = await serverConnection.requestOriginalServer('https://origin.example', '/api/auth/login', false, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"username":"fixture"}',
    })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), '{"success":true}')
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{
      plugin: 'ServerConnection',
      method: 'requestOriginalServer',
      options: {
        baseUrl: 'https://origin.example',
        path: '/api/auth/login',
        allowUntrustedCertificate: false,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"username":"fixture"}',
      },
    }])
  } finally {
    if (previousPlatform === undefined) delete globalThis.CapacitorCustomPlatform
    else globalThis.CapacitorCustomPlatform = previousPlatform
    if (previousCapacitor === undefined) delete globalThis.Capacitor
    else globalThis.Capacitor = previousCapacitor
  }
})

test('ServerConnection preserves headers, Unicode, non-2xx status, empty bodies, and cancellation', async () => {
  const calls = []
  const native = {
    configure: async () => ({ url: 'http://127.0.0.1:19010/channel' }),
    probe: async () => ({ ok: true, code: 'response', status: 200 }),
    requestOriginalServer: async options => {
      calls.push(options)
      if (options.path === '/empty') return { status: 204, body: '', headers: { 'X-Test': 'empty' } }
      if (options.path === '/not-found') return { status: 404, body: '中文错误', headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
      return { status: 200, body: 'ok', headers: { 'X-Test': 'ok' } }
    },
  }
  const connection = await loadServerConnection('android', native)
  const empty = await connection.requestOriginalServer('https://origin.example/', 'empty', false)
  assert.equal(empty.status, 204)
  assert.equal(await empty.text(), '')
  assert.equal(empty.headers.get('X-Test'), 'empty')
  const failure = await connection.requestOriginalServer('https://origin.example/', '/not-found', false)
  assert.equal(failure.status, 404)
  assert.equal(await failure.text(), '中文错误')
  assert.equal(failure.headers.get('Content-Type'), 'text/plain; charset=utf-8')
  const controller = new AbortController()
  controller.abort(new DOMException('cancelled', 'AbortError'))
  await assert.rejects(connection.requestOriginalServer('https://origin.example/', '/slow', false, { signal: controller.signal }), error => error?.name === 'AbortError')
  assert.deepEqual(calls.map(call => call.path), ['/empty', '/not-found'])
})
