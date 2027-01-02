import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'
import * as transport from '../src/platform/connectionTransport.ts'

async function loadServerConnection(platform, native, globals = {}) {
  const source = stripTypeScriptTypes(await readFile(new URL('../src/platform/serverConnection.ts', import.meta.url), 'utf8'))
  const context = createContext({ URL, Response, Error, DOMException, AbortController, AbortSignal, console, ...globals })
  const imports = {
    '@capacitor/core': { registerPlugin: () => native },
    './runtime': {
      getRuntimePlatform: () => platform,
      isCapacitorNative: () => platform === 'android' || platform === 'ios',
      getHarmonyBridge: () => native,
    },
    './connectionTransport': transport,
    '../mobile/serverUrl': {
      normalizeServerUrl: value => {
        const text = String(value).trim()
        return text.includes('://') ? text.replace(/\/$/, '') : `https://${text}`
      },
      serverCandidates: (value, mode = 'auto') => {
        const normalized = String(value).replace(/\/$/, '')
        return mode === 'custom' ? [normalized] : [normalized.startsWith('https://') ? normalized : `https://${normalized}`, normalized.startsWith('http://') ? normalized : `http://${normalized}`]
      },
    },
  }
  const module = new SourceTextModule(source, { context })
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

test('server selection probes without replacing an existing native channel', async () => {
  const calls = []
  const native = {
    configure: async policy => { calls.push(['configure', policy]); return { url: 'http://127.0.0.1:19001/new' } },
    probe: async options => { calls.push(['probe', options]); return { ok: true, code: 'response', status: 200 } },
  }
  const serverConnection = await loadServerConnection('android', native)
  transport.bindConnectionTransport('https://old.example', 'http://127.0.0.1:19000/private')
  try {
    assert.equal(await serverConnection.selectServer('https://new.example', 'custom', false, new AbortController().signal), 'https://new.example')
    assert.deepEqual(calls.map(([kind]) => kind), ['probe', 'configure'])
    assert.equal(transport.connectionUrl('https://old.example/api/ping'), 'https://old.example/api/ping')
    assert.equal(transport.connectionUrl('https://new.example/api/ping'), 'http://127.0.0.1:19001/new/api/ping')
  } finally {
    transport.clearConnectionTransport()
  }
})

test('a failed candidate probe leaves the active channel untouched', async () => {
  const native = {
    configure: async () => { throw new Error('configure must not run for a failed probe') },
    probe: async () => ({ ok: false, code: 'port_unavailable' }),
  }
  const serverConnection = await loadServerConnection('android', native)
  transport.bindConnectionTransport('https://old.example', 'http://127.0.0.1:19000/private')
  try {
    await assert.rejects(
      serverConnection.selectServer('https://new.example', 'custom', false, new AbortController().signal),
      /服务器端口不可用/,
    )
    assert.equal(transport.connectionUrl('https://old.example/api/ping'), 'http://127.0.0.1:19000/private/api/ping')
    assert.equal(transport.connectionUrl('https://new.example/api/ping'), 'https://new.example/api/ping')
  } finally {
    transport.clearConnectionTransport()
  }
})

test('certificate policy is passed to the isolated probe and applied only after success', async () => {
  const calls = []
  const native = {
    configure: async policy => { calls.push(['configure', policy]); return { url: 'http://127.0.0.1:19002/channel' } },
    probe: async options => { calls.push(['probe', options]); return { ok: true, code: 'response', status: 200 } },
  }
  const serverConnection = await loadServerConnection('android', native)
  try {
    await serverConnection.selectServer('https://new.example', 'custom', true, new AbortController().signal)
    assert.deepEqual(calls.map(([kind]) => kind), ['probe', 'configure'])
    assert.equal(calls[0][1].url, 'https://new.example')
    assert.equal(calls[0][1].allowUntrustedCertificate, true)
    assert.equal(calls[1][1].url, 'https://new.example')
    assert.equal(calls[1][1].allowUntrustedCertificate, true)
  } finally {
    transport.clearConnectionTransport()
  }
})

test('a mesh channel routes both logical REST and socket URLs while retaining the original identity', async () => {
  const native = {
    configure: async () => ({ url: 'http://127.0.0.1:19003/private' }),
    probe: async () => ({ ok: true, code: 'response' }),
  }
  const connection = await loadServerConnection('android', native)
  try {
    await connection.applyServerPolicy('http://127.0.0.1:19333', false, 'https://original.example')
    assert.equal(transport.connectionUrl('https://original.example/api/rooms'), 'http://127.0.0.1:19003/private/api/rooms')
    assert.equal(transport.connectionUrl('wss://original.example/socket.io/'), 'ws://127.0.0.1:19003/private/socket.io/')
    assert.equal(transport.connectionUrl('http://127.0.0.1:19333/api/rooms'), 'http://127.0.0.1:19003/private/api/rooms')
    assert.equal(transport.logicalConnectionUrl('http://127.0.0.1:19003/private/api/rooms'), 'https://original.example/api/rooms')
  } finally {
    transport.clearConnectionTransport()
  }
})
