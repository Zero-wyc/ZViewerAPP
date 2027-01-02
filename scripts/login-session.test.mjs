import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, relative, resolve } from 'node:path'
import { parse } from '@babel/parser'
import { transformSync } from 'rolldown/experimental'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'

const candidate = {
  id: 'fixture-candidate', address: 'https://fixture.invalid:8443/', resolvedUrl: 'https://fixture.invalid:8443',
  addressMode: 'custom', allowUntrusted: true, loginMode: 'account', username: 'fixture',
  hasPassword: true, lastUsedAt: 1,
}
const fixtureUser = { id: 1, username: 'fixture', role: 'user' }
const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url))
// 这些模块按真实代码运行：连接逻辑，以及界面组件目录。其余 import 一律用替身。
const isRealModule = path => path === 'mobile/useConnectionFlow.ts' || path.startsWith('mobile/miuix/')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function createFakeEasyTier(options = {}) {
  let state = { state: 'stopped', available: true, forwardPort: 0, virtualIp: '', message: '', pid: 0 }
  const calls = { start: [], stop: 0, status: 0 }
  const fake = {
    supported: () => true,
    async status() { calls.status += 1; return { ...state } },
    async start(config) {
      calls.start.push(config)
      if (options.gate) await options.gate
      state = { ...state, state: 'running', forwardPort: 19333, virtualIp: '10.0.0.2' }
      return { ...state }
    },
    async stop() {
      calls.stop += 1
      state = { ...state, state: 'stopped', forwardPort: 0 }
      return { ...state }
    },
  }
  return { fake, calls, setState: patch => { state = { ...state, ...patch } } }
}

