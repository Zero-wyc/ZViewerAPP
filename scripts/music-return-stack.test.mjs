import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'

/** 真实的 store 源码 + 最小的 zustand 替身；scroller 模拟内容区的滚动位置 */
async function loadStore() {
  const scroller = { scrollTop: 0 }
  const context = createContext({
    localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout,
    document: { querySelector: () => scroller },
  })
  const create = init => {
    let state
    const get = () => state
    const set = next => { state = { ...state, ...(typeof next === 'function' ? next(state) : next) } }
    state = init(set, get)
    return Object.assign(selector => selector(state), { getState: get, setState: set })
  }
  const source = await readFile(new URL('../src/upstream/modules/music/store.ts', import.meta.url), 'utf8')
  const module = new SourceTextModule(stripTypeScriptTypes(source), { context })
  await module.link(name => {
    const exports = name === 'zustand' ? { create }
      : name === './utils/neteaseImage' ? { musicCoverUrl: v => v, portableMusicCoverUrl: v => v }
      : { normalizeDefaultSourcePage: v => v, useMusicSettingsStore: { getState: () => ({ defaultSourcePage: 'netease' }) } }
    return new SyntheticModule(Object.keys(exports), function () { for (const [k, v] of Object.entries(exports)) this.setExport(k, v) }, { context })
  })
  await module.evaluate()
  const store = module.namespace.useMusicStore
  /** 我的音乐页的行为：消费打开目标，并上报当前详情 */
  const settle = () => {
    const { page, pendingMyDetail: target } = store.getState()
    if (page !== 'mymusic' || !target) return
    store.getState().clearPendingMyDetail()
    store.getState().setMyDetail(target === 'list' ? null : target)
  }
  return { store, scroller, settle, s: () => store.getState() }
}
const plain = value => JSON.parse(JSON.stringify(value))
const daily = { kind: 'rec', id: 0, name: '每日推荐歌曲' }

test('首页点进每日推荐，返回时回到首页原来的位置，而不是歌单列表', async () => {
  const { s, scroller, settle } = await loadStore()
  s().setPage('home'); scroller.scrollTop = 360
  s().openMyDetail(daily); settle()
  assert.equal(s().page, 'mymusic'); assert.deepEqual(plain(s().myDetail), daily)
  assert.equal(s().goBack(), true)
  assert.equal(s().page, 'home'); assert.equal(s().returnScroll, 360)
  assert.equal(s().goBack(), false)
})

test('连续打开详情时逐级返回；重复打开同一详情不重复记录', async () => {
  const { s, settle } = await loadStore()
  const playlist = { kind: 'playlist', id: 1, name: '歌单' }, album = { kind: 'album', id: 2, name: '专辑' }
  s().setPage('home'); s().openMyDetail(playlist); settle()
  s().openMyDetail(album); settle(); s().openMyDetail(album); settle()
  assert.equal(s().returnStack.length, 2)
  s().goBack(); settle(); assert.deepEqual(plain(s().myDetail), playlist)
  s().goBack(); settle(); assert.equal(s().page, 'home')
})

test('从歌单列表进设置或搜索，返回时仍是列表，并恢复上次搜索词', async () => {
  const { s, settle } = await loadStore()
  s().setPage('mymusic'); s().setMyDetail(null)
  s().pushPage('settings'); s().pushPage('settings'); s().goBack()
  assert.equal(s().pendingMyDetail, 'list'); settle(); assert.equal(s().myDetail, null)
  s().setSearchKeywords('夜曲'); s().pushPage('search'); s().openMyDetail({ kind: 'album', id: 3, name: '专辑' }); s().setSearchKeywords('别的')
  s().goBack(); assert.equal(s().page, 'search'); assert.equal(s().searchKeywords, '夜曲')
})

test('从菜单直接切换分区或离开房间后，返回记录作废', async () => {
  const { s } = await loadStore()
  s().setPage('home'); s().pushPage('settings'); s().setPage('fm')
  assert.equal(s().goBack(), false)
  s().pushPage('settings'); s().reset()
  assert.equal(s().returnStack.length, 0)
})
