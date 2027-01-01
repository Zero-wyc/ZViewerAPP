import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { nextMusicChatUnread, formatMusicChatUnread } from '../src/upstream/modules/music/utils/chatUnread.ts'

const root = new URL('../src/upstream/modules/music/', import.meta.url)

async function source(name) {
  return readFile(new URL(name, root), 'utf8')
}

test('一起听壳接入全部正式页面与 Miuix 聊天入口', async () => {
  const shell = await source('components/MusicAppShell.tsx')
  const nav = await source('components/MusicTopNav.tsx')
  const dock = await source('components/MusicSideDock.tsx')
  const player = await source('components/ListenTogetherPanel.tsx')

  const pageRoots = {
    MusicHomePage: 'home',
    MusicSearchPage: 'search',
    MusicFmPage: 'fm',
    MusicMyPage: 'mymusic',
    MusicCloudPage: 'cloud',
    MusicBilibiliPage: 'bilibili',
    MusicSettingsPage: 'settings',
  }
  for (const [page, rootName] of Object.entries(pageRoots)) {
    assert.match(shell, new RegExp(`<${page}\\b`), `${page} must remain reachable from MusicAppShell`)
    const pageSource = await source(`pages/${page}.tsx`)
    assert.match(pageSource, new RegExp(`data-miuix-music-page="${rootName}"`), `${page} must expose its Miuix page root`)
  }
  assert.match(nav, /aria-label="打开房间聊天"/)
  assert.match(nav, /data-chat-button/)
  assert.match(shell, /chatUnread/)
  assert.match(shell, /onNewComment/)
  assert.match(dock, /data-miuix-chat-sheet/)
  assert.match(dock, /onNewComment/)
  assert.match(player, /onToggleRoomChat/)
})

test('聊天未读只累计他人消息，打开聊天清零并显示 99+', () => {
  assert.equal(nextMusicChatUnread(0, 'alice', 'bob', false), 1)
  assert.equal(nextMusicChatUnread(4, 'bob', 'bob', false), 4)
  assert.equal(nextMusicChatUnread(7, 'alice', 'bob', true), 0)
  assert.equal(nextMusicChatUnread(99, 'alice', 'bob', false), 100)
  assert.equal(formatMusicChatUnread(0), undefined)
  assert.equal(formatMusicChatUnread(1), '1')
  assert.equal(formatMusicChatUnread(100), '99+')
})

test('音乐设置保留 19 项契约并按 Miuix 分组显示', async () => {
  const page = await source('pages/MusicSettingsPage.tsx')
  const contract = JSON.parse(await readFile(new URL('./fixtures/music-settings-contract.json', import.meta.url)))
  const rows = [...page.matchAll(/<SettingOption name="([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(rows, contract.rows)
  assert.match(page, /className="music-settings-group-title"/)
  assert.match(page, /音质/)
  assert.match(page, /画面与歌词/)
  assert.match(page, /启动与搜索/)
  assert.match(page, /歌词字号/)
})

test('网易云分区菜单不会被导航栏裁掉', async () => {
  const css = (await source('music-ui.css')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]*\.music-nav-tabs[^{}]*)\{([^}]*)\}/g)]
  assert.ok(rules.length > 0)
  for (const [, selector, body] of rules) assert.doesNotMatch(body, /overflow(?:-x|-y)?\s*:\s*(?:auto|hidden|scroll|clip)/, selector.trim())
})

test('一起听的每一种弹层都登记到统一返回栈', async () => {
  const layers = ['components/MusicSheet.tsx', 'components/CloudModal.tsx', 'components/MusicCookieModal.tsx', 'components/MusicVideoModal.tsx',
    'components/MusicQrLoginModal.tsx', 'components/BreakingNewsModal.tsx', 'components/MusicTopNav.tsx', 'components/MusicAppShell.tsx',
    'pages/MusicFmPage.tsx', 'pages/MusicDailyPage.tsx', 'pages/MusicMyPage.tsx', 'pages/MusicSettingsPage.tsx']
  for (const file of layers) assert.match(await source(file), /useOverlayBack\(/, `${file} 打开时按返回键会直接弹出离开房间`)
  assert.match(await source('hooks/useOverlayBack.ts'), /registerOverlayBack/)
})

test('网易云各页不再有网页端的英文装饰标题，切换分区时从顶部开始', async () => {
  for (const page of ['MusicHomePage', 'MusicFmPage', 'MusicDailyPage', 'MusicCloudPage', 'MusicMyPage', 'MusicSearchPage']) {
    const code = (await source(`pages/${page}.tsx`)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    assert.doesNotMatch(code, /BREAKING NEWS|PERSONAL FM|DAILY RECOMMEND|CLOUD DISK|titleEN|>\s*NONE\s*</, page)
  }
  assert.match(await source('components/MusicAppShell.tsx'), /key=\{`\$\{serviceRevision\}-\$\{page\}`\}/)
})