// Exercise the shared App handlers with a small hook host that re-renders and
// commits effects with dependency comparison, plus isolated transport/timers.
async function appHost(storedSession, options = {}) {
  const storage = new Map(storedSession ? [['zviewer-mobile-session', JSON.stringify(storedSession)]] : [])
  const states = []
  const checked = [], applied = [], remembered = [], removed = [], logins = [], guestLogins = [], redirects = [], fetchLog = [], requestLog = []
  const timers = new Set()
  let saved = options.saved ?? []
  let cursor = 0
  let effectCursor = 0
  let renderEffects = []
  const effectStore = []
  let user = null
  let tokens = ''
  let loginCalls = 0
  let guestAuthCalls = 0
  let tunnelLink = ''
  let logicalApi = storedSession?.serverUrl || 'https://fixture.invalid'
  let binding = null
  let channelId = 0
  let refreshCalls = 0
  const nativeRequests = []
  let requestOriginalFetch = async () => { throw new Error('requestOriginalServer mock is not initialized') }
  const nativeUrl = value => {
    if (!binding) return String(value)
    for (const base of [binding.logical, binding.target]) {
      if (String(value).startsWith(base + '/')) return binding.channel + String(value).slice(base.length)
    }
    return String(value)
  }
  const resolveNative = value => {
    const text = String(value)
    if (!text.startsWith('http://127.0.0.1:19000/channel-')) return text
    if (!binding || !text.startsWith(binding.channel + '/')) throw new TypeError('native channel was replaced')
    nativeRequests.push({ url: text, target: binding.target, logical: binding.logical })
    return binding.target + text.slice(binding.channel.length)
  }
  // 与真实的 applyServerPolicy 一样排队执行，并且只认最后一次调用：前一次会以“已取消”失败。
  let policyGeneration = 0
  let policyQueue = Promise.resolve()
  const applyPolicy = (url, allow, logical = url) => {
    applied.push([url, allow, logical])
    const generation = ++policyGeneration
    const checkCurrent = () => { if (generation !== policyGeneration) throw new DOMException('服务器选择已取消', 'AbortError') }
    const task = policyQueue.then(async () => {
      checkCurrent()
      await options.apply?.(url, allow, logical)
      if (options.policyDelay) await sleep(options.policyDelay)
      checkCurrent()
      bindPolicy(url, logical)
    })
    policyQueue = task.catch(() => {})
    return task
  }
  const bindPolicy = (url, logical) => {
    binding = { target: url, logical, channel: `http://127.0.0.1:19000/channel-${++channelId}` }
  }

  // 与真实的 systemSettingsStore 一样：加载中或已加载时跳过；通道在请求途中被替换时请求失败，不重试。
  let settingsRevision = 0
  const systemSettings = {
    fetched: false, loading: false,
    invalidate() { settingsRevision += 1; this.fetched = this.loading = false },
    async fetchSettings() {
      if (this.loading || this.fetched) return
      const revision = settingsRevision, channel = binding?.channel
      this.loading = true
      await sleep(options.settingsDelay ?? 0)
      if (revision !== settingsRevision) return
      this.loading = false
      if (channel === binding?.channel) this.fetched = true
    },
  }
  const holder = initial => {
    const index = cursor++
    if (!(index in states)) states[index] = initial()
    return states[index]
  }
  const auth = Object.assign(() => user, { getState: () => ({
    login: value => { user = value }, logout: () => { user = null }, markAuthResolved() {},
  }) })
  const easyTier = options.easyTier ?? {
    supported: () => options.easyTierSupported === true,
    status: async () => ({ state: 'stopped', available: false, forwardPort: 0, virtualIp: '', message: '', pid: 0 }),
    start: async () => { throw new Error('EasyTier unavailable') },
    stop: async () => ({ state: 'stopped', available: false, forwardPort: 0, virtualIp: '', message: '', pid: 0 }),
  }
  const isLoopback = url => {
    try {
      const parsed = new URL(url)
      const port = Number(parsed.port)
      return (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && port >= 19333 && port <= 19400
    } catch { return false }
  }
  // 查找元素时会就地展开子组件。子组件的状态与 App 的状态分开：每次都取初始值，也不执行它的副作用。
  let expanding = 0
  const runEffect = (fn, deps) => { if (!expanding) renderEffects.push({ index: effectCursor++, fn, deps }) }
  const mocks = {
    useEffect: runEffect, useLayoutEffect: runEffect,
    useMemo: fn => expanding ? fn() : holder(fn),
    useCallback: fn => expanding ? fn : holder(() => fn),
    useRef: value => expanding ? { current: value } : holder(() => ({ current: value })),
    useId: () => 'fixture-id', createPortal: node => node,
    useSyncExternalStore: (subscribe, read) => read(),
    useThemeStore: () => ({ mode: 'light' }),
    useState: initial => {
      if (expanding) return [typeof initial === 'function' ? initial() : initial, () => {}]
      const index = cursor
      const value = holder(() => typeof initial === 'function' ? initial() : initial)
      return [value, next => { states[index] = typeof next === 'function' ? next(states[index]) : next }]
    },
    lazy: () => 'Lazy', Suspense: 'Suspense',
    jsx: (type, props) => ({ type, props: props || {} }),
    jsxs: (type, props) => ({ type, props: props || {} }), Fragment: 'Fragment',
    useLocation: () => ({ pathname: options.pathname ?? '/' }), useNavigate: () => () => {},
    useAuthStore: auth, useSocket: () => ({ socket: null, connected: false }),
    resetSocket: () => {}, recreateSocket: () => {},
    useSystemSettingsStore: { getState: () => systemSettings },
    readServerPolicy: options.policy ?? (() => false),
    saveServerPolicy: () => {}, revokeServerConnection: async () => { policyGeneration += 1; binding = null },
    probeServerAddress: (...args) => options.probe?.(...args) ?? Promise.resolve({ ok: true, code: 'response', status: 200 }),
    normalizeServerUrl: value => value,
    selectServer: async (...args) => {
      checked.push(args.slice(0, 3))
      const target = options.selectServer ? await options.selectServer(...args) : options.resolvedUrl ?? args[0]
      await applyPolicy(target, args[2])
      return target
    },
    applyServerPolicy: applyPolicy,
    rebindActiveServerPolicy: async () => false, isActiveChannelAlive: async () => true,
    shouldRebindLoopbackOnResume: () => false,
    appLifecycle: { addBackListener: async () => () => {}, minimize: async () => {}, addAppStateListener: async () => () => {}, getActiveState: async () => true },
    connectionUrl: options.connectionUrl ?? nativeUrl,
    requestOriginalServer: (base, path, _allow, init = {}) => {
      const headers = init.headers ? { ...init.headers, Authorization: init.headers.authorization ?? init.headers.Authorization } : init.headers
      return requestOriginalFetch(String(base).replace(/\/$/, '') + path, { ...init, headers, redirect: init.redirect ?? 'error' })
    },
    listSavedServers: () => saved,
    rememberServer: (entry, password) => { remembered.push([entry, password]); return options.remember?.(entry, password) ?? Promise.resolve(saved) },
    readSavedPassword: entry => options.readPassword?.(entry) ?? Promise.resolve('fixture-password'),
    removeSavedServer: async id => { removed.push(id); return (saved = saved.filter(entry => entry.id !== id)) },
    retryPendingCredentialRemovals: async () => {},
    getAccessToken: () => tokens, getLogicalApiUrl: () => logicalApi,
    getRefreshToken: () => 'fixture-refresh', refreshAccessToken: async () => {
      refreshCalls += 1
      const result = await options.refreshAccessToken?.()
      if (typeof result === 'string') { tokens = result; return true }
      return result ?? false
    },
    saveAuthTokens: value => { tokens = value }, clearAuthTokens: () => { tokens = '' },
    setCustomApiUrl: value => { logicalApi = value }, setCustomSocketUrl: () => {}, resetSessionExpired: () => {},
    isGlobalAppearanceRuntime: () => false, useScreenShareCapabilities: () => ({}),
    apiFetch: options.apiFetch ?? (async url => Response.json(String(url).endsWith('/api/rooms') ? { success: true, rooms: [] } : { success: true, user: fixtureUser })),
    easyTier,
    hintIsUsable: hint => Boolean(hint && hint.ready && hint.networkName && hint.networkSecret && hint.hostVirtualIP && hint.hostPort),
    hintToStartConfig: hint => hint && hint.ready ? {
      networkName: hint.networkName, networkSecret: hint.networkSecret, peers: hint.peers ?? [],
      hostVirtualIP: hint.hostVirtualIP, hostPort: hint.hostPort, scheme: hint.scheme || 'http',
    } : null,
    normalizeEasytierHint: data => {
      if (!data || typeof data !== 'object') return null
      const h = data.hint && typeof data.hint === 'object' ? data.hint : data
      return { ...h, ready: h.ready === true }
    },
    isMeshLoopbackUrl: isLoopback,
    meshLoopbackUrl: (scheme, port) => (scheme === 'https' ? 'https' : 'http') + '://127.0.0.1:' + port,
    readTunnelLink: () => tunnelLink,
    saveTunnelLink: value => { tunnelLink = String(value).trim(); return tunnelLink },
    wait: ms => new Promise(resolve => {
      const id = setTimeout(() => { timers.delete(id); resolve() }, ms)
      timers.add(id)
    }),
    waitForMeshReady: async () => {
      const status = await easyTier.status()
      if (status.state === 'error') throw new Error(status.message || 'EasyTier start failed')
      return status
    },
  }

  const windowShim = {
    setTimeout: (fn, ms, ...args) => {
      if (ms === 20_000 && options.deadlineMs) ms = options.deadlineMs
      const id = setTimeout(() => { timers.delete(id); fn(...args) }, ms)
      timers.add(id); return id
    },
    clearTimeout: id => { timers.delete(id); clearTimeout(id) },
    setInterval: (fn, ms, ...args) => { const id = setInterval(fn, ms, ...args); timers.add(id); return id },
    clearInterval: id => { timers.delete(id); clearInterval(id) },
    dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {},
  }

  const fetchImplementation = async (url, init = {}) => {
      const text = resolveNative(url)
      fetchLog.push(text)
      requestLog.push({ url: text, body: typeof init.body === 'string' ? init.body : '', authorization: init.headers?.Authorization || init.headers?.authorization || '' })
      if (text.endsWith('/api/auth/me')) {
        if (options.apiFetch) return options.apiFetch(text, init)
        return Response.json({ success: true, user: fixtureUser })
      }
      if (options.fetch) {
        const custom = await options.fetch(text, init)
        if (custom !== undefined) return custom
      }
      if (text.includes('/api/auth/public-settings')) {
        return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: options.autoMesh === true } })
      }
      if (text.includes('/api/easytier/hint')) return new Response('{}', { status: 401 })
      if (text.endsWith('/api/auth/login')) {
        loginCalls += 1
        logins.push([text, JSON.parse(init.body)])
        redirects.push(init.redirect)
        return options.login?.() ?? Response.json({ success: true, user: fixtureUser, accessToken: 'fixture-token', refreshToken: 'fixture-refresh' })
      }
      if (text.endsWith('/api/auth/guest')) {
        guestAuthCalls += 1
        guestLogins.push([text, typeof init.body === 'string' ? init.body : '', init.headers?.Authorization || init.headers?.authorization || ''])
        return Response.json({ success: true, accessToken: 'guest-token', refreshToken: 'guest-refresh' })
      }
      return new Response('{}', { status: 404 })
    }
  requestOriginalFetch = fetchImplementation
  const context = createContext({
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    console,
    fetch: fetchImplementation,
    Headers, Response, AbortController, AbortSignal, URL, TypeError,
    Event: globalThis.Event, window: windowShim, document: { body: {} },
    setTimeout: windowShim.setTimeout, clearTimeout: windowShim.clearTimeout,
  })

  const realComponents = new Set()
  const modules = new Map()
  const load = async path => {
    if (modules.has(path)) return modules.get(path)
    const file = resolve(sourceRoot, path)
    const source = await fs.readFile(file, 'utf8')
    const imports = new Map([['react/jsx-runtime', ['jsx', 'jsxs', 'Fragment']]])
    for (const statement of parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program.body) {
      if ((statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration') || !statement.source) continue
      const names = statement.specifiers.map(item => item.type === 'ImportDefaultSpecifier' ? 'default' : item.imported?.name || item.local.name)
      imports.set(statement.source.value, [...new Set([...(imports.get(statement.source.value) || []), ...names])])
    }
    const output = transformSync(path, source, { lang: 'tsx', target: 'es2022', jsx: { runtime: 'automatic' } })
    const module = new SourceTextModule(output.code, {
      context, identifier: file,
      initializeImportMeta: meta => { meta.env = { BASE_URL: './' } },
    })
    modules.set(path, module)
    module.real = new Map()
    for (const [specifier, names] of imports) {
      const base = specifier.startsWith('.') ? relative(sourceRoot, resolve(dirname(file), specifier)).replaceAll('\\', '/') : ''
      const target = base && ['', '.ts', '.tsx'].map(extension => base + extension).find(item => /\.tsx?$/.test(item) && existsSync(resolve(sourceRoot, item)))
      module.real.set(specifier, target && isRealModule(target) ? await load(target) : new SyntheticModule(names, function () {
        for (const name of names) this.setExport(name, mocks[name] ?? (() => {}))
      }, { context }))
    }
    return module
  }
  const appModule = await load('App.tsx')
  await appModule.link((specifier, referencing) => referencing.real.get(specifier) ?? new SyntheticModule([], () => {}, { context }))
  await appModule.evaluate()
  const hookModule = modules.get('mobile/useConnectionFlow.ts')
  for (const [path, module] of modules) {
    if (!path.startsWith('mobile/miuix/')) continue
    for (const value of Object.values(module.namespace)) if (typeof value === 'function') realComponents.add(value)
  }

  function commitEffects() {
    const pending = renderEffects
    renderEffects = []
    for (const item of pending) {
      const previous = effectStore[item.index]
      const deps = item.deps
      const unchanged = previous && deps !== undefined && previous.deps &&
        previous.deps.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]))
      if (unchanged) continue
      if (previous?.cleanup) { try { previous.cleanup() } catch { /* ignore */ } }
      const cleanup = item.fn()
      effectStore[item.index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
    }
  }
  function render() {
    cursor = 0
    effectCursor = 0
    renderEffects = []
    const tree = appModule.namespace.default()
    commitEffects()
    return tree
  }
  // 界面组件按它实际渲染出的内容查找；其他元素除了 children，也查看放在别的属性里的元素（如行尾按钮）。
  const find = (predicate, tree = render()) => search(predicate, tree)
  function search(predicate, tree) {
    if (Array.isArray(tree)) {
      for (const item of tree) { const found = search(predicate, item); if (found) return found }
      return
    }
    if (!tree || typeof tree !== 'object' || !tree.props) return
    if (predicate(tree)) return tree
    if (realComponents.has(tree.type)) {
      let output
      expanding += 1
      try { output = tree.type(tree.props) } finally { expanding -= 1 }
      return search(predicate, output)
    }
    for (const value of Object.values(tree.props)) {
      const found = search(predicate, value)
      if (found) return found
    }
  }
  const clickLabel = label => find(n => n.props['aria-label'] === label).props.onClick()
  // Let queued microtasks / timers drive state changes, then commit the next render.
  const settle = async (ms = 0, rounds = 30) => {
    render()
    if (ms > 0) await sleep(ms)
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve()
      render()
    }
    await new Promise(resolve => setImmediate(resolve))
    render()
  }
  return {
    mount: async () => { render(); await new Promise(resolve => setImmediate(resolve)) },
    settle,
    render,
    find,
    cleanup: () => {
      for (const item of effectStore) {
        try { item?.cleanup?.() } catch { /* ignore test-host unmount cleanup */ }
      }
      for (const id of timers) { clearTimeout(id); clearInterval(id) }
      timers.clear()
    },
    setPath: pathname => { options.pathname = pathname },
    field: id => find(n => typeof n.type === 'string' && n.props.id === id)?.props,
    change: (id, value) => find(n => typeof n.type === 'string' && n.props.id === id).props.onChange({ target: { value } }),
    submit: () => find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }),
    tab: () => find(n => n.type === 'button' && n.props['aria-current'] === 'page').props['data-tab'],
    waiting: () => Boolean(find(n => n.props?.className === 'mobile-loading')),
    openTab: value => find(n => n.type === 'button' && n.props['data-tab'] === value).props.onClick(),
    clickRow: title => find(n => n.type === 'button' && find(item => item.props.className === 'mx-row-t' && item.props.children === title, n)).props.onClick(),
    clickText: text => find(n => n.type === 'button' && [n.props.children].flat().includes(text))?.props.onClick(),
    logout() { this.openTab('server'); this.clickRow('断开并更换服务器'); this.clickText('断开') },
    async loginDirectly() { this.clickText('直接登录'); await settle(0) },
    togglePassword: () => find(n => n.props['aria-label'] === '显示密码').props.onClick(),
    openCandidates: () => clickLabel('选择已保存的服务器'),
    selectCandidate: url => find(n => n.props.className === 'server-candidate-main' && n.props.children[0].props.children === url).props.onClick(),
    promptDelete: url => clickLabel('删除 ' + url + ' 的保存信息'),
    confirmDelete: () => find(n => n.type === 'button' && n.props.children === '删除').props.onClick(),
    certificateException: () => find(n => n.type === 'input' && n.props.type === 'checkbox')?.props.checked,
    message: () => find(n => n.props.className === 'error-banner')?.props.children,
    submitButton: () => find(n => n.type === 'button' && n.props.type === 'submit')?.props,
    badge: () => find(n => typeof n.props?.className === 'string' && n.props.className.includes('mesh-badge')),
    checked, applied, remembered, removed, logins, guestLogins, redirects, fetchLog, requestLog, storage,
    nativeRequests, nativeUrl,
    get boundTarget() { return binding?.target },
    get settingsLoaded() { return systemSettings.fetched },
    get refreshCalls() { return refreshCalls },
    get user() { return user }, get tokens() { return tokens }, get calls() { return loginCalls },
    get guestAuthCalls() { return guestAuthCalls }, get tunnelLink() { return tunnelLink },
    meshHintAuthPlan: hookModule.namespace.meshHintAuthPlan,
  }
}

