import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { SourceTextModule } from 'node:vm'

const read = path => readFile(new URL(`../src/upstream/modules/music/${path}`, import.meta.url), 'utf8')
const module = new SourceTextModule(stripTypeScriptTypes(await read('unplayable-skip.ts')))
await module.link(() => { throw new Error('unexpected import') })
await module.evaluate()
const { UnplayableSkip, MAX_CONSECUTIVE_SKIPS } = module.namespace

test('a song reached by auto-advance is skipped, and so is the next one', () => {
  const skip = new UnplayableSkip()
  skip.advanced('b')
  assert.equal(skip.skip('b', () => 'c'), 'skipped')
  assert.equal(skip.skip('c', () => 'd'), 'skipped')
  // A late failure of a song that is no longer current changes nothing.
  assert.equal(skip.skip('b', () => assert.fail('must not advance')), 'inactive')
})

test('a song the user picked stays put, and the end of the list stops', () => {
  const skip = new UnplayableSkip()
  assert.equal(skip.skip('a', () => assert.fail('must not advance')), 'inactive')
  skip.advanced('b')
  skip.advanced(null)
  assert.equal(skip.skip('b', () => assert.fail('must not advance')), 'inactive')
  skip.advanced('c')
  assert.equal(skip.skip('c', () => null), 'inactive')
})

test('skipping is bounded even though every advance resets the mark, and playback resets the count', () => {
  const skip = new UnplayableSkip()
  let n = 0
  // switchSong clears the mark before it loads, exactly like the hook does.
  const advance = () => { skip.advanced(null); return `s${++n}` }
  skip.advanced('s0')
  for (let i = 0; i < MAX_CONSECUTIVE_SKIPS; i++) assert.equal(skip.skip(`s${i}`, advance), 'skipped')
  assert.equal(skip.skip(`s${n}`, advance), 'exhausted')

  skip.advanced('x')
  assert.equal(skip.skip('x', () => 'y'), 'skipped')
  skip.played()
  for (let i = 0, key = 'y'; i < MAX_CONSECUTIVE_SKIPS; i++) { const from = key; key = `z${i}`; assert.equal(skip.skip(from, () => key), 'skipped') }
})

test('only the natural end of a song arms the skip, and both failure paths use it', async () => {
  const hook = (await read('hooks/useListenTogether.ts')).replaceAll('\r\n', '\n')
  assert.equal(hook.match(/unplayableSkip\.advanced\(lastSwitchKeyRef\.current\)/g).length, 1)
  const ended = hook.slice(hook.indexOf('const handleEnded = useCallback'), hook.indexOf('音频元素事件绑定'))
  assert.equal(ended.match(/autoAdvance\(\)/g).length, 2)
  assert.equal(hook.match(/autoAdvance\(\)/g).length, 2)
  assert.equal(hook.match(/if \(.*skipUnplayableRef\.current\(/g).length, 3)
  assert.match(hook, /if \(!isHostRef\.current && !state\.hostOffline\) return false\n\s+const loaded/)
})
