import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const read = relative => readFile(resolve(root, relative), 'utf8')

const targetFiles = [
  'src/mobile/MobileScreenShareHost.tsx',
  'src/mobile/ScreenShareDiagnostics.tsx',
  'src/mobile/MobileRoom.tsx',
  'src/upstream/modules/screen-sharing/components/WebrtcWatchPage.tsx',
  'src/upstream/modules/screen-sharing/components/WatchControlsBar.tsx',
  'src/upstream/modules/voice-chat/components/VoiceChatPanel.tsx',
  'src/upstream/modules/room/watch-together/PlayerControlBar.tsx',
]

test('batch 6 direct entries use Miuix icons instead of lucide-react', async () => {
  const sources = await Promise.all(targetFiles.map(read))
  for (const source of sources) {
    assert.doesNotMatch(source, /from ['"]lucide-react['"]/, 'direct batch 6 entry still imports lucide-react')
    assert.match(source, /miuix\/ui/, 'direct batch 6 entry is missing the Miuix UI import')
  }
})

test('batch 6 surfaces use the Miuix card and control vocabulary', async () => {
  const host = await read('src/mobile/MobileScreenShareHost.tsx')
  const diagnostics = await read('src/mobile/ScreenShareDiagnostics.tsx')
  const voice = await read('src/upstream/modules/voice-chat/components/VoiceChatPanel.tsx')
  const viewer = await read('src/upstream/modules/screen-sharing/components/WatchControlsBar.tsx')
  assert.match(host, /<Card[\s\S]*<SwitchRow/, 'screen-share host did not move into Miuix cards and rows')
  assert.match(diagnostics, /<Card|className="mx-card/, 'screen-share diagnostics did not move into a Miuix card')
  assert.match(voice, /<Card[\s\S]*<SliderRow/, 'voice panel did not move into Miuix cards and sliders')
  assert.match(viewer, /<Card[\s\S]*<IconBtn/, 'screen-share viewer controls did not move into Miuix controls')
})

test('portrait PlayerControlBar contract remains while landscape controls are migrated', async () => {
  const source = await read('src/upstream/modules/room/watch-together/PlayerControlBar.tsx')
  assert.match(source, /data-landscape=\{landscape\}/)
  assert.match(source, /className="rm-ctl-row"/)
  assert.match(source, /<Icon name=\{isPlaying \? 'pause_f' : 'play_arrow_f'\}/)
  assert.match(source, /landscape[\s\S]*<Icon name=/)
  assert.doesNotMatch(source, /<\/(?:Play|Pause|Volume2|Volume1|VolumeX|Settings|RotateCcw|RotateCw|Check|MessageSquare)>/)
})

test('room tablet layout has a dedicated two-pane rule', async () => {
  const css = await read('src/mobile/miuix/room.css')
  assert.match(css, /@media[^}]*min-width:\s*720px[\s\S]*\.mobile-watch-layout[\s\S]*grid-template-columns/)
  assert.match(css, /data-room-layout|mobile-room-tablet|mobile-watch-layout/)
})

test('the old environment switch is gone while compatibility exports remain', async () => {
  const flag = await read('src/mobile/miuix/flag.ts')
  assert.doesNotMatch(flag, /VITE_ZVIEWER_UI/)
  assert.match(flag, /export const MIUIX_UI/)
  assert.match(await read('src/mobile/ClassicHome.tsx'), /export function ClassicHome/)
})

test('notices cover the Material Symbols set that replaced lucide-react', async () => {
  for (const file of ['THIRD-PARTY-NOTICES.md', 'public/licenses/THIRD-PARTY-NOTICES.md']) {
    const notices = await read(file)
    assert.match(notices, /Material Symbols Rounded/)
    assert.match(notices, /miuix\/lucide\.tsx/)
    assert.match(notices, /Source Han Sans CN Bold/)
  }
})

test('screen-share and voice state-machine entry contracts remain intact', async () => {
  const host = await read('src/mobile/MobileScreenShareHost.tsx')
  const viewer = await read('src/upstream/modules/screen-sharing/components/WebrtcWatchPage.tsx')
  const voice = await read('src/upstream/modules/voice-chat/components/VoiceChatPanel.tsx')
  assert.match(host, /createScreenShareSession/)
  assert.match(host, /ROOM_MEDIA_TEARDOWN_EVENT/)
  assert.match(host, /controller\?\.(?:start|pause|stop)/)
  assert.match(viewer, /<WatchControlsBar/)
  assert.match(viewer, /onTogglePiP=\{handleTogglePictureInPicture\}/)
  assert.match(voice, /useVoiceChat/)
  assert.match(voice, /onConnectionChange\?\.\(joined\)/)
})
