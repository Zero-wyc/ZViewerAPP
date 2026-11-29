import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import { parse } from '@babel/parser'
import { transformSync } from 'rolldown/experimental'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'

const candidate = {
  id: 'fixture-candidate', address: 'https://fixture.invalid:8443/', resolvedUrl: 'https://fixture.invalid:8443',
  addressMode: 'custom', allowUntrusted: true, loginMode: 'account', username: 'fixture',
  hasPassword: true, lastUsedAt: 1,
}
const fixtureUser = { id: 1, username: 'fixture', role: 'user' }

// Exercise the shared App handlers with a small hook host and isolated transport.
async function appHost(storedSession, options = {}) {
  const storage = new Map(storedSession ? [['zviewer-mobile-session', JSON.stringify(storedSession)]] : [])
  const states = []; let cursor = 0; let user = null; let tokens = ''; let calls = 0
  const effects = []
  const checked = [], applied = [], remembered = [], removed = [], logins = [], redirects = []
  let saved = options.saved ?? []
  const auth = Object.assign(() => user, { getState: () => ({
    login: value => { user = value }, logout: () => { user = null }, markAuthResolved() {},
  }) })
  const node = (type, props) => ({ type, props: props || {} })
  const mocks = {
    useEffect: fn => { effects.push(fn) },
    useMemo: fn => holder(fn),
    useRef: value => holder(() => ({ current: value })),
    useState: initial => { const index = cursor; const value = holder(() => typeof initial === 'function' ? initial() : initial); return [value, next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    lazy: () => 'Lazy', Suspense: 'Suspense', jsx: node, jsxs: node, Fragment: 'Fragment',
    useLocation: () => ({ pathname: '/' }), useNavigate: () => () => {},
    useAuthStore: auth, useSocket: () => ({ socket: null, connected: false }),
    useSystemSettingsStore: { getState: () => ({ invalidate() {}, fetchSettings() {} }) },
    readServerPolicy: options.policy ?? (() => false), normalizeServerUrl: value => value,
    selectServer: async (...args) => { checked.push(args.slice(0, 3)); return options.resolvedUrl ?? args[0] },
    applyServerPolicy: async (...args) => { applied.push(args); await options.apply?.(...args) },
    connectionUrl: options.connectionUrl ?? (value => value),
    listSavedServers: () => saved,
    rememberServer: (entry, password) => { remembered.push([entry, password]); return options.remember?.(entry, password) ?? Promise.resolve(saved) },
    readSavedPassword: entry => options.readPassword?.(entry) ?? Promise.resolve('fixture-password'),
    removeSavedServer: async id => { removed.push(id); return (saved = saved.filter(entry => entry.id !== id)) },
    getAccessToken: () => tokens, getRefreshToken: () => 'fixture-refresh',
    saveAuthTokens: value => { tokens = value }, clearAuthTokens: () => { tokens = '' },
    isGlobalAppearanceRuntime: () => false, useScreenShareCapabilities: () => ({}),
    apiFetch: async url => Response.json(url.endsWith('/api/rooms') ? { success: true, rooms: [] } : { success: true, user: fixtureUser }),
  }
  function holder(initial) {
    const index = cursor++
    if (!(index in states)) states[index] = initial()
    return states[index]
  }
  const context = createContext({
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    fetch: async (url, init) => {
      calls++
      logins.push([url, JSON.parse(init.body)])
      redirects.push(init.redirect)
      return options.login?.() ?? Response.json({ success: true, user: fixtureUser, accessToken: 'fixture-token', refreshToken: 'fixture-refresh' })
    },
    Headers, Response, AbortController, AbortSignal, URL, TypeError, console,
  })
  const source = await fs.readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const imports = new Map([['react/jsx-runtime', ['jsx', 'jsxs', 'Fragment']]])
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
  for (const statement of ast.program.body) {
    if (statement.type !== 'ImportDeclaration') continue
    const names = statement.specifiers.map(item => item.type === 'ImportDefaultSpecifier' ? 'default' : item.imported.name)
    imports.set(statement.source.value, names)
  }
  const output = transformSync('App.tsx', source, { lang: 'tsx', target: 'es2022', jsx: { runtime: 'automatic' } })
  const module = new SourceTextModule(output.code, { context })
  await module.link(specifier => new SyntheticModule(imports.get(specifier), function () {
    for (const name of imports.get(specifier)) this.setExport(name, mocks[name] ?? (() => {}))
  }, { context }))
  await module.evaluate()
  const render = () => { cursor = 0; effects.length = 0; return module.namespace.default() }
  function find(predicate, tree = render()) {
    if (!tree || typeof tree !== 'object') return
    if (predicate(tree)) return tree
    for (const child of [tree.props?.children].flat(Infinity)) { if (child == null) continue; const found = find(predicate, child); if (found) return found }
  }
  const clickLabel = label => find(n => n.props['aria-label'] === label).props.onClick()
  return {
    mount: async () => { render(); for (const effect of effects) effect(); await new Promise(resolve => setImmediate(resolve)) },
    field: id => find(n => n.props.id === id)?.props,
    change: (id, value) => find(n => n.props.id === id).props.onChange({ target: { value } }),
    submit: () => find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }),
    logout: () => find(n => n.props['aria-label'] === '更换服务器').props.onClick(),
    togglePassword: () => find(n => n.props['aria-label'] === '显示密码').props.onClick(),
    openCandidates: () => clickLabel('选择已保存的服务器'),
    selectCandidate: url => find(n => n.props.className === 'server-candidate-main' && n.props.children[0].props.children === url).props.onClick(),
    promptDelete: url => clickLabel(`删除 ${url} 的保存信息`),
    confirmDelete: () => find(n => n.type === 'button' && n.props.children === '删除').props.onClick(),
    certificateException: () => find(n => n.type === 'input' && n.props.type === 'checkbox')?.props.checked,
    message: () => find(n => n.props.className === 'error-banner')?.props.children,
    submitButton: () => find(n => n.type === 'button' && n.props.type === 'submit')?.props,
    checked, applied, remembered, removed, logins, redirects,
    storage, get user() { return user }, get tokens() { return tokens }, get calls() { return calls },
  }
}

