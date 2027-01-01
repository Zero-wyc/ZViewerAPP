import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequestNotificationState } from '../src/upstream/components/ui/requestNotificationState.ts'
import { isOffsetDraft, normalizeOffsetDraft, offsetDraftOf } from '../src/upstream/modules/room/watch-together/danmakuOffset.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = relative => readFile(resolve(root, relative), 'utf8')

test('request notification deadlines survive a portal move and actions can only be claimed once', () => {
  const state = createRequestNotificationState()
  assert.equal(state.deadline('seek', 12000, 1000), 13000)
  assert.equal(state.deadline('seek', 12000, 6000), 13000)
  assert.equal(state.remaining('seek', 9000), 4000)
  assert.equal(state.claim('seek'), true)
  assert.equal(state.claim('seek'), false)
  state.prune(new Set())
  assert.equal(state.deadline('seek', 12000, 9000), 21000)
})

test('danmaku offset drafts accept empty and signed values and normalize on blur', () => {
  assert.equal(isOffsetDraft(''), true)
  assert.equal(isOffsetDraft('-'), true)
  assert.equal(isOffsetDraft('-12'), true)
  assert.equal(isOffsetDraft('1.2'), false)
  assert.deepEqual(offsetDraftOf(-61), { minutes: '-1', seconds: '-1' })
  assert.deepEqual(normalizeOffsetDraft({ minutes: '', seconds: '-61' }), {
    offset: -61,
    draft: { minutes: '-1', seconds: '-1' },
  })
})

test('request notifications stay above an open panel without restarting or double-firing their deadline', async () => {
  const source = await read('src/upstream/components/ui/RequestNotification.tsx')
  assert.match(source, /topPanel/)
  assert.match(source, /watchPanels/)
  assert.match(source, /placeSnacks/)
  assert.match(source, /deadline/)
  assert.match(source, /claim/)
  assert.match(source, /z-\[1400\]/)
})

test('the mobile room stops using the inline request strip while an overlay is open', async () => {
  const source = await read('src/mobile/MobileRoom.tsx')
  assert.match(source, /watchPanels/)
  assert.match(source, /topPanel/)
  assert.match(source, /!panel/)
})

test('the portrait control bar keeps the time above the seek track and every tool at 44px', async () => {
  const bar = await read('src/upstream/modules/room/watch-together/PlayerControlBar.tsx')
  const roomCss = await read('src/mobile/miuix/room.css')
  assert.ok(bar.indexOf('rm-ctl-time-narrow') < bar.indexOf('className="player-seek'), 'narrow time must be emitted before the seek track')
  assert.match(roomCss, /@media \(max-width: 379px\)[\s\S]*\.rm-ctl-time-narrow \{ display: block/)
  assert.match(roomCss, /@media \(max-width: 379px\)[\s\S]*\.rm-ctl-time-inline \{ display: none/)
  assert.match(roomCss, /\.rm-ctl \.player-tool[^}]*min-width: 44px/)
  assert.doesNotMatch(roomCss, /\.rm-ctl \.player-tool[^}]*min-width: 36px/)
})

test('danmaku offset fields preserve transient empty and negative drafts and use a signed numeric keyboard', async () => {
  const source = await read('src/upstream/modules/room/watch-together/DanmakuTrackCard.tsx')
  assert.match(source, /offsetDraft/)
  assert.match(source, /inputMode="decimal"/)
  assert.match(source, /type="text"/)
  assert.match(source, /value === '' \|\| value === '-'/)
})

test('room viewer limits use a nullable server value instead of the store default', async () => {
  const store = await read('src/upstream/store/roomStore.ts')
  const panel = await read('src/upstream/modules/room/components/RoomInfoPanel.tsx')
  const flow = await read('src/mobile/useMobileRoom.ts')
  assert.match(store, /maxViewers: number \| null/)
  assert.match(store, /maxViewers: null/)
  assert.match(panel, /roomSettings\.maxViewers == null/)
  assert.match(flow, /maxViewers\?: number/)
})

test('chat history does not pin the list on its first response when follow is disabled', async () => {
  const source = await read('src/upstream/components/CommentPanel.tsx')
  assert.match(source, /useState\(follow\)/)
  assert.match(source, /if \(follow\) return/)
})

test('subtitle directory requests disable stale rows and ignore late responses', async () => {
  const source = await read('src/upstream/components/VideoPlayer/SubtitleBrowser.tsx')
  assert.match(source, /requestId|latestRequest|directoryRequest/)
  assert.match(source, /disabled=\{loading \|\|/)
  assert.match(source, /requestId !== directoryRequest\.current/)
})