test('mesh hint auth never reuses a token issued by another server', async t => {
  const app = await appHost()
  t.after(() => app.cleanup())
  assert.deepEqual({ ...app.meshHintAuthPlan(
    'https://new.example', 'https://old.example', 'https://old.example', 'old-token', 'old-refresh', 'user',
  ) }, { token: '', refresh: false, allowGuest: true })
})

test('an expired account session refreshes before guest fallback', async t => {
  const app = await appHost()
  t.after(() => app.cleanup())
  assert.deepEqual({ ...app.meshHintAuthPlan(
    'https://same.example', 'https://same.example', 'https://same.example', '', 'refresh-token', 'user',
  ) }, { token: '', refresh: true, allowGuest: false })
})

test('logout retains entered credentials, masks password and removes only the active session', async t => {
  const app = await appHost()
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  app.togglePassword()
  await app.settle(650)
  await app.submit()
  assert.ok(app.tokens); assert.ok(app.user)
  app.logout()
  assert.equal(app.field('username').value, 'fixture')
  assert.equal(app.field('password').value, 'fixture-password')
  assert.equal(app.field('password').type, 'password')
  assert.equal(app.tokens, ''); assert.equal(app.user, null)
  assert.equal(app.storage.has('zviewer-mobile-session'), false)
  assert.equal([...app.storage.values()].some(value => value.includes('fixture-password')), false)
  assert.equal(app.calls, 1, 'logout must not automatically log in again')
  await app.settle(650)
  await app.submit()
  assert.equal(app.calls, 2, 'retained fields support an explicit new login')
})

test('a restored account keeps its known username without inventing or persisting a password', async t => {
  const session = { serverUrl: 'https://fixture.invalid', user: { id: 1, username: 'fixture', role: 'user' }, accessToken: 'old', refreshToken: 'old-refresh' }
  const app = await appHost(session)
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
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

test('successful manual login remembers the entered password in the background', async t => {
  let finishSaving
  const app = await appHost(undefined, { remember: () => new Promise(resolve => { finishSaving = resolve }) })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', ' fixture ')
  app.change('password', 'fixture-password')
  await app.settle(650)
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

test('a candidate is auto-detected and submits to its resolved address after a rejection', async t => {
  let rejectLogin = true
  const app = await appHost(undefined, {
    saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl,
    login: () => rejectLogin ? Response.json({ success: false, message: '密码错误' }, { status: 401 }) : undefined,
  })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  assert.equal(app.field('server-url').value, candidate.address)
  assert.equal(app.field('address-mode').value, 'custom')
  assert.equal(app.certificateException(), true)
  assert.equal(app.field('username').value, 'fixture')
  assert.equal(app.field('password').value, 'fixture-password')
  assert.deepEqual(app.checked, [[candidate.address, 'custom', true]])
  await app.submit()
  assert.deepEqual(app.logins, [[candidate.resolvedUrl + '/api/auth/login', { username: 'fixture', password: 'fixture-password' }]])
  assert.equal(app.message(), '密码错误')
  rejectLogin = false
  await app.submit()
  assert.equal(app.checked.length, 1, 'a rejected login does not force another address detection')
  assert.ok(app.user)
})

test('a candidate login uses the isolated original transport and can be retried', async t => {
  let fail = true
  const app = await appHost(undefined, {
    saved: [candidate], resolvedUrl: candidate.resolvedUrl, policy: () => true,
    connectionUrl: url => url.replace(candidate.resolvedUrl, 'http://127.0.0.1:5555'),
    login: () => fail ? new Response('服务器连接失败\n', { status: 502 }) : undefined,
  })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  await app.submit()
   assert.equal(app.message(), '原地址不可达，认证请求未通过组网通道发送')
  assert.equal(app.user, null)
  const blocked = app.submitButton()
  assert.equal(blocked.disabled, false)
  assert.ok(blocked.children.includes('重新检测'), 'channel failure falls back to connect and detect')
  fail = false
  await app.submit()
  await app.settle(650)
  assert.equal(app.submitButton().disabled, false)
  assert.ok(app.submitButton().children.includes('登录'))
  await app.submit()
  assert.ok(app.user)
})

test('a failed detection shows 重新检测 and the button retries detection', async t => {
  let fail = true
  const app = await appHost(undefined, {
    selectServer: (...args) => fail ? Promise.reject(new TypeError('channel down')) : Promise.resolve(args[0]),
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  let button = app.submitButton()
  assert.equal(button.disabled, false)
  assert.ok(button.children.includes('重新检测'))
  assert.equal(app.message(), '无法连接服务器，请检查地址、网络或跨域设置')
  assert.equal(app.checked.length, 1)

  fail = false
  await app.submit()
  let detecting = app.submitButton()
  if (!detecting.children.includes('检测中')) detecting = app.submitButton()
  assert.ok(detecting.children.includes('检测中'))
  assert.equal(detecting.disabled, true)
  await app.settle(650)
  button = app.submitButton()
  assert.equal(button.disabled, false)
  assert.ok(button.children.includes('登录'))
  assert.equal(app.checked.length, 2)
})

test('deleting the current candidate clears its password and ignores a stale password read', async t => {
  const other = { ...candidate, id: 'second-candidate', address: 'https://other.invalid', resolvedUrl: 'https://other.invalid' }
  let finishFirstRead
  const app = await appHost(undefined, {
    saved: [candidate, other],
    readPassword: entry => entry === candidate ? new Promise(resolve => { finishFirstRead = resolve }) : Promise.resolve('other-fixture-password'),
  })
  t.after(() => app.cleanup())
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
  assert.equal(app.submitButton().disabled, true, 'changing the address requires a fresh detection')
})

test('deleting the selected candidate cannot carry its password to a new server', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  app.openCandidates()
  app.promptDelete(candidate.resolvedUrl)
  await app.confirmDelete()
  assert.equal(app.field('password').value, '')
  app.change('server-url', 'https://new.example')
  await app.settle(650)
  app.change('username', 'fixture')
  await app.submit()
  assert.equal(app.calls, 0, 'the deleted candidate password is never submitted to the new server')
})

test('deleting the selected candidate re-detects the kept address so login still works', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  app.openCandidates()
  app.promptDelete(candidate.resolvedUrl)
  await app.confirmDelete()
  await app.settle(0)
  assert.equal(app.submitButton().disabled, true, 'the kept address must be detected again')
  await app.settle(650)
  assert.equal(app.checked.length, 2)
  app.change('username', 'fixture')
  app.change('password', 'typed-password')
  await app.submit()
  assert.deepEqual(app.logins, [[candidate.resolvedUrl + '/api/auth/login', { username: 'fixture', password: 'typed-password' }]])
})

test('a revoked certificate exception stays off when its candidate is selected again', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => false, resolvedUrl: candidate.resolvedUrl })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  assert.equal(app.certificateException(), false)
  assert.deepEqual(app.checked, [[candidate.address, 'custom', false]])
})

test('password logins refuse redirects so the body cannot be replayed to another origin', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  await app.submit()
  assert.deepEqual(app.redirects, ['error'])
})

