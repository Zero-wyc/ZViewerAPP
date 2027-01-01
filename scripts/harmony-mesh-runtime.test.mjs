import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, createContext } from 'node:vm'

const root = new URL('../', import.meta.url)

async function loadPolicy() {
  const source = await readFile(new URL('../ZV-HarmonyOS/entry/src/main/ets/services/EasyTierPolicy.ets', import.meta.url), 'utf8')
  const context = createContext({ URL, Map, Set, Array, Number, String, JSON, Error, RegExp })
  const module = new SourceTextModule(stripTypeScriptTypes(source), { context })
  await module.link(() => { throw new Error('EasyTierPolicy must stay dependency-free') })
  await module.evaluate()
  return module.namespace
}

test('Harmony mesh policy filters each invalid peer and accepts bracketed IPv6', async () => {
  const policy = await loadPolicy()
  assert.equal(policy.normalizePeer(' tcp://[::1]:11010 '), 'tcp://[::1]:11010')
  assert.equal(policy.normalizePeer('203.0.113.10:11010'), 'tcp://203.0.113.10:11010')
  assert.equal(policy.normalizePeer('tcp://bad host:11010'), null)
  assert.deepEqual(policy.filterPeers([
    'tcp://[::1]:11010',
    'not-a-peer',
    'tcp://203.0.113.10:11010',
    'tcp://203.0.113.10:11010',
    'tcp://bad host:11010',
  ]), ['tcp://[::1]:11010', 'tcp://203.0.113.10:11010'])
})

test('Harmony mesh policy normalizes the network identity like Android', async () => {
  const policy = await loadPolicy()
  assert.equal(policy.normalizeNetworkName('  My Mesh  '), 'my mesh')
  assert.equal(policy.normalizeNetworkSecret('  secret with spaces  '), 'secret with spaces')
})

test('Harmony mesh config generation is executable and keeps the security boundary', async () => {
  const policy = await loadPolicy()
  const config = policy.buildMeshToml({
    instanceId: 'fixture-id',
    networkName: '  My Mesh  ',
    networkSecret: '  secret  ',
    peers: ['tcp://[::1]:11010', 'invalid peer'],
    hostVirtualIP: '10.126.126.1',
    hostPort: 3333,
  }, 11010, 19333)
  assert.match(config, /network_name = "my mesh"/)
  assert.match(config, /network_secret = "secret"/)
  assert.match(config, /uri = "tcp:\/\/\[::1\]:11010"/)
  assert.doesNotMatch(config, /invalid peer/)
  assert.match(config, /bind_addr = "127\.0\.0\.1:19333"/)
})

test('Harmony mesh lifecycle can be disposed and reopened in one process', async () => {
  const policy = await loadPolicy()
  let state = 'stopped'
  state = policy.nextMeshState(state, 'start-requested')
  state = policy.nextMeshState(state, 'started')
  state = policy.nextMeshState(state, 'disposed')
  assert.equal(state, 'stopped')
  assert.equal(policy.nextMeshState(state, 'reopened'), 'stopped')
  assert.equal(policy.nextMeshState('stopped', 'start-requested'), 'starting')
})

test('missing native mesh exports produce the unsupported state', async () => {
  const policy = await loadPolicy()
  assert.equal(policy.nativeMeshAvailable(undefined), false)
  assert.equal(policy.nativeMeshAvailable({}), false)
  assert.equal(policy.nativeMeshAvailable({ version() {}, status() {}, start() {}, stop() {} }), true)
})
