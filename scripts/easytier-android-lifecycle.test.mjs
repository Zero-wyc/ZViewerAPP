import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

const sourcePath = process.env.EASYTIER_PLUGIN_SOURCE || new URL('../ZV-Android/app/src/main/java/com/zviewer/mobile/EasyTierPlugin.java', import.meta.url)
const source = await readFile(sourcePath, 'utf8')

function methodBody(name) {
  const start = source.indexOf(name)
  assert.notEqual(start, -1, `missing ${name}`)
  const brace = source.indexOf('{', start)
  let depth = 0
  for (let index = brace; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    if (source[index] === '}') depth -= 1
    if (depth === 0) return source.slice(brace, index + 1)
  }
  throw new Error(`unterminated ${name}`)
}

test('destroy cleanup is isolated to the captured process and config', () => {
  const body = methodBody('protected void handleOnDestroy()')
  assert.equal(body.includes('cleanupStaleProcess'), false)
  assert.match(body, /clearStoredProcessPid\(cleanupContext, cleanupPid\)/)
  assert.match(body, /deleteConfigFile\(cleanupConfig\)/)
})

test('each EasyTier start owns a unique config and stale PID cleanup cannot clear another instance', () => {
  assert.match(source, /new File\(dir, "config-" \+ UUID\.randomUUID\(\) \+ "\.toml"\)/)
  assert.match(source, /if \(processId > 0 && stored == processId\)/)
  assert.match(source, /private static final long REFRESH_INTERVAL_MS = 10000L/)
  const stopBody = methodBody('public void stop(PluginCall call)')
  assert.equal(stopBody.includes('cleanupStaleProcess'), false)
  assert.match(stopBody, /deleteConfigFile\(stoppedConfig\)/)
})
