import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { transformSync } from 'rolldown/experimental'

const account = {
  address: 'fixture.invalid:8443', resolvedUrl: 'https://fixture.invalid:8443',
  addressMode: 'auto', allowUntrusted: true, loginMode: 'account', username: 'Fixture',
}
const password = 'fixture-password-only-in-vault'

async function loadSavedServers({ failSave = false, failRead = false, failMetadata = false, failRemove = 0 } = {}) {
  const storage = new Map(), vault = new Map(), calls = [], warnings = []
  let clock = 1000
  const context = createContext({
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => {
        if (failMetadata) throw new Error('metadata blocked')
        storage.set(key, value)
      },
    },
    Date: class extends Date { static now() { return ++clock } },
    URL, console: { warn: (...args) => warnings.push(args) },
  })
  const exports = {
    async saveServerPassword(id, secret) {
      calls.push(['save', id])
      if (failSave) throw new Error(password)
      vault.set(id, secret)
    },
    async readServerPassword(id) {
      calls.push(['read', id])
      if (failRead) throw new Error(password)
      return vault.get(id) ?? ''
    },
    async removeServerPassword(id) {
      calls.push(['remove', id, (storage.get('zviewer-mobile-saved-servers') ?? '').includes(id)])
      if (failRemove > 0) { failRemove--; throw new Error(password) }
      vault.delete(id)
    },
  }
  const load = async path => {
    const source = await fs.readFile(new URL(`../src/mobile/${path}`, import.meta.url), 'utf8')
    return new SourceTextModule(transformSync(path, source, { lang: 'ts', target: 'es2022' }).code, { context })
  }
  const [entry, serverUrl] = await Promise.all([load('savedServers.ts'), load('serverUrl.ts')])
  await entry.link(specifier => {
    if (specifier === './serverUrl') return serverUrl
    if (specifier === '../platform/connectionTransport') {
      return new SyntheticModule(['connectionUrl'], function () { this.setExport('connectionUrl', value => value) }, { context })
    }
    assert.equal(specifier, '../platform/credentialVault')
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value)
    }, { context })
  })
  await entry.evaluate()
  return { ...entry.namespace, storage, vault, calls, warnings }
}

test('account candidates deduplicate by normalized URL, login mode and case-sensitive trimmed user', async () => {
  const saved = await loadSavedServers()
  const [first] = await saved.rememberServer(account, password)
  const [updated] = await saved.rememberServer({
    ...account, username: ' Fixture ', address: account.resolvedUrl, addressMode: 'custom', password,
  }, `${password}-updated`)
  assert.match(first.id, /^[A-Za-z0-9-]{8,64}$/)
  assert.equal(updated.id, first.id)
  assert.equal(updated.address, account.resolvedUrl)
  assert.equal(updated.addressMode, 'custom')
  assert.ok(updated.lastUsedAt > first.lastUsedAt)
  assert.equal(updated.hasPassword, true)
  assert.equal(await saved.readSavedPassword(updated), `${password}-updated`)
  const [lowercase, uppercase] = await saved.rememberServer({ ...account, username: 'fixture' }, password)
  assert.notEqual(lowercase.id, uppercase.id)
  assert.equal(uppercase.id, first.id)
  assert.equal(saved.storage.get(saved.SAVED_SERVERS_KEY).includes(password), false)
})

test('guest metadata omits the username and clears any credential under the reused guest ID', async () => {
  const saved = await loadSavedServers()
  const [original] = await saved.rememberServer({ ...account, loginMode: 'guest' })
  saved.vault.set(original.id, password)
  const [guest] = await saved.rememberServer({ ...account, loginMode: 'guest' }, password)
  assert.equal(guest.id, original.id)
  assert.equal(guest.username, '')
  assert.equal(guest.hasPassword, false)
  assert.equal(await saved.readSavedPassword(guest), '')
  assert.equal(saved.vault.has(guest.id), false)
  assert.deepEqual(saved.calls.map(call => call[0]), ['remove', 'remove'])
  assert.equal(saved.storage.get(saved.SAVED_SERVERS_KEY).includes(password), false)
})

test('deletion commits the metadata before removing the native password', async () => {
  const saved = await loadSavedServers()
  const [server] = await saved.rememberServer(account, password)
  assert.equal((await saved.removeSavedServer(server.id)).length, 0)
  assert.deepEqual(saved.calls.at(-1), ['remove', server.id, false])
  assert.equal(saved.vault.has(server.id), false)
})

test('the list retains 20 candidates and removes the least recently used password', async () => {
  const saved = await loadSavedServers()
  const [oldest] = await saved.rememberServer(account, password)
  const [second] = await saved.rememberServer({ ...account, username: 'second' }, password)
  for (let index = 2; index < saved.SAVED_SERVERS_LIMIT; index++) {
    await saved.rememberServer({ ...account, username: `fixture-${index}` }, password)
  }
  await saved.rememberServer(account, password)
  const next = await saved.rememberServer({ ...account, username: 'newest' }, password)
  assert.equal(next.length, 20)
  assert.equal(next[0].username, 'newest')
  assert.equal(next[1].id, oldest.id)
  assert.equal(saved.vault.has(oldest.id), true)
  assert.equal(saved.vault.has(second.id), false)
  assert.deepEqual(saved.calls.at(-1), ['remove', second.id, false])
})

