import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { transformSync } from 'rolldown/experimental'

async function loadMesh() {
  const context = createContext({ URL, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
  const source = await fs.readFile(new URL('../src/mobile/easytierMesh.ts', import.meta.url), 'utf8')
  const module = new SourceTextModule(transformSync('easytierMesh.ts', source, { lang: 'ts', target: 'es2022' }).code, { context })
  await module.link(specifier => {
    assert.equal(specifier, '../platform/easytier')
    return new SyntheticModule(['easyTier'], function () {
      this.setExport('easyTier', { status: async () => ({}) })
    }, { context })
  })
  await module.evaluate()
  return module.namespace
}

test('EasyTier loopback URLs stay inside the Android forward-port range', async () => {
  const mesh = await loadMesh()
  assert.equal(mesh.meshLoopbackUrl('http', 19333), 'http://127.0.0.1:19333')
  assert.equal(mesh.meshLoopbackUrl('https', 19400), 'https://127.0.0.1:19400')
  assert.equal(mesh.meshLoopbackUrl('http', 19332), '')
  assert.equal(mesh.meshLoopbackUrl('http', 19401), '')
  assert.equal(mesh.isMeshLoopbackUrl('http://127.0.0.1:19333'), true)
  assert.equal(mesh.isMeshLoopbackUrl('http://127.0.0.1:19401'), false)
})

test('LAN-only EasyTier hints retain their peer, while mixed hints discard LAN-only peers', async () => {
  const mesh = await loadMesh()
  const base = {
    ready: true,
    networkName: 'fixture-mesh',
    networkSecret: 'fixture-secret',
    hostVirtualIP: '10.126.126.1',
    hostPort: 3333,
    scheme: 'http',
  }
  const lanOnly = mesh.hintToStartConfig({ ...base, peers: ['tcp://192.168.1.10:11010'] })
  assert.deepEqual(lanOnly.peers, ['tcp://192.168.1.10:11010'])
  const mixed = mesh.hintToStartConfig({ ...base, peers: ['tcp://192.168.1.10:11010', 'tcp://203.0.113.10:11010'] })
  assert.deepEqual(mixed.peers, ['tcp://203.0.113.10:11010'])
})


test('Android mesh config denies unsolicited input and subnet proxying with EasyTier ACL', async () => {
  const source = await fs.readFile(new URL('../ZV-Android/app/src/main/java/com/zviewer/mobile/EasyTierPlugin.java', import.meta.url), 'utf8')
  assert.ok(source.includes('new int[] { 1, 3 }'), 'both Inbound and Forward chains are protected')
  assert.ok(source.includes('[[acl.acl_v1.chains]]'))
  assert.ok(source.includes('default_action = 2'), 'the unmatched action is Drop')
  assert.ok(source.includes('rules = []'), 'no peer-initiated services are allowed')
})

test('Android mesh private config is excluded from backup and destroy cleanup is asynchronous', async () => {
  const base = new URL('../ZV-Android/app/src/main/', import.meta.url)
  for (const name of ['res/xml/backup_rules.xml', 'res/xml/data_extraction_rules.xml']) {
    const source = await fs.readFile(new URL(name, base), 'utf8')
    assert.match(source, /<exclude domain="file" path="easytier/)
  }
  const source = await fs.readFile(new URL('java/com/zviewer/mobile/EasyTierPlugin.java', base), 'utf8')
  assert.match(source, /REFRESH_INTERVAL_MS = 5000L/)
  assert.match(source, /easytier-destroy-cleanup/)
  assert.match(source, /cleanup\.start\(\)/)
  assert.match(source, /cleanupStaleProcess\(appContext\(\), coreBinary\(\)\)/)
})