test('an edited saved password is still cleared when the server address changes', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  app.change('password', 'fixture-password-edited')
  app.change('server-url', 'https://other.invalid')
  assert.equal(app.field('password').value, '')
  await app.settle(650)
  await app.submit()
  assert.equal(app.calls, 0, 'no password is sent to the new address')
})

test('deleting a candidate after logout clears the password it filled in', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl })
  t.after(() => app.cleanup())
  app.openCandidates()
  app.selectCandidate(candidate.resolvedUrl)
  await app.settle(650)
  await app.submit()
  assert.ok(app.user)
  app.logout()
  assert.equal(app.field('password').value, 'fixture-password')
  app.openCandidates()
  app.promptDelete(candidate.resolvedUrl)
  await app.confirmDelete()
  assert.equal(app.field('password').value, '')
})

test('a manual login to a saved account binds the form password before the background save finishes', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, resolvedUrl: candidate.resolvedUrl, remember: () => new Promise(() => {}) })
  t.after(() => app.cleanup())
  app.change('server-url', candidate.address)
  app.change('username', 'fixture')
  app.change('password', 'typed-fixture-password')
  await app.settle(650)
  await app.submit()
  assert.ok(app.user)
  app.logout()
  assert.equal(app.field('password').value, 'typed-fixture-password')
  app.openCandidates()
  app.promptDelete(candidate.resolvedUrl)
  await app.confirmDelete()
  assert.equal(app.field('password').value, '')
})

test('typing an address auto-detects (with 检测中) then unlocks login with no mesh badge', async t => {
  const app = await appHost()
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  let button = app.submitButton()
  if (!button.children.includes('检测中')) button = app.submitButton()
  assert.equal(button.disabled, true)
  assert.ok(button.children.includes('检测中'))
  assert.equal(app.badge(), undefined)
  await app.settle(650)
  const ready = app.submitButton()
  assert.equal(ready.disabled, false)
  assert.ok(ready.children.includes('登录'))
  assert.equal(app.badge(), undefined)
  assert.equal(app.checked.length, 1)
  assert.deepEqual(app.checked[0], ['https://fixture.invalid', 'auto', false])

  app.change('server-url', 'https://elsewhere.invalid')
  button = app.submitButton()
  if (!button.children.includes('检测中')) button = app.submitButton()
  assert.ok(button.children.includes('检测中'))
  assert.equal(button.disabled, true)
  await app.settle(650)
  assert.deepEqual(app.checked[1], ['https://elsewhere.invalid', 'auto', false])
  assert.equal(app.submitButton().disabled, false)
})

test('auto mesh runs before login: 组网中 keeps a direct-login entry, 组网完成 unlocks 登录', async t => {
  let releaseStart
  const gate = new Promise(resolve => { releaseStart = resolve })
  const fake = createFakeEasyTier({ gate })
  const hint = { ready: true, networkName: 'fixture-mesh', networkSecret: 'fixture-secret', peers: ['tcp://10.0.0.9:11010'], hostVirtualIP: '10.0.0.1', hostPort: 3333, scheme: 'http' }
  const app = await appHost(undefined, {
    easyTier: fake.fake,
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        const authorization = init.headers && init.headers.Authorization
        if (!authorization) return new Response('{}', { status: 401 })
        return Response.json({ success: true, hint })
      }
      if (url.includes('/api/auth/public-settings')) {
        return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      }
      return undefined
    },
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  // EasyTier 启动仍被挂起：处于组网中。
  let button = app.submitButton()
  assert.equal(button.disabled, true)
  assert.ok(button.children.includes('组网中'))
  assert.ok(app.find(n => n.type === 'button' && [n.props.children].flat().includes('直接登录')), 'the direct entry replaces submitting while meshing')
  const badge = app.badge()
  assert.ok(badge && badge.props.children === '正在组网')
  await app.loginDirectly()
  assert.equal(app.calls, 0, 'missing credentials still prevent direct login')
  assert.ok(app.guestAuthCalls >= 1, 'hint uses a temporary guest token when not logged in')
  assert.equal(fake.calls.start.length, 1)
  assert.deepEqual(fake.calls.start[0], {
    networkName: 'fixture-mesh', networkSecret: 'fixture-secret', peers: ['tcp://10.0.0.9:11010'],
    hostVirtualIP: '10.0.0.1', hostPort: 3333, scheme: 'http',
  })

  releaseStart()
  await app.settle(0)
  button = app.submitButton()
  assert.equal(button.disabled, false)
  assert.ok(button.children.includes('登录'))
  assert.equal(app.message(), '请输入用户名和密码')
  app.change('username', 'fixture')
  app.change('password', 'fixture-password')
  assert.equal(app.message(), undefined, 'editing the credentials clears the stale login error')
  assert.equal(app.badge().props.children, '组网完成')
  assert.ok(app.badge().props.className.includes('is-done'))

  await app.submit()
  assert.equal(app.calls, 1)
   assert.equal(app.logins[0][0], 'https://fixture.invalid/api/auth/login')
   assert.equal(app.requestLog.some(entry => entry.url.includes('127.0.0.1:19333') && (entry.body.includes('fixture-password') || entry.body.includes('fixture-refresh') || entry.authorization.includes('fixture'))), false)
})

