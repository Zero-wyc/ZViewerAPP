import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { toggleVideoMute } from '../src/upstream/modules/room/watch-together/playerControlLogic.ts'
import {
  findFirstDanmakuIndex,
  resolveDanmakuDensity,
  shouldRenderDanmaku,
} from '../src/upstream/modules/room/watch-together/danmakuPolicy.ts'
import {
  clampSubtitlePercent,
  resolveSubtitlePosition,
} from '../src/upstream/modules/subtitles/subtitle-layout.ts'

const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')

test('player mute button toggles only muted and preserves the volume level', () => {
  const video = { muted: false, volume: 0.37 }
  assert.equal(toggleVideoMute(video), true)
  assert.equal(video.muted, true)
  assert.equal(video.volume, 0.37)
  assert.equal(toggleVideoMute(video), false)
  assert.equal(video.muted, false)
  assert.equal(video.volume, 0.37)
})

test('small danmaku display areas reduce timeline density deterministically', () => {
  assert.equal(resolveDanmakuDensity({ requestedDensity: 1, displayArea: 1 }), 1)
  assert.equal(resolveDanmakuDensity({ requestedDensity: 1, displayArea: 0.25 }), 0.5)
  assert.equal(resolveDanmakuDensity({ requestedDensity: 0.6, displayArea: 0.25 }), 0.3)
  assert.equal(resolveDanmakuDensity({ requestedDensity: 3, displayArea: 0.01 }), 0.5)
  assert.equal(shouldRenderDanmaku('track', 'item', 0.5), shouldRenderDanmaku('track', 'item', 0.5))
  assert.equal(findFirstDanmakuIndex([{ time: 1 }, { time: 3 }, { time: 5 }], 3), 1)
  assert.equal(findFirstDanmakuIndex([{ time: 1 }, { time: 3 }, { time: 5 }], 2, 1), 0)
})

test('subtitle positions reserve safe edges for glyphs and shadows', () => {
  assert.equal(clampSubtitlePercent(0), 2)
  assert.equal(clampSubtitlePercent(100), 98)
  assert.equal(resolveSubtitlePosition(100, 20), 98)
  assert.equal(resolveSubtitlePosition(0, -20), 2)
})

test('player controls remove the independent volume slider and system-font danmaku glyph', async () => {
  const bar = await read('src/upstream/modules/room/watch-together/PlayerControlBar.tsx')
  assert.doesNotMatch(bar, /usePointerVolumeDrag|volumeTrackRef|volumeOpen|VOLUME_STORAGE_KEY/)
  assert.match(bar, /toggleVideoMute/)
  assert.match(bar, /<Icon name=\{danmakuEnabled \? 'comment_f' : 'comments_disabled_f'\}/)
  assert.doesNotMatch(bar, /fontFamily=.*system-ui/)
})

test('fullscreen player controls keep icons inside fixed-size buttons', async () => {
  const css = await read('src/upstream/modules/room/watch-together/PlayerControlBar.css')
  assert.match(css, /player-controlbar[\s\S]*player-tool[\s\S]*line-height:\s*0/)
  assert.match(css, /player-controlbar[\s\S]*player-tool[\s\S]*\.mx-ic[\s\S]*width:\s*24px/)
  assert.match(css, /player-display-controls[\s\S]*min-width:\s*88px/)
})

test('subtitle and danmaku rendering use frame-rate updates and bounded windows', async () => {
  const overlay = await read('src/upstream/components/VideoPlayer/SubtitleOverlay.tsx')
  const layer = await read('src/upstream/components/DanmakuLayer.tsx')
  const engine = await read('src/upstream/modules/room/watch-together/danmakuEngine.ts')
  assert.match(overlay, /requestAnimationFrame/)
  assert.match(overlay, /resolveSubtitlePosition/)
  assert.match(layer, /requestAnimationFrame/)
  assert.match(layer, /displayArea[\s\S]*setDisplayArea/)
  assert.match(engine, /findFirstDanmakuIndex/)
  assert.doesNotMatch(engine, /Math\.random\(\)/)
})
