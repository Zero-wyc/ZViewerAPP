// 服务端 v5.4.4 / v5.4.5 对齐：直播首帧起播兜底、恢复进度等可 seek 再写、
// 房主刷新按原播放意图续播、hls.js 直播/点播缓冲分离、liveDirect 往返。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { restoreStateSnapshot } from '../src/upstream/modules/sync-playback/services/state-merge.ts'

const root = new URL('../', import.meta.url)
const text = path => readFile(new URL(path, root), 'utf8')

const base = {
  sourceUrl: 'https://usher.invalid/live.m3u8', sourceType: 'twitch', isPlaying: true,
  currentTime: 0, playbackRate: 1, duration: 0, isLive: true, liveDirect: true,
}

test('旧服务端省略 liveDirect 时同一源沿用原线路，不被判成换源', () => {
  const { liveDirect: _omitted, ...wire } = base
  assert.equal(restoreStateSnapshot(base, wire).liveDirect, true)
  // 显式 false 仍然生效（房主切到中转）
  assert.equal(restoreStateSnapshot(base, { ...wire, liveDirect: false }).liveDirect, false)
  // 换了源就不能继承上一影片的线路
  assert.equal(restoreStateSnapshot(base, { ...wire, sourceUrl: 'https://usher.invalid/other.m3u8' }).liveDirect, undefined)
})

test('观众端直播起播走兜底，非直播恢复进度等可 seek 再写', async () => {
  const viewer = await text('src/upstream/modules/sync-playback/hooks/useViewerStateSync.ts')
  assert.match(viewer, /import \{ ensureLivePlaying \} from '\.\.\/live-start'/)
  assert.equal((viewer.match(/if \(state\.isLive === true\) ensureLivePlaying\(/g) ?? []).length, 2)
  assert.match(viewer, /await seekToResumeTime\(currentVideo, state\.currentTime\)/)
  const heartbeat = await text('src/upstream/modules/playback-memory/hooks/useServerHeartbeat.ts')
  assert.match(heartbeat, /if \(state\.isLive === true\) ensureLivePlaying\(video\)/)
})

test('房主刷新恢复按原播放意图续播，并只在落地后标记已恢复', async () => {
  const source = await text('src/upstream/modules/room/watch-together/useWatchTogether.ts')
  assert.match(source, /const recoveryWantsPlay = isRecovery && recovery!\.isPlaying !== false/)
  assert.match(source, /isPlaying: isRecovery \? recoveryWantsPlay : resumePlaying/)
  assert.match(source, /seeked = await seekToResumeTime\(video, recoveryTime\)/)
  assert.doesNotMatch(source, /if \(isRecovery\) \{\s*appliedPlaybackRef\.current = true\s*\}/)
  assert.match(source, /if \(isRecovery\) appliedPlaybackRef\.current = true/)
  assert.doesNotMatch(source, /const shouldPlay = !isRecovery &&/)
})

test('hls.js 直播贴边缘起播，点播保留内存上限与恢复起点', async () => {
  const source = await text('src/upstream/modules/player/engines/hls-engine.ts')
  assert.match(source, /new Hls\(buildHlsConfig\(source\.isLive === true,/)
  assert.match(source, /startPosition: isLive \? -1 : opts\.startPosition/)
  assert.match(source, /liveSyncDurationCount: 2/)
  assert.match(source, /liveMaxLatencyDurationCount: 6/)
  assert.match(source, /startFragPrefetch: true/)
  assert.match(source, /maxMaxBufferLength: 120,\s*backBufferLength: 90/)
})