test('vault failures warn without logging credentials and metadata failures clear the new password', async () => {
  const saved = await loadSavedServers({ failSave: true, failRead: true })
  const [server] = await saved.rememberServer(account, password)
  assert.equal(server.hasPassword, false)
  assert.equal(await saved.readSavedPassword(server), '')
  assert.equal(await saved.readSavedPassword({ ...server, hasPassword: true }), '')
  assert.equal(saved.warnings.length, 2)
  assert.equal(JSON.stringify(saved.warnings).includes(password), false)
  assert.equal(saved.storage.get(saved.SAVED_SERVERS_KEY).includes(password), false)

  // 存储不可写时连待清除登记都写不进：直接失败，不先把密码写进原生保险库
  const blocked = await loadSavedServers({ failMetadata: true })
  await assert.rejects(blocked.rememberServer(account, password), /metadata blocked/)
  assert.deepEqual(blocked.calls, [])
  assert.equal(blocked.vault.size, 0)
})

test('invalid metadata is discarded and unexpected fields are never copied to localStorage', async () => {
  const saved = await loadSavedServers()
  saved.storage.set(saved.SAVED_SERVERS_KEY, '{')
  assert.equal(saved.listSavedServers().length, 0)
  const valid = { ...account, id: 'first-valid', hasPassword: false, lastUsedAt: 1 }
  const recent = { ...valid, id: 'recent-valid', username: 'recent', lastUsedAt: 2, password }
  saved.storage.set(saved.SAVED_SERVERS_KEY, JSON.stringify([
    null, valid, { ...valid, id: 'bad.id' }, { ...valid, id: 'bad-mode', addressMode: 'wrong' },
    { ...valid, id: 'bad-date', lastUsedAt: '3' },
    { ...valid, id: 'bad-url-id', resolvedUrl: 'https://user:secret@fixture.invalid' }, recent,
  ]))
  const servers = saved.listSavedServers()
  assert.deepEqual(Array.from(servers, server => server.id), [recent.id, valid.id])
  assert.equal(Object.hasOwn(servers[0], 'password'), false)
  await saved.rememberServer(account)
  assert.equal(saved.storage.get(saved.SAVED_SERVERS_KEY).includes(password), false)
})

test('a failed native removal is recorded by ID and retried on the next start', async () => {
  const saved = await loadSavedServers({ failRemove: 1 })
  const [server] = await saved.rememberServer(account, password)
  assert.equal((await saved.removeSavedServer(server.id)).length, 0)
  assert.equal(saved.vault.has(server.id), true)
  const pending = saved.storage.get(saved.PENDING_CREDENTIAL_REMOVALS_KEY)
  assert.deepEqual(JSON.parse(pending), [server.id])
  assert.equal(pending.includes(password), false)
  await saved.retryPendingCredentialRemovals()
  assert.equal(saved.vault.has(server.id), false)
  assert.deepEqual(JSON.parse(saved.storage.get(saved.PENDING_CREDENTIAL_REMOVALS_KEY)), [])
})

test('retry never removes the password of a candidate that is still saved', async () => {
  const saved = await loadSavedServers()
  const [server] = await saved.rememberServer(account, password)
  saved.storage.set(saved.PENDING_CREDENTIAL_REMOVALS_KEY, JSON.stringify([server.id]))
  await saved.retryPendingCredentialRemovals()
  assert.equal(saved.vault.get(server.id), password)
  assert.deepEqual(JSON.parse(saved.storage.get(saved.PENDING_CREDENTIAL_REMOVALS_KEY)), [])
})

test('a guest candidate whose leftover password failed to clear is cleaned on the next start', async () => {
  const saved = await loadSavedServers()
  const [server] = await saved.rememberServer(account, password)
  saved.storage.set(saved.SAVED_SERVERS_KEY, JSON.stringify([]))
  const failing = await loadSavedServers({ failRemove: 1 })
  failing.vault.set(server.id, password)
  failing.storage.set(failing.SAVED_SERVERS_KEY, JSON.stringify([{ ...server, loginMode: 'guest', username: '', hasPassword: false }]))
  await failing.rememberServer({ ...account, loginMode: 'guest', username: '' })
  assert.equal(failing.vault.has(server.id), true)
  assert.deepEqual(JSON.parse(failing.storage.get(failing.PENDING_CREDENTIAL_REMOVALS_KEY)), [server.id])
  await failing.retryPendingCredentialRemovals()
  assert.equal(failing.vault.has(server.id), false)
})

test('a new password whose metadata commit fails stays registered when its rollback also fails', async () => {
  const saved = await loadSavedServers({ failRemove: 1 })
  let writes = 0
  const setItem = saved.storage.set.bind(saved.storage)
  saved.storage.set = (key, value) => {
    if (key === saved.SAVED_SERVERS_KEY && ++writes === 1) throw new Error('quota')
    return setItem(key, value)
  }
  await assert.rejects(saved.rememberServer(account, password), /quota/)
  const [id] = [...saved.vault.keys()]
  assert.ok(id, 'the password was written before the failed commit')
  assert.deepEqual(JSON.parse(saved.storage.get(saved.PENDING_CREDENTIAL_REMOVALS_KEY)), [id])
  await saved.retryPendingCredentialRemovals()
  assert.equal(saved.vault.size, 0)
})

test('a successful save leaves no pending removal for the kept password', async () => {
  const saved = await loadSavedServers()
  const [server] = await saved.rememberServer(account, password)
  assert.deepEqual(JSON.parse(saved.storage.get(saved.PENDING_CREDENTIAL_REMOVALS_KEY) ?? '[]'), [])
  assert.equal(saved.vault.get(server.id), password)
})