test('logout retains entered credentials, masks password and removes only the active session', async () => {
  const app = await appHost()
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  app.togglePassword()
  await app.submit(); await app.submit()
  assert.ok(app.tokens); assert.ok(app.user)
  app.logout()
  assert.equal(app.field('username').value, 'fixture')
  assert.equal(app.field('password').value, 'fixture-password')
  assert.equal(app.field('password').type, 'password')
  assert.equal(app.tokens, ''); assert.equal(app.user, null)
  assert.equal(app.storage.has('zviewer-mobile-session'), false)
  assert.equal([...app.storage.values()].some(value => value.includes('fixture-password')), false)
  assert.equal(app.calls, 1, 'logout must not automatically log in again')
  await app.submit(); await app.submit()
  assert.equal(app.calls, 2, 'retained fields support an explicit new login')
})

test('a restored account keeps its known username without inventing or persisting a password', async () => {
  const session = { serverUrl: 'https://fixture.invalid', user: { id: 1, username: 'fixture', role: 'user' }, accessToken: 'old', refreshToken: 'old-refresh' }
  const app = await appHost(session)
  await app.mount()
  assert.deepEqual({ ...app.remembered[0][0] }, {
    address: session.serverUrl, resolvedUrl: session.serverUrl, addressMode: 'auto',
    allowUntrusted: false, loginMode: 'account', username: 'fixture',
  })
  assert.equal(app.remembered[0][1], undefined)
  app.logout()
  assert.equal(app.field('username').value, 'fixture')
  assert.equal(app.field('password').value, '')
  assert.equal(app.storage.has('zviewer-mobile-session'), false)
})

test('successful manual login remembers the entered password in the background', async () => {
  let finishSaving
  const app = await appHost(undefined, { remember: () => new Promise(resolve => { finishSaving = resolve }) })
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', ' fixture ')
  app.change('password', 'fixture-password')
  await app.submit()
  assert.equal(app.calls, 0)
  await app.submit()
  assert.deepEqual({ ...app.remembered[0][0] }, {
    address: 'https://fixture.invalid', resolvedUrl: 'https://fixture.invalid', addressMode: 'auto',
    allowUntrusted: false, loginMode: 'account', username: 'fixture',
  })
  assert.equal(app.remembered[0][1], 'fixture-password')
  assert.ok(app.storage.has('zviewer-mobile-session'))
  assert.equal(app.field('server-url'), undefined, 'rooms open before the vault save finishes')
  finishSaving([])
})

test('a candidate submits directly and retains selection after a login rejection', async () => {
  let rejectLogin = true
  const app = await appHost(undefined, {
    saved: [candidate], policy: () => true,
    login: () => rejectLogin ? Response.json({ success: false, message: '密码错误' }, { status: 401 }) : undefined,
  })
  app.openCandidates()
  await app.selectCandidate(candidate.resolvedUrl)
  assert.equal(app.field('server-url').value, candidate.address)
  assert.equal(app.field('address-mode').value, 'custom')
  assert.equal(app.certificateException(), true)
  assert.equal(app.field('username').value, 'fixture')
  assert.equal(app.field('password').value, 'fixture-password')
  await app.submit()
  assert.deepEqual(app.checked, [])
  assert.deepEqual(app.applied, [[candidate.resolvedUrl, true]])
  assert.deepEqual(app.logins, [[`${candidate.resolvedUrl}/api/auth/login`, { username: 'fixture', password: 'fixture-password' }]])
  assert.equal(app.message(), '密码错误')
  rejectLogin = false
  await app.submit()
  assert.equal(app.checked.length, 0)
  assert.equal(app.applied.length, 2)
  assert.ok(app.user)
})

