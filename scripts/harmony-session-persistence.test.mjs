import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const source = relative => readFile(new URL(relative, root), 'utf8')

test('Harmony uses the web session as the only login-token store', async () => {
  const main = await source('src/main.tsx')
  const flow = await source('src/mobile/useConnectionFlow.ts')
  await assert.rejects(source('src/platform/mobileSessionStore.ts'))
  await assert.rejects(source('ZV-HarmonyOS/entry/src/main/ets/services/MobileSessionStore.ets'))
  assert.doesNotMatch(main, /readPersistedMobileSession|zviewer-mobile-session.*snapshot/)
  assert.doesNotMatch(flow, /persistMobileSession|removePersistedMobileSession|mobileSessionStore/)
})

test('Harmony bridge exposes no second session-token storage actions', async () => {
  const bridge = await source('ZV-HarmonyOS/scripts/bridge-bootstrap.js')
  const index = await source('ZV-HarmonyOS/entry/src/main/ets/pages/Index.ets')
  for (const method of ['saveMobileSession', 'readMobileSession', 'removeMobileSession']) {
    assert.doesNotMatch(bridge, new RegExp(`\\b${method}\\s*:`))
    assert.doesNotMatch(index, new RegExp(`action === '${method}'`))
  }
})

test('the session experiment conclusion is recorded with the baseline evidence', async () => {
  const docs = await source('docs/harmonyos-maintenance-architecture.md')
  assert.match(docs, /MobileSessionStore|单一登录令牌|A1/)
  assert.match(docs, /30fcd6d\^|A4a|A6a|A6b/)
})
