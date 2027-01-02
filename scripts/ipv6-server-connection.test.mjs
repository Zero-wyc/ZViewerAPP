import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'
import * as transport from '../src/platform/connectionTransport.ts'

async function loadModule(path, imports, globals = {}) {
  const context = createContext({ URL, Uint8Array, TextEncoder, Date, console, ...globals })
  const source = stripTypeScriptTypes(await readFile(new URL(path, import.meta.url), 'utf8'))
  const module = new SourceTextModule(source, { context })
  await module.link(name => {
    const dependency = imports[name]
    assert.ok(dependency, `unexpected import: ${name}`)
    return new SyntheticModule(Object.keys(dependency), function () {
      for (const [key, value] of Object.entries(dependency)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  return module.namespace
}

const serverUrl = await loadModule('../src/mobile/serverUrl.ts', {
  '../platform/connectionTransport': transport,
})
const ipv6 = '2001:db8:1234:5678:abcd:ef01:2345:6789'

for (const platform of ['android', 'ios', 'harmony']) {
  test(`${platform}: strict TLS diagnosis cannot override a working exception or permit plain HTTP`, async () => {
    const calls = [], probes = []
    const configure = async policy => {
      calls.push(policy)
      return { url: 'http://127.0.0.1:9876/channel/edge' }
    }
    const probe = async policy => {
      probes.push(policy)
      if (!policy.allowUntrustedCertificate) return { ok: false, code: 'certificate_untrusted' }
      return { ok: probes.length === 2, code: 'response', status: probes.length === 2 ? 200 : 502 }
    }
    const connection = await loadModule('../src/platform/serverConnection.ts', {
      '@capacitor/core': { registerPlugin: () => ({ configure, probe }) },
      './runtime': { getRuntimePlatform: () => platform, isCapacitorNative: () => platform === 'android' || platform === 'ios', getHarmonyBridge: () => ({ configureServerConnection: configure, probeServerConnection: probe }) },
      './connectionTransport': transport, '../mobile/serverUrl': serverUrl,
    }, { AbortSignal, fetch: async () => { throw new Error('native selection must use its isolated probe') } })
    const select = allow => connection.selectServer('example.org:8443/edge', 'auto', allow, new AbortController().signal)
    try {
      await assert.rejects(select(false), /HTTPS 证书验证失败/)
      assert.equal(await select(true), 'https://example.org:8443/edge')
      await assert.rejects(select(true), /ZViewer 接口/)
      assert.deepEqual(calls.map(p => p.allowUntrustedCertificate), [true])
      // The failed exception is diagnosed once with strict TLS; a certificate
      // verdict there never permits plain HTTP.
      assert.deepEqual(probes.map(p => p.allowUntrustedCertificate), [false, true, true, false])
      assert.ok([...calls, ...probes].every(p => p.url.startsWith('https:')))
    } finally { transport.clearConnectionTransport() }
  })

  for (const failure of [{ ok: false, code: 'response', status: 502 }, { ok: false, code: 'network' }]) {
    test(`${platform}: a certificate exception still falls back to an HTTP-only server (${failure.code})`, async () => {
      const calls = []
      const configure = async policy => { calls.push(policy); return { url: 'http://127.0.0.1:9876/channel' } }
      const probe = async policy => policy.url.startsWith('http:') ? { ok: true, code: 'response', status: 200 }
        : policy.allowUntrustedCertificate ? failure : { ok: false, code: 'tls_unavailable' }
      const connection = await loadModule('../src/platform/serverConnection.ts', {
        '@capacitor/core': { registerPlugin: () => ({ configure, probe }) },
        './runtime': { getRuntimePlatform: () => platform, isCapacitorNative: () => platform === 'android' || platform === 'ios', getHarmonyBridge: () => ({ configureServerConnection: configure, probeServerConnection: probe }) },
        './connectionTransport': transport, '../mobile/serverUrl': serverUrl,
      }, { AbortSignal })
      try {
        assert.equal(await connection.selectServer('example.org:3333', 'auto', true, new AbortController().signal), 'http://example.org:3333')
        assert.deepEqual(calls.map(p => ({ ...p })), [{ url: 'http://example.org:3333', allowUntrustedCertificate: false }])
        await assert.rejects(connection.selectServer('https://example.org:3333', 'auto', true, new AbortController().signal))
      } finally { transport.clearConnectionTransport() }
    })
  }

  // [exception probe, strict probe, connects with verified HTTPS]
  for (const [first, strict, connects] of [
    ['port_unavailable', 'certificate_untrusted', false],
    ['tls_unavailable', 'certificate_hostname', false],
    ['certificate_invalid', 'tls_unavailable', false],
    ['tls_unavailable', 'response', false],
    ['port_unavailable', 'ok', true],
  ]) {
    test(`${platform}: conflicting HTTPS verdicts never downgrade to plain HTTP (${first}, ${strict})`, async () => {
      const calls = [], probes = []
      const configure = async policy => { calls.push({ ...policy }); return { url: 'http://127.0.0.1:9876/channel' } }
      const probe = async policy => {
        probes.push(policy.url)
        if (policy.url.startsWith('http:')) return { ok: true, code: 'response', status: 200 }
        if (policy.allowUntrustedCertificate) return { ok: false, code: first }
        return strict === 'ok' ? { ok: true, code: 'response', status: 200 } : { ok: false, code: strict, status: 404 }
      }
      const connection = await loadModule('../src/platform/serverConnection.ts', {
        '@capacitor/core': { registerPlugin: () => ({ configure, probe }) },
        './runtime': { getRuntimePlatform: () => platform, isCapacitorNative: () => platform === 'android' || platform === 'ios', getHarmonyBridge: () => ({ configureServerConnection: configure, probeServerConnection: probe }) },
        './connectionTransport': transport, '../mobile/serverUrl': serverUrl,
      }, { AbortSignal })
      try {
        const selected = connection.selectServer('example.org:3333', 'auto', true, new AbortController().signal)
        if (connects) assert.equal(await selected, 'https://example.org:3333')
        else await assert.rejects(selected)
        assert.deepEqual(calls, connects ? [{ url: 'https://example.org:3333', allowUntrustedCertificate: false }] : [])
        assert.ok(probes.every(url => url.startsWith('https:')))
      } finally { transport.clearConnectionTransport() }
    })
  }
}

test('IPv6 server input preserves brackets, port, prefix and explicit HTTPS', () => {
  const origin = `https://[${ipv6}]:3333`
  assert.equal(serverUrl.normalizeServerUrl(`  ${origin}/  `), origin)
  assert.equal(serverUrl.normalizeServerUrl(`[${ipv6}]:3333/edge/`), `${origin}/edge`)
  assert.deepEqual(Array.from(serverUrl.serverCandidates(origin)), [origin])
  assert.deepEqual(Array.from(serverUrl.serverCandidates(`[${ipv6}]:3333`)), [origin, origin.replace('https:', 'http:')])
  assert.throws(() => serverUrl.normalizeServerUrl(`https://user:pass@[${ipv6}]:3333`))
  assert.throws(() => serverUrl.normalizeServerUrl(`${origin}/?token=private`))
})

test('IPv6 API, media and WebSocket URLs round trip through one native transport', () => {
  const server = `https://[${ipv6}]:3333/edge`
  const local = 'http://127.0.0.1:9876/private-channel/edge'
  transport.bindConnectionTransport(server, local)
  try {
    assert.equal(serverUrl.serverResource(server, '/api/auth/public-settings'), `${local}/api/auth/public-settings`)
    assert.equal(serverUrl.authenticatedMediaUrl(server, '/api/media/movie?id=1', 'a/b'), `${local}/api/media/movie?id=1&token=a%2Fb`)
    const websocket = `wss://[${ipv6}]:3333/edge/socket.io/?EIO=4&transport=websocket`
    const forwarded = 'ws://127.0.0.1:9876/private-channel/edge/socket.io/?EIO=4&transport=websocket'
    assert.equal(transport.connectionUrl(websocket), forwarded)
    assert.equal(transport.logicalConnectionUrl(forwarded), websocket)
    assert.equal(transport.logicalConnectionUrl(`${local}/room/123`), `${server}/room/123`)
    const other = 'https://[::1]:3333/edge/api/media/movie'
    assert.equal(serverUrl.authenticatedMediaUrl(server, other, 'private'), other)
    assert.equal(transport.connectionUrl(other), other)
  } finally { transport.clearConnectionTransport() }
})

async function loadHarmonyConnection(options = {}) {
  const servers = [], remotes = []
  function remote(tls) {
    const listeners = new Map()
    const instance = {
      tls, sent: [],
      on(name, callback) { listeners.set(name, callback) },
      receive(value) { listeners.get('message')({ message: new TextEncoder().encode(value).buffer }) },
      async bind(address) { this.bound = address },
      async connect(options) {
        this.connected = options
        // NetAddress.family defaults to IPv4 in NetworkKit, even after an IPv6 bind.
        if (options.address.address.includes(':') && (options.address.family ?? 1) !== 2) throw new Error('IPv6 address with IPv4 family')
      },
      async send(data) { this.sent.push(new TextDecoder().decode(tls ? data : data.data)) },
      async close() {},
    }
    remotes.push(instance)
    return instance
  }
  const socket = {
    Protocol: { TLSv12: 4, TLSv13: 5 },
    constructTCPSocketInstance: () => remote(false),
    constructTLSSocketInstance: () => remote(true),
    constructTCPSocketServerInstance() {
      const listeners = new Map()
      const server = {
        async listen() {},
        async getLocalAddress() { return { address: '127.0.0.1', port: 9876 } },
        closed: false,
        async close() { this.closed = true },
        on(name, callback) { listeners.set(name, callback) },
        connect(local) { listeners.get('connect')(local) },
      }
      servers.push(server)
      return server
    },
  }
  const module = await loadModule('../ZV-HarmonyOS/entry/src/main/ets/services/ServerConnection.ets', {
    '@kit.NetworkKit': { socket, http: {
      RequestMethod: { GET: 'GET' },
      createHttp: () => ({ request: (...args) => options.request?.(...args), destroy() {} }),
    } },
    '@kit.ArkTS': {
      url: { URL },
      util: { TextEncoder, TextDecoder: class { decodeWithStream(data) { return new TextDecoder().decode(data) } } },
    },
    '@kit.CryptoArchitectureKit': {
      cryptoFramework: { createRandom: () => ({ generateRandomSync: () => ({ data: new Uint8Array(24).fill(10) }) }) },
    },
    '@kit.BasicServicesKit': { BusinessError: Error },
  }, { setTimeout: () => 0 })
  return { connection: new module.ServerConnection(), servers, remotes }
}

for (const [scheme, host, family, exception] of [
  ['http', `[${ipv6}]`, 2, false],
  ['https', `[${ipv6}]`, 2, true],
  ['http', '127.0.0.1', 1, false],
  ['https', 'media.example.com', 1, true],
  ['https', `[${ipv6}]`, 2, false],
]) {
  test(`Harmony ${scheme} tunnel connects ${host} with matching address family and preserves Upgrade`, async () => {
    const { connection, servers, remotes } = await loadHarmonyConnection()
    const target = `${scheme}://${host}:3333`
    const result = await connection.configure({ url: `${target}/edge`, allowUntrustedCertificate: exception })
    const localUrl = new URL(result.url)
    const listeners = new Map(), replies = []
    servers[0].connect({
      on(name, callback) { listeners.set(name, callback) },
      async close() {},
      async send(data) { replies.push(data) },
    })
    const request = `GET ${localUrl.pathname}/socket.io/?EIO=4&transport=websocket HTTP/1.1\r\nHost: ${localUrl.host}\r\nOrigin: https://zviewer.local\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nRange: bytes=0-31\r\n\r\n`
    listeners.get('message')({ message: new TextEncoder().encode(request).buffer })
    await new Promise(resolve => setImmediate(resolve))
    const remote = remotes[0]
    assert.equal(replies.length, 0, 'a valid connect must not produce a 502')
    assert.equal(remote.bound.family, family)
    assert.equal(remote.bound.address, family === 2 ? '::' : '0.0.0.0')
    assert.equal(remote.connected.address.family, family)
    assert.equal(remote.connected.address.address, host.replace(/^\[|\]$/g, ''))
    assert.equal(remote.connected.address.port, 3333)
    const forwarded = remote.sent.join('')
    assert.ok(forwarded.startsWith('GET /edge/socket.io/?EIO=4&transport=websocket HTTP/1.1\r\n'))
    assert.ok(forwarded.includes(`\r\nHost: ${host}:3333\r\n`))
    assert.ok(forwarded.includes(`\r\nOrigin: ${target}\r\n`))
    assert.ok(forwarded.includes(`\r\nReferer: ${target}/\r\n`))
    assert.ok(forwarded.includes('\r\nUpgrade: websocket\r\n'))
    assert.ok(forwarded.includes('\r\nConnection: Upgrade\r\n'))
    assert.ok(forwarded.includes('\r\nRange: bytes=0-31\r\n'))
    if (scheme === 'https') assert.equal(remote.connected.skipRemoteValidation, exception)
    await connection.configure({ url: '', allowUntrustedCertificate: false })
  })
}

test('strict HTTPS IPv6 uses the cookie tunnel while retaining certificate validation', async () => {
  const { connection, servers, remotes } = await loadHarmonyConnection()
  const target = `https://[${ipv6}]:3333/edge`
  assert.ok((await connection.configure({ url: target, allowUntrustedCertificate: false })).url.startsWith('http://127.0.0.1:'))
  assert.equal(servers.length, 1)
  assert.equal(remotes.length, 0)
})

for (const scheme of ['https', 'http']) test(`Harmony ${scheme} Piik cookie respects prefix, path, Secure and deletion`, async () => {
  const { connection, servers, remotes } = await loadHarmonyConnection()
  const configured = new URL((await connection.configure({ url: `${scheme}://[${ipv6}]:3333/edge`, allowUntrustedCertificate: false })).url)
  async function request(path) {
    const listeners = new Map()
    servers[0].connect({ on(name, callback) { listeners.set(name, callback) }, async send() {}, async close() {} })
    const wire = `GET ${configured.pathname}${path} HTTP/1.1\r\nHost: ${configured.host}\r\nOrigin: https://zviewer.local\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`
    listeners.get('message')({ message: new TextEncoder().encode(wire).buffer })
    await new Promise(resolve => setImmediate(resolve))
    return remotes.at(-1)
  }
  const issued = await request('/api/share/piik/session')
  issued.receive('HTTP/1.1 200 OK\r\nSet-Cookie: zv_piik_site=fixture; Path=/signal; Max-Age=600; Secure; HttpOnly\r\nContent-Length: 0\r\n\r\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await request('/signal?scope=1')).sent.join('').includes('Cookie: zv_piik_site=fixture'), scheme === 'https')
  assert.equal((await request('/signaling')).sent.join('').includes('Cookie:'), false)
  const deleted = await request('/api/share/piik/session')
  deleted.receive('HTTP/1.1 200 OK\r\nSet-Cookie: zv_piik_site=fixture; Path=/signal; Max-Age=0; Expires=Fri, 01 Jan 2100 00:00:00 GMT; Secure\r\nContent-Length: 0\r\n\r\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await request('/signal')).sent.join('').includes('Cookie:'), false)
  await connection.configure({ url: '', allowUntrustedCertificate: false })
})


test('Harmony certificate-exception probe owns a separate channel and leaves the selected one open', async () => {
  let probed
  const { connection, servers } = await loadHarmonyConnection({
    request: async (address, options) => {
      probed = { address, options }
      return { responseCode: 200, result: JSON.stringify({ success: true, settings: { registrationMode: 'open' } }) }
    },
  })
  await connection.configure({ url: 'https://active.example', allowUntrustedCertificate: false })
  const result = await connection.probe('https://candidate.example/edge', true)
  assert.equal(result.ok, true)
  assert.equal(servers.length, 2)
  assert.equal(servers[0].closed, false, 'the current channel must survive the probe')
  assert.equal(servers[1].closed, true, 'the isolated channel must be reclaimed')
  assert.ok(probed.address.startsWith('http://127.0.0.1:9876/'))
  assert.ok(probed.address.endsWith('/edge/api/auth/public-settings'))
  assert.equal(probed.options.maxRedirects, 0)
  assert.equal(probed.options.header, undefined, 'no bearer or cookie is attached')
  await connection.configure({ url: '', allowUntrustedCertificate: false })
})