test('candidate binding, network and native channel errors fall back to address detection', async () => {
  for (const failure of ['binding', 'network', 'android', 'harmony']) {
    const app = await appHost(undefined, {
      saved: [candidate], resolvedUrl: candidate.resolvedUrl, policy: () => true,
      connectionUrl: url => url.replace(candidate.resolvedUrl, 'http://127.0.0.1:5555'),
      apply: () => { if (failure === 'binding') throw new Error('native-channel-failed') },
      login: () => {
        if (failure === 'network') throw new TypeError('failed to fetch')
        return new Response(failure === 'android' ? '服务器连接失败\n' : null, { status: 502 })
      },
    })
    app.openCandidates()
    await app.selectCandidate(candidate.resolvedUrl)
    await app.submit()
    assert.equal(app.message(), '无法连接已保存的服务器地址，请重新检测', failure)
    assert.ok(app.submitButton().children.includes('检测服务器地址'))
    await app.submit()
    assert.deepEqual(app.checked, [[candidate.address, 'custom', true]])
    assert.equal(app.calls, failure === 'binding' ? 0 : 1)
  }
})

test('deleting the current candidate clears its password and ignores a stale password read', async () => {
  const other = { ...candidate, id: 'second-candidate', address: 'https://other.invalid', resolvedUrl: 'https://other.invalid' }
  let finishFirstRead
  const app = await appHost(undefined, {
    saved: [candidate, other],
    readPassword: entry => entry === candidate ? new Promise(resolve => { finishFirstRead = resolve }) : Promise.resolve('other-fixture-password'),
  })
  app.openCandidates()
  const firstRead = app.selectCandidate(candidate.resolvedUrl)
  assert.equal(app.submitButton().disabled, true)
  app.openCandidates()
  await app.selectCandidate(other.resolvedUrl)
  finishFirstRead('stale-fixture-password')
  await firstRead
  assert.equal(app.field('password').value, 'other-fixture-password')
  app.openCandidates()
  app.promptDelete(other.resolvedUrl)
  assert.deepEqual(app.removed, [])
  await app.confirmDelete()
  assert.deepEqual(app.removed, [other.id])
  assert.equal(app.field('password').value, '')
  assert.equal(app.field('username').value, other.username)
  assert.equal(app.field('server-url').value, other.address)
  assert.ok(app.submitButton().children.includes('检测服务器地址'))
})

test('a revoked certificate exception stays off when its candidate is selected again', async () => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => false })
  app.openCandidates()
  await app.selectCandidate(candidate.resolvedUrl)
  assert.equal(app.certificateException(), false)
  await app.submit()
  assert.deepEqual(app.applied, [[candidate.resolvedUrl, false]])
})

test('password logins refuse redirects so the body cannot be replayed to another origin', async () => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true })
  app.openCandidates()
  await app.selectCandidate(candidate.resolvedUrl)
  await app.submit()
  assert.deepEqual(app.redirects, ['error'])
})

test('an edited saved password is still cleared when the server address changes', async () => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true })
  app.openCandidates()
  await app.selectCandidate(candidate.resolvedUrl)
  app.change('password', 'fixture-password-edited')
  app.change('server-url', 'https://other.invalid')
  assert.equal(app.field('password').value, '')
  await app.submit()
  await app.submit()
  assert.equal(app.calls, 0, 'no password is sent to the new address')
})

test('deleting a candidate after logout clears the password it filled in', async () => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true })
  app.openCandidates()
  await app.selectCandidate(candidate.resolvedUrl)
  await app.submit()
  assert.ok(app.user)
  app.logout()
  assert.equal(app.field('password').value, 'fixture-password')
  app.openCandidates()
  app.promptDelete(candidate.resolvedUrl)
  await app.confirmDelete()
  assert.equal(app.field('password').value, '')
})

test('a manual login to a saved account binds the form password before the background save finishes', async () => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl, remember: () => new Promise(() => {}) })
  app.change('server-url', candidate.address)
  app.change('username', 'fixture')
  app.change('password', 'typed-fixture-password')
  await app.submit()
  await app.submit()
  assert.ok(app.user)
  app.logout()
  assert.equal(app.field('password').value, 'typed-fixture-password')
  app.openCandidates()
  app.promptDelete(candidate.resolvedUrl)
  await app.confirmDelete()
  assert.equal(app.field('password').value, '')
})

