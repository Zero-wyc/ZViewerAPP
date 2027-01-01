import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { toggleVideoMute } from '../src/upstream/modules/room/watch-together/playerControlLogic.ts'
import {
  DanmakuLanes,
  danmakuGapRatio,
  findFirstDanmakuIndex,
  shouldRenderDanmaku,
} from '../src/upstream/modules/room/watch-together/danmakuPolicy.ts'
import {
  clampSubtitlePercent,
  layoutCues,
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
  // 手势拖到 0 后点图标，要能重新听到声音
  const silent = { muted: true, volume: 0 }
  toggleVideoMute(silent)
  assert.deepEqual(silent, { muted: false, volume: 1 })
})

/** 每秒 rate 条、宽 100px 的滚动弹幕灌 60 秒，返回显示条数和同屏最多条数 */
function flood(displayArea, rate, width = 393, pictureHeight = 221) {
  const lanes = new DanmakuLanes()
  const duration = width / 144
  lanes.configure({ width, height: Math.floor(pictureHeight * displayArea), lineHeight: 18, duration })
  const shown = []
  for (let i = 0; i < 60 * rate; i += 1) if (lanes.admit('scroll', i / rate, 100 + danmakuGapRatio(displayArea) * width)) shown.push(i / rate)
  return { shown: shown.length, peak: Math.max(...shown.map(time => shown.filter(other => other <= time && time - other < duration).length)) }
}

test('danmaku lanes never overlap and thin out as the display area shrinks', () => {
  const [full, half, quarter] = [1, 0.5, 0.25].map(area => flood(area, 30))
  assert.ok(full.peak > half.peak && half.peak > quarter.peak, JSON.stringify({ full, half, quarter }))
  assert.ok(quarter.peak <= 7, `25% 区域同屏 ${quarter.peak} 条`)
  // 每行的密度也要下降，不只是行数变少
  assert.ok(quarter.shown / 3 < full.shown / 12 * 0.75)
  // 弹幕本来就少时一条都不丢
  assert.equal(flood(0.25, 1).shown, 60)
})

test('danmaku lanes handle fixed comments, large text, catch-up, seek and resize', () => {
  const lanes = new DanmakuLanes()
  lanes.configure({ width: 400, height: 81, lineHeight: 20, duration: 4 })
  assert.deepEqual([lanes.count('scroll'), lanes.count('top')], [4, 2])
  assert.deepEqual([0, 0, 0].map(time => lanes.admit('top', time, 50)), [true, true, false])
  assert.equal(lanes.admit('top', 4, 50), true)
  assert.equal(lanes.admit('scroll', 0, 50, 60), true, '大字号占三行')
  assert.deepEqual([0, 0].map(time => lanes.admit('scroll', time, 50)), [true, false])
  lanes.reset()
  for (let i = 0; i < 4; i += 1) lanes.admit('scroll', 0, 20)
  assert.equal(lanes.admit('scroll', 1, 1000), false, '更长更快的弹幕不能追上前一条')
  assert.equal(lanes.admit('scroll', 3.2, 1000), true)
  lanes.configure({ width: 800, height: 81, lineHeight: 20, duration: 5 })
  assert.equal(lanes.admit('scroll', 0, 50), true, '旋转屏幕后重新排')
  lanes.configure({ width: 0, height: 0, lineHeight: 20, duration: 0 })
  assert.equal(lanes.admit('scroll', 0, 50), false)
})

test('the user density setting samples deterministically', () => {
  assert.equal(shouldRenderDanmaku('track', 'item', 1), true)
  assert.equal(shouldRenderDanmaku('track', 'item', 0), false)
  assert.equal(shouldRenderDanmaku('track', 'item', 0.5), shouldRenderDanmaku('track', 'item', 0.5))
  assert.equal(findFirstDanmakuIndex([{ time: 1 }, { time: 3 }, { time: 5 }], 3), 1)
  assert.equal(findFirstDanmakuIndex([{ time: 1 }, { time: 3 }, { time: 5 }], 2, 1), 0)
})

test('simultaneous subtitles never overlap, including three cues and two-line cues', () => {
  const boxes = (cues, lineHeight = 7) => layoutCues(cues, lineHeight).map(cue => {
    const height = (cue.text.split(/<br>|\n/).length) * lineHeight
    return cue.bottomAligned ? [cue.resolvedLine - height, cue.resolvedLine] : [cue.resolvedLine, cue.resolvedLine + height]
  })
  for (const cues of [
    [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
    [{ text: 'a<br>b', line: 95 }, { text: 'c', line: 90 }, { text: 'd\ne', line: 88 }],
    [{ text: 'a', line: 5 }, { text: 'b', line: 5 }, { text: 'c<br>d', line: 8 }],
  ]) {
    const placed = boxes(cues)
    placed.forEach(([top, bottom], i) => placed.slice(i + 1).forEach(([otherTop, otherBottom]) =>
      assert.ok(top >= otherBottom - 0.01 || bottom <= otherTop + 0.01, JSON.stringify(placed))))
  }
  assert.equal(layoutCues([{ text: 'a', line: 90 }], 7)[0].resolvedLine, 90)
})

test('text outlines stay outside the glyphs', async () => {
  for (const file of ['src/upstream/components/VideoPlayer/SubtitleOverlay.tsx', 'src/upstream/modules/room/watch-together/danmakuEngine.ts']) {
    const source = await read(file)
    assert.doesNotMatch(source, /webkitTextStroke/i, file)
    assert.match(source, /outlineShadow\(/, file)
  }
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
  assert.match(bar, /<Icon name=\{danmakuEnabled \? 'danmaku_f' : 'danmaku_off_f'\}/)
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
  assert.match(engine, /willChange: 'transform'/)
  assert.match(engine, /pruneEmittedComments\(\)/)
  assert.doesNotMatch(engine, /Math\.random\(\)/)
})
