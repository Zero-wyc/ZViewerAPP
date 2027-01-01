import assert from 'node:assert/strict'
import test from 'node:test'
import { access, readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const source = relative => readFile(new URL(relative, root), 'utf8')

test('Harmony EasyTier package contains the arm64 native library and type declaration', async () => {
  await access(new URL('../ZV-HarmonyOS/entry/libs/arm64-v8a/libzvmesh.so', import.meta.url))
  const types = await source('ZV-HarmonyOS/entry/src/main/cpp/types/libzvmesh/index.d.ts')
  assert.match(types, /export const (version|status|start|stop)/)
})

test('Harmony EasyTier service mirrors the Android mobile config contract', async () => {
  const service = await source('ZV-HarmonyOS/entry/src/main/ets/services/EasyTierService.ets')
  const policy = await source('ZV-HarmonyOS/entry/src/main/ets/services/EasyTierPolicy.ets')
  assert.match(service, /libzvmesh\.so/)
  assert.match(service, /buildMeshToml/)
  assert.match(service, /filterPeers/)
  for (const field of ['network_identity', 'network_name', 'network_secret', 'dhcp = true', 'listeners', 'port_forward', 'no_tun = true', 'bind_device = false']) {
    assert.ok(policy.includes(field), `missing config field ${field}`)
  }
  assert.match(policy, /for \(const chainType of \[1, 3\]\)/)
  assert.match(policy, /default_action = 2/)
  assert.match(policy, /rules = \[\]/)
  assert.doesNotMatch(`${service}\n${policy}`, /hilog\.(info|debug|warn|error).*networkSecret/)
})

test('Harmony EasyTier bridge exposes status, start, stop, and availability', async () => {
  const bridge = await source('ZV-HarmonyOS/scripts/bridge-bootstrap.js')
  const index = await source('ZV-HarmonyOS/entry/src/main/ets/pages/Index.ets')
  const contracts = await source('src/platform/contracts.ts')
  const platform = await source('src/platform/easytier.ts')
  for (const method of ['easyTierStatus', 'easyTierStart', 'easyTierStop']) {
    assert.match(bridge, new RegExp(`\\b${method}\\s*:`))
    assert.match(index, new RegExp(`action === '${method}'`))
    assert.match(contracts, new RegExp(`${method}\\?\\(`))
  }
  assert.match(index, /isEasyTierAvailable/)
  assert.match(bridge, /easyTierAvailable/)
  assert.match(platform, /function harmonyBridge\(\)/)
})

test('Harmony EasyTier state contract keeps unsupported native libraries on the direct path', async () => {
  const platform = await source('src/platform/easytier.ts')
  assert.match(platform, /getRuntimePlatform\(\) === 'harmony'/)
  assert.match(platform, /easyTierAvailable/)
  assert.match(platform, /available: false/)
})

test('Harmony EasyTier configuration generation is memory-only and preserves the mobile security boundary', async () => {
  const service = await source('ZV-HarmonyOS/entry/src/main/ets/services/EasyTierService.ets')
  const policy = await source('ZV-HarmonyOS/entry/src/main/ets/services/EasyTierPolicy.ets')
  assert.match(service, /private buildToml\(/)
  assert.match(service, /buildMeshToml/)
  assert.match(service, /let toml = this\.buildToml\(/)
  assert.match(service, /toml = ''/)
  assert.doesNotMatch(service, /writeFile|open\(|create\(.*config|filesDir|hilog\./)
  assert.match(policy, /bind_addr = \$\{escapeToml\(`127\.0\.0\.1:\$\{forwardPort\}`\)\}/)
  assert.match(policy, /dst_addr = \$\{escapeToml\(`\$\{options\.hostVirtualIP\.trim\(\)\}:\$\{options\.hostPort\}`\)\}/)
})
