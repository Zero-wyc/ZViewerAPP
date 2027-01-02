import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = relative => readFile(resolve(root, relative), 'utf8')

test('watch-together volume control is a mute toggle without a volume slider overlay', async () => {
  const player = await source('src/upstream/modules/room/watch-together/PlayerControlBar.tsx')
  assert.doesNotMatch(player, /usePointerVolumeDrag/)
  assert.doesNotMatch(player, /volumeTrackRef|volumeContainerRef|volumeOpen|handleVolumePointer/)
  assert.match(player, /const toggleMute\s*=\s*useCallback/)
})

test('mobile UI and danmaku use the packaged project font without phone-font fallbacks', async () => {
  const tokens = await source('src/mobile/miuix/tokens.css')
  const store = await source('src/upstream/store/danmakuStore.ts')
  const player = await source('src/upstream/modules/room/watch-together/PlayerControlBar.tsx')
  assert.match(tokens, /--mx-font:\s*var\(--zv-font-family\)/)
  const defaultFont = store.match(/export const DANMAKU_FONT_FAMILY\s*=\s*['"]([^'"]*)['"]/)?.[1] ?? ''
  assert.match(defaultFont, /HarmonyOS Sans/)
  assert.doesNotMatch(defaultFont, /system-ui|-apple-system|PingFang|Microsoft YaHei|Noto Sans|sans-serif/)
  assert.doesNotMatch(player, /system-ui|-apple-system|PingFang|Microsoft YaHei|Noto Sans|sans-serif/)
})

test('subtitle and danmaku rendering expose project-font and adaptive-density paths', async () => {
  const overlay = await source('src/upstream/components/VideoPlayer/SubtitleOverlay.tsx')
  const engine = await source('src/upstream/modules/room/watch-together/danmakuEngine.ts')
  assert.match(overlay, /var\(--md-sys-font-family\)|PROJECT_FONT|DEFAULT_.*FONT/)
  assert.match(engine, /this\.lanes\.admit\(/)
  assert.match(engine, /danmakuGapRatio\(this\.displayArea\)/)
  assert.doesNotMatch(engine, /Math\.random\(\)/)
})

test('room and screen-share status icons keep their semantic Miuix shapes', async () => {
  const room = await source('src/mobile/MobileRoom.tsx')
  const screenShare = await source('src/mobile/MobileScreenShareHost.tsx')
  const voice = await source('src/upstream/modules/voice-chat/components/VoiceChatPanel.tsx')
  assert.match(room, /voiceMicEnabled \? 'mic_f' : 'mic_off_f'/)
  assert.match(room, /icon="group_f" label="房间设置"/)
  assert.match(screenShare, /snapshot\.state === 'requesting-permission' \? 'shield_lock_f'/)
  assert.match(voice, /onMicStateChange\?\.\(joined && micEnabled\)/)
})

test('the song card always offers play mode and queue, and hides a volume slider that cannot work', async () => {
  const card = await source('src/upstream/modules/music/components/PlayerCardFace.tsx')
  const row = card.slice(card.indexOf('music-player-transport-row'), card.indexOf('music-player-volume'))
  assert.match(row, /music-player-mode/)
  assert.match(row, /music-player-queue/)
  assert.doesNotMatch(row, /\(isPortraitMobile \|\| isLandscapeShort\) &&/)
  assert.match(card, /!isPortraitMobile && supportsMediaElementVolume\(\) &&/)
})