test('mesh completion inside a room defers the channel switch until leaving the room', async t => {
  let releaseStart
  const gate = new Promise(resolve => { releaseStart = resolve })
  const fake = createFakeEasyTier({ gate })
  const app = await appHost(undefined, {
    easyTier: fake.fake,
    autoMesh: true,
    fetch: async url => {
      if (url.includes('/api/easytier/hint')) return Response.json({ success: true, hint: meshHintFixture })
      if (url.includes('/api/auth/public-settings')) return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      return undefined
    },
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture')
  app.change('password', 'fixture-password')
  await app.settle(650)
  await app.loginDirectly()
  assert.ok(app.user, 'direct login works while meshing')
  app.setPath('/room/fixture-room')
  releaseStart()
  await app.settle(0)
  assert.equal(app.applied.some(entry => entry[0].startsWith('http://127.0.0.1:')), false)
  app.setPath('/rooms')
  await app.settle(0)
  assert.equal(app.applied.some(entry => entry[0].startsWith('http://127.0.0.1:')), true)
})

test('server advertising mesh without native support shows no badge and logs in directly', async t => {
  const app = await appHost(undefined, { autoMesh: true })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  assert.equal(app.badge(), undefined)
  assert.equal(app.submitButton().disabled, false)
  assert.ok(app.submitButton().children.includes('登录'))
  assert.deepEqual(app.checked, [['https://fixture.invalid', 'auto', false]])
})

test('Harmony-compatible restore keeps the saved server when mesh is unsupported', async t => {
  const session = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(session, {
    easyTierSupported: false,
    autoMesh: true,
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.badge(), undefined)
  assert.equal(app.storage.get('zviewer-mobile-session').includes('fixture.invalid'), true)
  assert.equal(app.remembered[0][0].resolvedUrl, 'https://fixture.invalid')
})

test('mesh fallback unlocks direct tunnel login after bounded failures', async t => {
  const fake = createFakeEasyTier()
  let hintReads = 0
  const app = await appHost(undefined, {
    easyTier: fake.fake,
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        hintReads += 1
        return Response.json({ success: true, hint: { ready: false, reason: 'fixture unavailable' } })
      }
      if (url.includes('/api/auth/public-settings')) {
        return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      }
      return undefined
    },
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  assert.ok(app.submitButton().children.includes('组网中'))
  await sleep(20_500)
  await app.settle(0)
  assert.equal(app.submitButton().disabled, false)
  assert.ok(app.submitButton().children.includes('直接登录'))
  assert.ok(hintReads >= 3)
  app.change('username', 'fixture')
  app.change('password', 'fixture-password')
  await app.submit()
  assert.equal(app.logins[0][0], 'https://fixture.invalid/api/auth/login')
})

test('manual login cancels the background saved-session resume', async t => {
  const fake = createFakeEasyTier()
  const session = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(session, {
    easyTier: fake.fake,
    apiFetch: async url => {
      if (String(url).endsWith('/api/auth/me')) return new Promise(() => {})
      return Response.json(String(url).endsWith('/api/rooms') ? { success: true, rooms: [] } : { success: true, user: fixtureUser })
    },
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        return Response.json({ success: true, hint: { ready: false, reason: 'fixture unavailable' } })
      }
      if (url.includes('/api/auth/public-settings')) return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      return undefined
    },
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(650)
  assert.ok(app.find(n => n.props?.className === 'mobile-loading'), 'startup restore begins with a loading state')
  await sleep(20_500)
  await app.settle(0)
  assert.ok(app.waiting(), 'the original-address restore still has no result, so the page keeps waiting')
  app.openTab('server')
  assert.ok(app.field('server-url'), 'manual login is exposed after the hard mesh deadline')
  assert.equal(app.field('server-url').disabled, false)
  app.change('username', 'fixture')
  app.change('password', 'fixture-password')
  await app.submit()
  assert.equal(app.calls, 1)
  assert.ok(app.user)
})

test('mesh failure self-heals: it retries automatically and only then enables 登录', async t => {
  const fake = createFakeEasyTier()
  let hintReads = 0
  const hint = { ready: true, networkName: 'fixture-mesh', networkSecret: 'fixture-secret', peers: [], hostVirtualIP: '10.0.0.1', hostPort: 3333, scheme: 'http' }
  const app = await appHost(undefined, {
    easyTier: fake.fake,
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        hintReads += 1
        if (hintReads === 1) return Response.json({ success: true, hint: { ready: false } })
        return Response.json({ success: true, hint })
      }
      if (url.includes('/api/auth/public-settings')) {
        return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      }
      return undefined
    },
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  // 第一次组网信息未就绪：进入自动重试，用户无需操作。
  let button = app.submitButton()
  assert.equal(button.disabled, true)
  assert.ok(button.children.includes('组网中'))
  assert.ok(app.find(n => n.type === 'button' && [n.props.children].flat().includes('直接登录')), 'the direct entry replaces submitting while meshing')
  assert.equal(fake.calls.start.length, 0)
  assert.equal(app.badge().props.children, '正在组网')

  await sleep(5300)
  await app.settle(0)
  button = app.submitButton()
  assert.equal(fake.calls.start.length, 1)
  assert.ok(button.children.includes('登录'))
  assert.equal(button.disabled, false)
  assert.equal(app.badge().props.children, '组网完成')
  assert.ok(hintReads >= 2)
})

test('after 组网完成 a dropped mesh heals itself back to 组网完成', async t => {
  const fake = createFakeEasyTier()
  const hint = { ready: true, networkName: 'fixture-mesh', networkSecret: 'fixture-secret', peers: [], hostVirtualIP: '10.0.0.1', hostPort: 3333, scheme: 'http' }
  const app = await appHost(undefined, {
    easyTier: fake.fake,
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        return Response.json({ success: true, hint })
      }
      if (url.includes('/api/auth/public-settings')) {
        return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      }
      return undefined
    },
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  assert.equal(app.badge().props.children, '组网完成')
  assert.equal(fake.calls.start.length, 1)

  // 组网进程掉线：守护探测发现后自动退回隧道、重新入网，全程不需要用户操作。
  fake.setState({ state: 'error', forwardPort: 0 })
  await sleep(3300)
  await app.settle(0)
  let button = app.submitButton()
  assert.equal(button.disabled, true)
  assert.ok(button.children.includes('组网中'))
  assert.ok(app.find(n => n.type === 'button' && [n.props.children].flat().includes('直接登录')), 'the direct entry replaces submitting while meshing')
  assert.equal(app.badge().props.children, '正在组网')
  assert.equal(app.badge().props.className.includes('is-done'), false)

  await sleep(5400)
  await app.settle(0)
  button = app.submitButton()
  assert.equal(button.disabled, false)
  assert.ok(button.children.includes('登录'))
  assert.equal(app.badge().props.children, '组网完成')
  assert.equal(fake.calls.start.length, 2)
})

const meshHintFixture = { ready: true, networkName: 'fixture-mesh', networkSecret: 'fixture-secret', peers: ['tcp://10.0.0.9:11010'], hostVirtualIP: '10.0.0.1', hostPort: 3333, scheme: 'http' }

test('a saved session on a mesh-capable server returns to connect, auto-meshes, then resumes the account into rooms', async t => {
  const fake = createFakeEasyTier()
  const session = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(session, {
    easyTier: fake.fake,
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        return Response.json({ success: true, hint: meshHintFixture })
      }
      if (url.includes('/api/auth/public-settings')) return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      return undefined
    },
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view') || app.find(n => n.props?.className === 'mobile-loading'), 'restore must show a loading state or the resumed rooms')
  await app.settle(650)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'), 'after mesh the previous account enters the room list automatically')
  assert.equal(app.user.username, 'fixture')
  assert.equal(app.calls, 0, 'the saved session is resumed without a manual login')
  assert.equal(fake.calls.start.length, 1)
  assert.equal(app.tokens, 'old-access')
})

test('when the saved session expired, auto-mesh resumes with the saved account password', async t => {
  const fake = createFakeEasyTier()
  const session = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'stale-access', refreshToken: 'stale-refresh' }
  const saved = [{ ...candidate, address: 'https://fixture.invalid', resolvedUrl: 'https://fixture.invalid', addressMode: 'auto', allowUntrusted: false }]
  const app = await appHost(session, {
    saved,
    easyTier: fake.fake,
    apiFetch: async url => {
      if (String(url).endsWith('/api/auth/me')) return Response.json({ success: false, message: '认证令牌无效或已过期' }, { status: 401 })
      return Response.json(String(url).endsWith('/api/rooms') ? { success: true, rooms: [] } : { success: true, user: fixtureUser })
    },
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        return Response.json({ success: true, hint: meshHintFixture })
      }
      if (url.includes('/api/auth/public-settings')) return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      if (url.endsWith('/api/auth/refresh')) return Response.json({ success: false, message: '刷新令牌无效或已过期' }, { status: 403 })
      return undefined
    },
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  await app.settle(650)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.calls, 1)
  assert.ok(app.logins[0][0].endsWith('/api/auth/login'))
  assert.equal(app.logins[0][1].username, 'fixture')
  assert.equal(app.logins[0][1].password, 'fixture-password')
  assert.equal(app.user.username, 'fixture')
})

test('after logout the connect page re-meshes and the login button becomes usable again', async t => {
  const fake = createFakeEasyTier()
  const app = await appHost(undefined, {
    easyTier: fake.fake,
    async fetch(url, init) {
      if (url.includes('/api/easytier/hint')) {
        if (!init.headers || !init.headers.Authorization) return new Response('{}', { status: 401 })
        return Response.json({ success: true, hint: meshHintFixture })
      }
      if (url.includes('/api/auth/public-settings')) return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } })
      if (url.endsWith('/api/auth/guest') && init.method === 'POST') {
        return Response.json({ success: true, accessToken: 'guest-token', refreshToken: 'guest-refresh', user: { id: 0, username: 'guest', role: 'guest' } })
      }
      return undefined
    },
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  assert.ok(app.submitButton().children.includes('登录'))
  app.clickText('游客')
  await app.settle(0)
  await app.submit()
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  app.logout()
  await app.settle(650)
  const button = app.submitButton()
  assert.equal(button.disabled, false, 'stays usable after logging out and re-meshing')
  assert.ok(button.children.includes('游客登录'))
  assert.equal(app.message(), undefined)
  assert.equal(app.guestLogins.some(([url]) => url.includes('127.0.0.1:19333')), false)
  assert.equal(app.requestLog.some(entry => entry.url.includes('127.0.0.1:19333') && (entry.body.includes('guest-refresh') || entry.authorization.includes('guest'))), false)
})

