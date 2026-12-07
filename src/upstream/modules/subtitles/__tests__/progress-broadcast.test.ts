import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import {
  PROGRESS_BROADCAST_FIRST_MS,
  PROGRESS_BROADCAST_MAX_MS,
  PROGRESS_BROADCAST_MIN_MS,
  createProgressBroadcaster,
  progressBroadcastInterval,
} from '../sync-payload.ts'

test('interval grows with cue count and stays within 15s-60s', () => {
  assert.equal(progressBroadcastInterval(0), PROGRESS_BROADCAST_MIN_MS)
  assert.equal(progressBroadcastInterval(10), PROGRESS_BROADCAST_MIN_MS)
  assert.equal(progressBroadcastInterval(600), 30_000)
  assert.equal(progressBroadcastInterval(5000), PROGRESS_BROADCAST_MAX_MS)
  assert.equal(progressBroadcastInterval(-5), PROGRESS_BROADCAST_MIN_MS)
})

test('first chunk is broadcast quickly, later chunks are throttled with a trailing send', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    let sent = 0
    const b = createProgressBroadcaster(() => sent++, { now: () => Date.now() })
    b.notify(5)
    assert.equal(sent, 0)
    mock.timers.tick(PROGRESS_BROADCAST_FIRST_MS)
    assert.equal(sent, 1, 'first snapshot after the short delay')

    // 窗口内连续多批只排一个定时器
    b.notify(10)
    b.notify(20)
    mock.timers.tick(PROGRESS_BROADCAST_MIN_MS - 1)
    assert.equal(sent, 1)
    mock.timers.tick(1)
    assert.equal(sent, 2, 'trailing snapshot at the end of the window')

    // 窗口外没有新 cues 就不发
    mock.timers.tick(PROGRESS_BROADCAST_MAX_MS * 2)
    assert.equal(sent, 2)

    // 长时间无数据后再来一批：距上次已超过间隔，立即发
    b.notify(30)
    mock.timers.tick(0)
    assert.equal(sent, 3)
  } finally {
    mock.timers.reset()
  }
})

test('cancel drops the pending snapshot and ignores later notifications', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    let sent = 0
    const b = createProgressBroadcaster(() => sent++, { now: () => Date.now() })
    b.notify(1)
    b.cancel()
    mock.timers.tick(PROGRESS_BROADCAST_MAX_MS)
    b.notify(2)
    mock.timers.tick(PROGRESS_BROADCAST_MAX_MS)
    assert.equal(sent, 0)
  } finally {
    mock.timers.reset()
  }
})