test('a 401 mesh hint renews the account and never requests a guest cookie', async t => {
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'expired-account', refreshToken: 'valid-refresh' }
  const authorizations = []
  const app = await appHost(previous, {
    easyTier: createFakeEasyTier().fake,
    autoMesh: true,
    refreshAccessToken: async () => 'renewed-account',
    fetch: async (url, init) => {
      if (url.endsWith('/api/easytier/hint')) {
        authorizations.push(init.headers?.Authorization)
        return init.headers?.Authorization === 'Bearer renewed-account'
          ? Response.json({ success: true, hint: meshHintFixture }) : new Response('{}', { status: 401 })
      }
    },
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  assert.deepEqual(authorizations, ['Bearer expired-account', 'Bearer renewed-account'])
  assert.equal(app.refreshCalls, 1)
  assert.equal(app.guestAuthCalls, 0)
  assert.equal(app.user?.role, 'user')
})

test('a blocked native start cannot delay the hard deadline or the original channel login', async t => {
  const fake = createFakeEasyTier({ gate: new Promise(() => {}) })
  const app = await appHost(undefined, {
    easyTier: fake.fake, deadlineMs: 60, autoMesh: true,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  assert.ok(app.submitButton().children.includes('组网中'))
  const before = app.nativeUrl('https://fixture.invalid/api/rooms')
  await app.settle(100)
  assert.ok(app.submitButton().children.includes('直接登录'))
  app.change('username', 'manual')
  app.change('password', 'manual-password')
  await app.submit()
  assert.equal(app.calls, 1)
  assert.equal(app.nativeUrl('https://fixture.invalid/api/rooms'), before)
  assert.equal(app.logins[0][0], 'https://fixture.invalid/api/auth/login')
})

test('one click re-detects after a login network failure past the mesh deadline', async t => {
  const app = await appHost(undefined, {
    easyTierSupported: true, autoMesh: true, deadlineMs: 60,
    login: () => Promise.reject(new TypeError('channel down')),
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  await app.settle(650)
  await app.settle(120)
  assert.ok(app.submitButton().children.includes('直接登录'))
  await app.submit()
  await app.settle(0)
  assert.ok(app.submitButton().children.includes('重新检测'))
  assert.equal(app.checked.length, 1)
  await app.submit()
  await app.settle(650)
  assert.equal(app.checked.length, 2, 'the first click must start a new detection')
})

test('a completed manual login survives a late saved-session result', async t => {
  let releaseResume
  const previous = { serverUrl: 'https://fixture.invalid', user: { ...fixtureUser, username: 'old-account' }, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(previous, {
    easyTier: createFakeEasyTier().fake, autoMesh: true, deadlineMs: 60,
    apiFetch: async url => url.endsWith('/api/auth/me')
      ? new Promise(resolve => { releaseResume = resolve }) : Response.json({ success: true, rooms: [] }),
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(100)
  assert.equal(typeof releaseResume, 'function')
  app.openTab('server')
  app.change('username', 'fixture')
  app.change('password', 'manual-password')
  await app.submit()
  assert.equal(app.user?.username, 'fixture')
  releaseResume(Response.json({ success: true, user: previous.user }))
  await app.settle(0)
  assert.equal(app.user?.username, 'fixture')
  assert.equal(app.tokens, 'fixture-token')
  assert.equal(JSON.parse(app.storage.get('zviewer-mobile-session')).user.username, 'fixture')
})

test('failed isolated mesh probes preserve the original single native channel during login', async t => {
  let releaseLogin
  const app = await appHost(undefined, {
    easyTier: createFakeEasyTier().fake, autoMesh: true,
    probe: async () => ({ ok: false, code: 'network' }),
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
    login: () => new Promise(resolve => { releaseLogin = resolve }),
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  await app.settle(650)
  const before = app.nativeUrl('https://fixture.invalid/api/rooms')
  app.change('username', 'fixture')
  app.change('password', 'manual-password')
  const login = app.submit()
  await app.settle(1800)
  assert.equal(app.nativeUrl('https://fixture.invalid/api/rooms'), before)
  releaseLogin(Response.json({ success: true, user: fixtureUser, accessToken: 'manual-token' }))
  await login
  assert.equal(app.tokens, 'manual-token')
  assert.equal(app.nativeUrl('https://fixture.invalid/api/rooms'), before)
})


test('a conflicting later mesh advertisement cannot strand a restored session on the login page', async t => {
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  let detections = 0
  const app = await appHost(previous, {
    easyTier: createFakeEasyTier().fake,
    fetch: async url => {
      if (url.endsWith('/api/auth/public-settings')) {
        detections += 1
        return Response.json({ success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: false } })
      }
    },
    apiFetch: async url => Response.json(url.endsWith('/api/rooms') ? { success: true, rooms: [] }
      : url.endsWith('/api/auth/me') ? { success: true, user: fixtureUser }
      : { success: true, settings: { roomCreationMode: 'admin-only', easytierAutoMesh: true } }),
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.user.username, fixtureUser.username)
  assert.equal(detections, 1)
  assert.ok(app.nativeUrl(previous.serverUrl + '/api/rooms').includes('/channel-'))
})


test('startup mesh loading offers immediate original-address session recovery', async t => {
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(previous, {
    autoMesh: true, easyTier: createFakeEasyTier({ gate: new Promise(() => {}) }).fake,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  const direct = app.find(n => n.type === 'button' && n.props.children === '直接使用原地址恢复')
  assert.ok(direct)
  direct.props.onClick()
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.user?.username, fixtureUser.username)
})

test('direct login aborts a pending guest hint request and starts no new one while in flight', async t => {
  const guestSignals = []
  let releaseLogin
  const app = await appHost(undefined, {
    easyTier: createFakeEasyTier().fake, autoMesh: true,
    fetch: async (url, init) => {
      if (url.endsWith('/api/auth/guest')) {
        guestSignals.push(init.signal)
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
      }
    },
    login: () => new Promise(resolve => { releaseLogin = resolve }),
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  await app.settle(650)
  assert.equal(guestSignals.length, 1)
  assert.equal(guestSignals[0].aborted, false)
  const login = app.submit()
  assert.equal(guestSignals[0].aborted, true, 'a late guest cookie must not replace the account cookie')
  await app.settle(5200)
  assert.equal(guestSignals.length, 1, 'the mesh retry must not sign in as guest during a manual login')
  releaseLogin(Response.json({ success: true, user: fixtureUser, accessToken: 'manual-token' }))
  await login
  assert.equal(app.tokens, 'manual-token')
})

test('a hint retry spanning a manual login never signs in as guest and later uses the account', async t => {
  const hints = []
  let guests = 0
  let releaseLogin
  const releaseHints = []
  const easy = createFakeEasyTier()
  const app = await appHost(undefined, {
    easyTier: easy.fake, autoMesh: true,
    fetch: async (url, init) => {
      if (url.endsWith('/api/auth/guest')) {
        guests += 1
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
      }
      if (url.endsWith('/api/easytier/hint')) {
        const authorization = init.headers?.Authorization
        hints.push(authorization)
        if (authorization) return Response.json({ success: true, hint: meshHintFixture })
        if (hints.length > 1) await new Promise(resolve => releaseHints.push(resolve))
        return new Response('{}', { status: 401 })
      }
    },
    login: () => new Promise(resolve => { releaseLogin = resolve }),
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  await app.settle(650)
  assert.equal(guests, 1)
  const login = app.submit()
  await app.settle(5200)
  releaseLogin(Response.json({ success: true, user: fixtureUser, accessToken: 'manual-token' }))
  await login
  for (const release of releaseHints) release()
  await app.settle(10_200)
  assert.equal(guests, 1, 'a late anonymous hint must not sign in as guest over the account')
  assert.equal(hints.at(-1), 'Bearer manual-token')
  assert.equal(easy.calls.start.length, 1)
  assert.equal(app.user?.username, 'fixture')
})

test('a mesh drop during session verification does not revive the dead direct entry', async t => {
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const easy = createFakeEasyTier()
  let releaseMe
  const app = await appHost(previous, {
    easyTier: easy.fake, autoMesh: true,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
    apiFetch: async url => url.endsWith('/api/auth/me')
      ? new Promise(resolve => { releaseMe = resolve }) : Response.json({ success: true, rooms: [] }),
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(100)
  assert.equal(typeof releaseMe, 'function')
  const stops = easy.calls.stop
  easy.setState({ state: 'stopped', forwardPort: 0 })
  await app.settle(3300)
  assert.ok(easy.calls.stop > stops, 'the drop must have been noticed')
  assert.equal(app.find(n => n.type === 'button' && n.props.children === '直接使用原地址恢复'), undefined)
})

test('startup recovery hides the direct entry while the meshed session is being verified', async t => {
  let releaseMe
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(previous, {
    easyTier: createFakeEasyTier().fake, autoMesh: true,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
    apiFetch: async url => url.endsWith('/api/auth/me')
      ? new Promise(resolve => { releaseMe = resolve }) : Response.json({ success: true, rooms: [] }),
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(100)
  assert.equal(typeof releaseMe, 'function')
  assert.equal(app.find(n => n.type === 'button' && n.props.children === '直接使用原地址恢复'), undefined)
  releaseMe(Response.json({ success: true, user: fixtureUser }))
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
})

test('hint renewal carries the renewed account into startup restore without a saved password', async t => {
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'expired-account', refreshToken: 'valid-refresh' }
  const app = await appHost(previous, {
    easyTier: createFakeEasyTier().fake, autoMesh: true,
    refreshAccessToken: async () => 'renewed-account',
    apiFetch: async (url, init) => url.endsWith('/api/auth/me')
      ? init.headers?.Authorization === 'Bearer renewed-account'
        ? Response.json({ success: true, user: fixtureUser }) : new Response('{}', { status: 401 })
      : Response.json({ success: true, rooms: [] }),
    fetch: async (url, init) => url.endsWith('/api/easytier/hint')
      ? init.headers?.Authorization === 'Bearer renewed-account'
        ? Response.json({ success: true, hint: meshHintFixture }) : new Response('{}', { status: 401 })
      : undefined,
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(100)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.tokens, 'renewed-account')
  assert.equal(app.calls, 0)
  assert.equal(app.guestAuthCalls, 0)
})

test('disconnecting asks first; cancelling keeps the session', async t => {
  const app = await appHost()
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  await app.settle(650)
  await app.submit()
  await app.settle(0)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'), 'login moves to the room list')
  app.openTab('server')
  app.clickRow('断开并更换服务器')
  assert.ok(app.user)
  app.clickText('取消')
  assert.ok(app.user)
  assert.equal(app.find(n => n.type === 'button' && n.props.children === '断开'), undefined)
  app.logout()
  assert.equal(app.user, null)
  assert.ok(app.field('server-url'), 'disconnecting returns to the connection form')
})

test('switching servers while signed in signs out first and then uses the saved server', async t => {
  const app = await appHost(undefined, { saved: [candidate], policy: () => true, selectServer: async raw => raw.replace(/\/$/, '') })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'typed-password')
  await app.settle(650)
  await app.submit()
  app.openTab('server')
  app.selectCandidate(candidate.resolvedUrl)
  assert.ok(app.user, 'nothing changes before the confirmation')
  assert.ok(app.find(n => n.type === 'p' && String(n.props.children).includes(candidate.resolvedUrl)), 'the dialog names the target address')
  await app.clickText('切换')
  await app.settle(0)
  assert.equal(app.user, null)
  assert.equal(app.field('server-url').value, candidate.address)
  assert.equal(app.field('password').value, 'fixture-password')
  await app.settle(650)
  await app.submit()
  assert.equal(app.logins.at(-1)[0], candidate.resolvedUrl + '/api/auth/login')
})

test('a cancelled login returns to the previous state without reporting an error', async t => {
  const app = await appHost(undefined, {
    fetch: (url, init) => url.endsWith('/api/auth/login') ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))) : undefined,
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  await app.settle(650)
  const login = app.submit()
  assert.equal(app.submitButton().disabled, true)
  app.clickText('取消连接')
  await login
  await app.settle(0)
  assert.equal(app.message(), undefined)
  assert.ok(app.submitButton().children.includes('登录'))
  assert.equal(app.field('password').value, 'fixture-password')
})

test('switching tabs keeps the typed values and neither restarts detection nor the mesh', async t => {
  const easy = createFakeEasyTier({ gate: new Promise(() => {}) })
  const app = await appHost(undefined, {
    easyTier: easy.fake, autoMesh: true,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture')
  await app.settle(650)
  assert.equal(easy.calls.start.length, 1)
  for (const tab of ['rooms', 'settings', 'server']) { app.openTab(tab); await app.settle(0) }
  assert.equal(app.field('username').value, 'fixture')
  assert.ok(app.submitButton().children.includes('组网中'))
  assert.equal(app.checked.length, 1)
  assert.equal(easy.calls.start.length, 1)
})

test('signing in while reading the settings does not pull the user away', async t => {
  let releaseLogin
  const app = await appHost(undefined, { login: () => new Promise(resolve => { releaseLogin = resolve }) })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture'); app.change('password', 'fixture-password')
  await app.settle(650)
  const login = app.submit()
  await app.settle(0)
  app.openTab('settings')
  releaseLogin(Response.json({ success: true, user: fixtureUser, accessToken: 'manual-token' }))
  await login
  await app.settle(0)
  assert.ok(app.user)
  assert.equal(app.find(n => n.type === 'button' && n.props['aria-current'] === 'page').props['data-tab'], 'settings')
  app.openTab('rooms')
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
})

test('the address cannot be edited while a session is being restored', async t => {
  const previous = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
  const app = await appHost(previous, {
    autoMesh: true, easyTier: createFakeEasyTier({ gate: new Promise(() => {}) }).fake,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  app.openTab('server')
  assert.equal(app.field('server-url').disabled, true)
  assert.equal(app.field('address-mode').disabled, true)
  for (const id of ['username', 'password']) assert.equal(app.field(id).disabled, true, id)
  for (const text of ['账号', '游客']) assert.equal(app.find(n => n.type === 'button' && n.props.children === text).props.disabled, true, text)
  assert.ok(app.find(n => n.props?.className === 'mx-row-s' && String(n.props.children).includes('用 fixture 自动登录')), 'the status names the account')
  assert.equal(app.submitButton().disabled, true)
  await app.loginDirectly()
  assert.equal(app.user?.username, fixtureUser.username, 'the direct entry restores the saved session')
})

// 恢复会话改走原地址后，结果出来前不能先跳到登录表单再跳回来。
const previousSession = { serverUrl: 'https://fixture.invalid', user: fixtureUser, accessToken: 'old-access', refreshToken: 'old-refresh' }
async function restoringApp(t, options = {}) {
  let releaseMe
  const app = await appHost(previousSession, {
    autoMesh: true, easyTier: createFakeEasyTier({ gate: new Promise(() => {}) }).fake,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
    apiFetch: async url => url.endsWith('/api/auth/me') ? new Promise(resolve => { releaseMe = resolve }) : Response.json({ success: true, rooms: [] }),
    ...options,
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(0)
  return { app, release: response => releaseMe(response), pending: () => typeof releaseMe === 'function' }
}
const directEntry = app => app.find(n => n.type === 'button' && n.props.children === '直接使用原地址恢复')
function assertStillWaiting(app) {
  assert.equal(app.tab(), 'rooms')
  assert.ok(app.waiting())
  assert.equal(app.field('server-url'), undefined, 'the login form must not flash')
  assert.equal(directEntry(app), undefined)
}

test('direct recovery stays on the rooms page until it succeeds', async t => {
  const { app, release, pending } = await restoringApp(t)
  directEntry(app).props.onClick()
  assertStillWaiting(app)
  await app.settle(20)
  assert.ok(pending())
  assertStillWaiting(app)
  release(Response.json({ success: true, user: fixtureUser }))
  await app.settle(0)
  assert.equal(app.tab(), 'rooms')
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.user.username, fixtureUser.username)
})

test('a failed direct recovery opens the login form with the reason', async t => {
  const { app, release } = await restoringApp(t, { readPassword: async () => '' })
  directEntry(app).props.onClick()
  await app.settle(20)
  assertStillWaiting(app)
  release(new Response('{}', { status: 401 }))
  await app.settle(0)
  assert.equal(app.tab(), 'server')
  assert.equal(app.message(), '上次的登录状态已失效，请重新输入密码登录')
  assert.equal(app.field('server-url').disabled, false)
  assert.equal(app.user, null)
  app.change('username', 'fixture')
  app.openTab('rooms')
  assert.equal(app.waiting(), false, 'clearing the error does not bring the waiting page back')
})

test('changing the address cancels a direct recovery and its late result is ignored', async t => {
  const { app, release } = await restoringApp(t)
  directEntry(app).props.onClick()
  await app.settle(20)
  app.openTab('server')
  assert.ok(app.find(n => n.props?.className === 'mx-row-t' && n.props.children === '正在恢复上次的连接'))
  app.change('server-url', 'https://elsewhere.invalid')
  await app.settle(0)
  assert.equal(app.tab(), 'server')
  release(Response.json({ success: true, user: fixtureUser }))
  await app.settle(0)
  assert.equal(app.user, null)
  assert.equal(app.field('server-url').value, 'https://elsewhere.invalid')
  app.openTab('rooms')
  assert.equal(app.waiting(), false)
})

test('the automatic fallback after the mesh deadline does not flash the login form either', async t => {
  const { app, release, pending } = await restoringApp(t, { deadlineMs: 60 })
  await app.settle(100)
  assert.ok(pending())
  assertStillWaiting(app)
  release(Response.json({ success: true, user: fixtureUser }))
  await app.settle(0)
  assert.equal(app.tab(), 'rooms')
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
})

// 组网断开、服务器 5xx 和 https 组网：按真实流程运行，不比对源码文字。
const isMeshSwitch = entry => entry[0].includes('127.0.0.1:19333')
async function meshReadyApp(t, options = {}, hint = meshHintFixture) {
  const mesh = createFakeEasyTier()
  const app = await appHost(undefined, {
    autoMesh: true, easyTier: mesh.fake,
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint }) : undefined,
    ...options,
  })
  t.after(() => app.cleanup())
  app.change('server-url', 'https://fixture.invalid')
  app.change('username', 'fixture')
  app.change('password', 'fixture-password')
  await app.settle(650)
  assert.equal(app.badge()?.props.children, '组网完成')
  return { app, mesh }
}

test('leaving a room after the ready mesh dropped stays on the original address', async t => {
  const { app, mesh } = await meshReadyApp(t)
  app.setPath('/room/fixture-room')
  await app.settle(0)
  await app.submit()
  await app.settle(0)
  assert.ok(app.user)
  mesh.setState({ state: 'error', forwardPort: 0 })
  await sleep(3300)
  app.setPath('/')
  await app.settle(0)
  assert.equal(app.applied.some(isMeshSwitch), false, 'the dead mesh address must not be used')
  await sleep(5400)
  await app.settle(0)
  assert.equal(app.applied.some(isMeshSwitch), true, 'the healed mesh is used again')
})

test('a login that succeeded enters the rooms even if switching to the mesh fails', async t => {
  const { app } = await meshReadyApp(t, { apply: async url => { if (isMeshSwitch([url])) throw new Error('fixture switch failure') } })
  await app.submit()
  await app.settle(0)
  assert.equal(app.applied.some(isMeshSwitch), true)
  assert.ok(app.user)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.message(), undefined)
})

test('signing in while inside a room keeps the ready mesh for after leaving it', async t => {
  const { app } = await meshReadyApp(t)
  app.setPath('/room/fixture-room')
  await app.settle(0)
  await app.submit()
  await app.settle(0)
  assert.ok(app.user)
  assert.equal(app.applied.some(isMeshSwitch), false)
  app.setPath('/')
  await app.settle(0)
  assert.equal(app.applied.some(isMeshSwitch), true)
})

for (const failing of ['me', 'refresh']) for (const autoMesh of [false, true]) {
  test(`a 5xx from ${failing} during restore keeps the session${autoMesh ? ' (mesh)' : ''}`, async t => {
    const answer = async url => {
      if (url.endsWith('/api/auth/me')) return new Response('', { status: failing === 'me' ? 502 : 401 })
      if (url.endsWith('/api/auth/refresh')) return new Response('', { status: 503 })
      if (url.endsWith('/api/easytier/hint')) return Response.json({ success: true, hint: meshHintFixture })
      return undefined
    }
    const app = await appHost(previousSession, {
      autoMesh, easyTierSupported: autoMesh, ...(autoMesh ? { easyTier: createFakeEasyTier().fake } : {}),
      saved: [{ ...candidate, address: 'https://fixture.invalid', resolvedUrl: 'https://fixture.invalid' }],
      fetch: answer, apiFetch: async url => await answer(String(url)) ?? Response.json({ success: true, rooms: [] }),
    })
    t.after(() => app.cleanup())
    await app.mount()
    await app.settle(650)
    assert.equal(app.waiting(), false)
    assert.equal(JSON.parse(app.storage.get('zviewer-mobile-session')).refreshToken, previousSession.refreshToken)
    assert.equal(app.calls, 0, 'the saved password is not sent to a failing server')
  })
}

test('an https mesh waiting on the login page is watched through the native probe and not restarted', async t => {
  const probes = []
  const { mesh } = await meshReadyApp(t, {
    probe: async (url, allow) => { probes.push([url, allow]); return { ok: true, code: 'response', status: 200 } },
    fetch: async url => {
      if (url.includes('127.0.0.1:19333')) throw new TypeError('certificate rejected by the WebView')
      return url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: { ...meshHintFixture, scheme: 'https' } }) : undefined
    },
  })
  const before = probes.length, stops = mesh.calls.stop
  await sleep(19_000)
  assert.equal(mesh.calls.start.length, 1)
  assert.equal(mesh.calls.stop, stops)
  assert.ok(probes.slice(before).filter(([url, allow]) => url === 'https://127.0.0.1:19333' && allow).length >= 2)
})

for (const policyDelay of [0, 3, 30]) {
  test(`a saved session restored over the ready mesh enters the rooms (native delay ${policyDelay} ms)`, async t => {
    const app = await appHost(previousSession, {
      autoMesh: true, easyTier: createFakeEasyTier().fake, policyDelay,
      fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
    })
    t.after(() => app.cleanup())
    await app.mount()
    for (let i = 0; i < 200; i += 1) await app.settle(2) // 状态一变就重新渲染，和真实 React 一样
    assert.ok(app.find(n => n.props?.className === 'rooms-view'))
    assert.equal(app.waiting(), false)
    assert.equal(app.message(), undefined)
    assert.equal(app.calls, 0)
    assert.equal(app.applied.filter(isMeshSwitch).length, 1, 'only one switch to the mesh')
    assert.ok(app.nativeUrl('https://fixture.invalid/api/rooms').startsWith('http://127.0.0.1:19000/'))
    assert.equal(app.boundTarget, 'http://127.0.0.1:19333')
  })
}

test('a failed switch to the mesh during restore still enters the rooms', async t => {
  const app = await appHost(previousSession, {
    autoMesh: true, easyTier: createFakeEasyTier().fake,
    apply: async url => { if (isMeshSwitch([url])) throw new Error('fixture switch failure') },
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
  })
  t.after(() => app.cleanup())
  await app.mount()
  await app.settle(650)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'))
  assert.equal(app.message(), undefined)
  assert.ok(app.user)
})

async function restoreUntilMeshSwitch(t) {
  let releaseSwitch
  const gate = new Promise(resolve => { releaseSwitch = resolve })
  const app = await appHost(previousSession, {
    autoMesh: true, easyTier: createFakeEasyTier().fake,
    apply: async url => { if (isMeshSwitch([url])) await gate },
    fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
  })
  t.after(() => app.cleanup())
  await app.mount()
  for (let i = 0; i < 200 && !app.applied.some(isMeshSwitch); i += 1) await app.settle(2)
  assert.ok(app.applied.some(isMeshSwitch), 'the switch must have started')
  await app.settle(5)
  return { app, releaseSwitch }
}

test('a restored session leaves the login form before the mesh switch finishes', async t => {
  const { app, releaseSwitch } = await restoreUntilMeshSwitch(t)
  assert.ok(app.find(n => n.props?.className === 'rooms-view'), 'no window to pick another server during the switch')
  assert.equal(app.field('server-url'), undefined)
  releaseSwitch()
  await app.settle(20)
  assert.equal(app.boundTarget, 'http://127.0.0.1:19333')
})

test('disconnecting during the mesh switch does not bring the old session back', async t => {
  const { app, releaseSwitch } = await restoreUntilMeshSwitch(t)
  app.logout()
  await app.settle(5)
  releaseSwitch()
  await app.settle(50)
  assert.equal(app.user, null)
  assert.equal(app.storage.has('zviewer-mobile-session'), false)
  assert.equal(app.find(n => n.props?.className === 'rooms-view'), undefined)
  assert.notEqual(app.boundTarget, 'http://127.0.0.1:19333')
})

for (const [settingsDelay, policyDelay] of [[20, 3], [20, 30], [150, 30]]) {
  test(`server settings cut off by the mesh switch are loaded again (request ${settingsDelay} ms, switch ${policyDelay} ms)`, async t => {
    const app = await appHost(previousSession, {
      autoMesh: true, easyTier: createFakeEasyTier().fake, policyDelay, settingsDelay,
      fetch: async url => url.endsWith('/api/easytier/hint') ? Response.json({ success: true, hint: meshHintFixture }) : undefined,
    })
    t.after(() => app.cleanup())
    await app.mount()
    for (let i = 0; i < 200; i += 1) await app.settle(2)
    await app.settle(settingsDelay * 2)
    assert.equal(app.boundTarget, 'http://127.0.0.1:19333')
    assert.equal(app.settingsLoaded, true, 'permissions such as adding movies depend on these settings')
  })
}
