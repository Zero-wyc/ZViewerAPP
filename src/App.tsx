import { FormEvent, lazy, Suspense, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowRight,
  Cast,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Globe2,
  LockKeyhole,
  LogIn,
  MonitorPlay,
  Music2,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  UserRound,
  UsersRound,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { useNativeBack } from './mobile/useNativeBack'
import { BilibiliAccount } from './mobile/BilibiliAccount'
import { AppIcon } from './mobile/AppIcon'
import { MobileAppearance } from './mobile/MobileAppearance'
import { AboutApp } from './mobile/AboutApp'
import { startEmbeddedProxy } from './platform/bilibiliProxy'
import { isGlobalAppearanceRuntime } from './platform/runtime'
import { useScreenShareCapabilities } from './mobile/useScreenShareCapabilities'
import { easyTier } from './platform/easytier'
import { readServerPolicy, saveServerPolicy } from './platform/serverConnection'
import { statusMessage, useConnectionFlow, type Room, type RoomMode } from './mobile/useConnectionFlow'

const MobileRoom = lazy(() => import('./mobile/MobileRoom'))

export default function App() {
  useEffect(() => { void startEmbeddedProxy() }, [])
  const navigate = useNavigate()
  const location = useLocation()
  const flow = useConnectionFlow()
  const {
    socket, connected, screen, setScreen, serverUrl, setServerUrl, addressMode, setAddressMode,
    allowUntrusted, setAllowUntrusted, selectedAddress, setSelectedAddress, savedServers, setSavedServers,
    serverMenuOpen, setServerMenuOpen, selectedCandidateId, setSelectedCandidateId,
    pendingDeleteId, setPendingDeleteId, readingSavedPassword, mode, setMode, username,
    setUsername, password, setPassword, showPassword, setShowPassword, session, rooms,
    loading, roomsLoading, openingRoom, setOpeningRoom, restoring, publicSettings, error,
    setError, connectPhase, meshAdvertised, meshCompleted, canCreateRoom, loadRooms,
    handleLogin, handleDirectMeshLogin, applySavedServer, clearServerSelection,
    deleteSavedServer, resetConnection, cancelConnection, cancelPasswordRead, candidateAllowsUntrusted,
  } = flow
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [roomName, setRoomName] = useState('')
  const [roomPassword, setRoomPassword] = useState('')
  const [maxViewers, setMaxViewers] = useState(10)
  const [requireApproval, setRequireApproval] = useState(false)
  const [roomMode, setRoomMode] = useState<RoomMode>('watch-together')
  const screenShareCapability = useScreenShareCapabilities()
  const activeRoomId = location.pathname.startsWith('/room/') ? decodeURIComponent(location.pathname.slice(6)) : null

  useNativeBack(() => {
    if (activeRoomId) window.dispatchEvent(new Event('mobile-room-back'))
    else if (createOpen) setCreateOpen(false)
    else if (screen === 'rooms') navigate('/')
  }, Boolean(activeRoomId || createOpen))

  useEffect(() => {
    if (!activeRoomId) {
      setOpeningRoom(null)
      if (session && !restoring) socket?.connect()
      if (session && !restoring) void loadRooms()
    }
  }, [activeRoomId, socket])

  const handleOpenRoom = async (room: Room) => {
    if (!session) return
    setOpeningRoom(room.roomId)
    setError('')
    try {
      navigate('/room/' + encodeURIComponent(room.roomId), { state: { name: room.name, hasPassword: room.hasPassword } })
    } catch (openError) {
      setError(statusMessage(openError))
      setOpeningRoom(null)
    }
  }

  const handleCreateRoom = async (event: FormEvent) => {
    event.preventDefault()
    if (!session || !canCreateRoom) return
    if (!Number.isFinite(maxViewers) || maxViewers < 1 || maxViewers > 100) {
      setError('房间人数必须在 1 到 100 之间')
      return
    }
    setCreating(true)
    setError('')
    try {
      const response = await new Promise<{
        success: boolean
        data?: { roomId: string; mode?: RoomMode }
        message?: string
      }>((resolve, reject) => {
        if (!socket?.connected) { reject(new Error('正在连接服务器，请稍后重试')); return }
        socket.timeout(15000).emit(
          'create-room',
          {
            name: roomName.trim() || undefined,
            password: roomPassword.trim() || undefined,
            maxViewers,
            requireApproval,
            mode: roomMode,
          },
          (timeoutError: Error | null, ack: {
            success: boolean
            data?: { roomId: string; mode?: RoomMode }
            message?: string
          }) => {
            if (timeoutError) { reject(new Error('创建房间超时，请刷新列表确认结果')); return }
            resolve(ack)
          },
        )
      })
      const roomId = response.data?.roomId
      if (!response.success || !roomId) throw new Error(response.message || '创建房间失败')
      setCreateOpen(false)
      setRoomName('')
      setRoomPassword('')
      setRequireApproval(false)
      setOpeningRoom(roomId)
      navigate('/room/' + encodeURIComponent(roomId), { state: { asHost: true, name: roomName.trim() } })
    } catch (createError) {
      setError(statusMessage(createError))
      setOpeningRoom(null)
    } finally {
      setCreating(false)
    }
  }
  const globalAppearance = isGlobalAppearanceRuntime()
  const roomContent = activeRoomId && session && !restoring ? (
    <Suspense fallback={<main className="mobile-loading"><RefreshCw className="spin" /><span>正在打开房间</span></main>}>
      <MobileRoom key={activeRoomId} roomId={activeRoomId}
        onLeave={() => navigate('/', { replace: true })} />
    </Suspense>
  ) : null
  if (roomContent && !globalAppearance) return roomContent

  return (
    <MobileAppearance global={globalAppearance} room={!!roomContent}>
      {restoring && !roomContent ? (
        <main className="mobile-loading" role="status" aria-live="polite">
          <RefreshCw className="spin" size={28} />
          <span>正在恢复服务器连接</span>
          {connectPhase === 'meshing' && <button type="button" className="secondary-button" onClick={handleDirectMeshLogin}>直接使用原地址恢复</button>}
        </main>
      ) : roomContent || <>
      <header className="brand-bar">
        <BilibiliAccount />
        <div className="brand-identity"><AppIcon /><div>
          <div className="brand-name">ZViewer</div>
          <div className="brand-subtitle">移动端</div>
        </div></div>
        <div className={`connection-pill ${connected ? 'is-connected' : ''}`} role="status"
          aria-label={restoring ? '正在连接服务器' : connected ? '服务器已连接' : '服务器未连接'}
          title={`${restoring ? '正在连接服务器' : connected ? '服务器已连接' : '服务器未连接'}${session && readServerPolicy(session.serverUrl) ? ' · 证书例外' : ''}`}>
          {connected ? <Wifi size={20} aria-hidden="true" /> : <WifiOff size={20} aria-hidden="true" />}
        </div>
      </header>
      <AboutApp />

      {screen === 'connect' ? (
        <section className="connect-view">
          <div className="intro-copy">
            <h1>连接服务器</h1>
          </div>

          <form className="login-panel" onSubmit={handleLogin}>
            <div className="field-label-row">
              <label className="field-label" htmlFor="server-url">服务端地址</label>
              {meshAdvertised && easyTier.supported() && (
                <span className={`mesh-badge${meshCompleted ? ' is-done' : ''}`} role="status">
                  {meshCompleted ? '组网完成' : '自动组网'}
                </span>
              )}
            </div>
            <div className="input-shell">
              <Server size={19} />
              <input
                id="server-url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="例如 192.168.1.10:3333"
                value={serverUrl}
                disabled={loading}
                onChange={(event) => { clearServerSelection(); setServerUrl(event.target.value); setAllowUntrusted(readServerPolicy(event.target.value)) }}
              />
              <button className="icon-button server-candidate-toggle" type="button" aria-label="选择已保存的服务器"
                aria-expanded={serverMenuOpen} disabled={loading}
                onClick={() => { setServerMenuOpen(!serverMenuOpen); setPendingDeleteId(null) }}>
                <ChevronDown size={19} aria-hidden="true" />
              </button>
            </div>
            {serverMenuOpen && (
              <ul className="server-candidates">
                {!savedServers.length && <li className="server-candidates-empty">暂无已保存的服务器，登录成功后会自动保存</li>}
                {savedServers.map(entry => {
                  const selected = selectedCandidateId === entry.id
                  return (
                    <li className="server-candidate" key={entry.id}>
                      {pendingDeleteId === entry.id ? (
                        <div className="server-candidate-confirm">
                          <span>删除后不再保存此服务器的账号密码</span>
                          <button type="button" disabled={loading} onClick={() => deleteSavedServer(entry.id)}>删除</button>
                          <button type="button" disabled={loading} onClick={() => setPendingDeleteId(null)}>取消</button>
                        </div>
                      ) : (
                        <>
                          <button className="server-candidate-main" type="button" aria-pressed={selected}
                            disabled={loading} onClick={() => applySavedServer(entry)}>
                            <span>{entry.resolvedUrl}</span>
                            <small className="server-candidate-meta">
                              {entry.loginMode === 'guest' ? '游客' : `账号 ${entry.username}`}
                              {candidateAllowsUntrusted(entry) && ' · 证书例外'}
                            </small>
                            {selected && <Check size={17} aria-hidden="true" />}
                          </button>
                          <button className="icon-button server-candidate-delete" type="button" disabled={loading}
                            aria-label={`删除 ${entry.resolvedUrl} 的保存信息`} onClick={() => setPendingDeleteId(entry.id)}>
                            <Trash2 size={17} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            <label className="field-label" htmlFor="address-mode">连接模式</label>
            <div className="input-shell connection-mode-field">
              <Globe2 size={19} aria-hidden="true" />
              <select id="address-mode" value={addressMode} disabled={loading} onChange={event => { clearServerSelection(); setAddressMode(event.target.value as 'auto' | 'custom') }}>
                <option value="auto">自动（优先 HTTPS）</option><option value="custom">自定义完整地址</option>
              </select>
              <ChevronDown size={18} aria-hidden="true" />
            </div>
            <label className="connection-certificate-option"><input type="checkbox" checked={allowUntrusted} disabled={loading} onChange={event => { clearServerSelection(); setAllowUntrusted(event.target.checked) }} /><span>允许此服务器使用不受信任的证书</span></label>
            {allowUntrusted && <p className="field-label connection-certificate-note">仅为当前服务器启用证书例外；独立语音服务器仍验证证书。</p>}
            {selectedAddress && <p className="field-label">连接地址：{selectedAddress}</p>}
            <div className="mode-switch" role="tablist" aria-label="登录方式">
              <button
                type="button"
                className={mode === 'account' ? 'active' : ''}
                onClick={() => setMode('account')}
              >
                <UserRound size={17} />账号登录
              </button>
              <button
                type="button"
                className={mode === 'guest' ? 'active' : ''}
                onClick={() => setMode('guest')}
              >
                <Globe2 size={17} />游客进入
              </button>
            </div>

            {mode === 'account' ? (
              <div className="credential-fields">
                <label className="field-label" htmlFor="username">用户名</label>
                <div className="input-shell">
                  <UserRound size={19} />
                  <input
                    id="username"
                    autoCapitalize="none"
                    autoComplete="username"
                    placeholder="用户名"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </div>
                <label className="field-label" htmlFor="password">密码</label>
                <div className="input-shell">
                  <LockKeyhole size={19} />
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="密码"
                    value={password}
                    onChange={(event) => { cancelPasswordRead(); setPassword(event.target.value) }}
                  />
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                  </button>
                </div>
              </div>
            ) : (
              <div className="guest-note">
                <ShieldCheck size={22} />
                <div>
                  <strong>以 guest 身份进入</strong>
                  <span>可以浏览和加入房间，部分管理功能不可用。</span>
                </div>
              </div>
            )}

            {error && <div className="error-banner">{error}</div>}

            <button className="primary-button" type="submit"
              disabled={loading || readingSavedPassword || connectPhase === 'detecting'}>
              {loading || connectPhase === 'detecting' || connectPhase === 'meshing'
                ? <RefreshCw className="spin" size={19} />
                : connectPhase === 'ready' ? <LogIn size={19} /> : <RefreshCw size={19} />}
              {loading ? '正在连接'
                : connectPhase === 'detecting' ? '检测中'
                : connectPhase === 'meshing' ? '组网中'
                : connectPhase === 'ready'
                  ? (mode === 'guest' ? '游客登录' : '登录并选择房间')
                  : '连接并检测'}
              {!loading && connectPhase === 'ready' && <ArrowRight size={19} />}
            </button>
            {connectPhase === 'meshing' && !loading && (
              <button className="field-label" type="button" onClick={handleDirectMeshLogin}>
                直接使用原地址登录
              </button>
            )}
            {loading && <button type="button" className="field-label" onClick={cancelConnection}>取消连接</button>}
          </form>

          <div className="security-note">
            <ShieldCheck size={16} aria-hidden="true" /><span>推荐使用 HTTPS 服务地址；局域网测试可使用 HTTP。</span>
          </div>
        </section>
      ) : (
        <section className="rooms-view">
          <div className="rooms-toolbar">
            <button className="icon-button back-button" type="button" onClick={resetConnection} aria-label="更换服务器">
              <ArrowLeft size={21} />
            </button>
            <div className="server-summary">
              <span>{session?.user.username}</span>
              <small>{session?.serverUrl}</small>
              {session && readServerPolicy(session.serverUrl) && <button type="button" className="text-xs" onClick={() => { saveServerPolicy(session.serverUrl, false); setAllowUntrusted(false); setSelectedAddress(''); resetConnection() }}>证书例外已启用 · 撤销并断开</button>}
            </div>
            <button
              className="icon-button refresh-button"
              type="button"
              onClick={() => void loadRooms()}
              disabled={roomsLoading}
              aria-label="刷新房间"
            >
              <RefreshCw className={roomsLoading ? 'spin' : ''} size={20} />
            </button>
          </div>

          {session?.user.role !== 'guest' && !canCreateRoom && (
            <div className="permission-note">服务器当前仅允许管理员创建房间，请在后台开启“所有用户”权限。</div>
          )}

          {error && <div className="error-banner room-error">{error}</div>}

          <div className="rooms-group">
          <div className="rooms-heading">
            <div>
              <span className="eyebrow">在线放映室</span>
              <h1>选择房间</h1>
            </div>
            <div className="rooms-heading-actions">
              {session?.user.role !== 'guest' && (
                <button
                  className="create-room-button"
                  type="button"
                  disabled={!canCreateRoom}
                  onClick={() => setCreateOpen(true)}
                  title={canCreateRoom ? '创建房间' : '服务器当前仅允许管理员创建房间'}
                >
                  <Plus size={18} />
                  创建
                </button>
              )}
              <span className="room-count">{rooms.length}</span>
            </div>
          </div>

          <div className="room-list">
            {roomsLoading && rooms.length === 0 ? (
              <div className="empty-state"><RefreshCw className="spin" size={28} /><span>正在获取房间</span></div>
            ) : rooms.length === 0 ? (
              <div className="empty-state"><UsersRound size={30} /><strong>当前没有开放房间</strong><span>稍后刷新，或由管理员创建房间。</span></div>
            ) : (
              rooms.map((room) => (
                <button
                  className="room-row"
                  key={room.roomId}
                  type="button"
                  onClick={() => void handleOpenRoom(room)}
                  disabled={openingRoom !== null}
                >
                  <div className={`room-status ${room.sharerOnline ? 'online' : ''}`}>
                    {room.sharerOnline ? <CheckCircle2 size={20} /> : <UsersRound size={20} />}
                  </div>
                  <div className="room-copy">
                    <div className="room-title-line">
                      <strong>{room.name || `房间 ${room.roomId}`}</strong>
                      {room.hasPassword && <LockKeyhole size={14} />}
                    </div>
                    <div className="room-meta">
                      <span>{room.mode === 'screen-share' ? '屏幕共享' : room.mode === 'listen-together' ? '一起听' : '同步观影'}</span>
                      <span>{room.viewerCount}/{room.maxViewers} 人</span>
                      {room.requireApproval && <span>需批准</span>}
                    </div>
                  </div>
                  {openingRoom === room.roomId ? <RefreshCw className="spin" size={20} /> : <ArrowRight size={20} />}
                </button>
              ))
            )}
          </div>
          </div>

        </section>
      )}
      {screen === 'rooms' && createOpen && (
        <div className="sheet-backdrop" role="presentation" onClick={() => !creating && setCreateOpen(false)}>
          <form className="create-sheet" role="dialog" aria-modal="true" aria-labelledby="create-room-title" onSubmit={handleCreateRoom} onClick={(event) => event.stopPropagation()}>
            <div className="sheet-header">
              <div>
                <span className="eyebrow">新的放映室</span>
                <h2 id="create-room-title">创建房间</h2>
              </div>
              <button className="icon-button" type="button" disabled={creating} onClick={() => setCreateOpen(false)} aria-label="关闭">
                <X size={21} />
              </button>
            </div>

            <label className="field-label" htmlFor="room-name">房间名称</label>
            <div className="input-shell compact-input">
              <UsersRound size={18} />
              <input id="room-name" value={roomName} onChange={(event) => setRoomName(event.target.value)} placeholder="留空将自动生成" maxLength={80} />
            </div>

            <span className="field-label mode-label">房间模式</span>
            <div className="room-mode-grid">
              <button type="button" className={roomMode === 'watch-together' ? 'active' : ''} onClick={() => setRoomMode('watch-together')}>
                <MonitorPlay size={20} /><span>一起看</span>
              </button>
              {screenShareCapability?.video && <button type="button" className={roomMode === 'screen-share' ? 'active' : ''} onClick={() => setRoomMode('screen-share')}>
                <Cast size={20} /><span>投屏</span>
              </button>}
              <button type="button" className={roomMode === 'listen-together' ? 'active' : ''} onClick={() => setRoomMode('listen-together')}>
                <Music2 size={20} /><span>一起听</span>
              </button>
            </div>

            <div className="create-form-grid">
              <div>
                <label className="field-label" htmlFor="room-password">房间密码</label>
                <div className="input-shell compact-input">
                  <LockKeyhole size={18} />
                  <input id="room-password" type="password" value={roomPassword} onChange={(event) => setRoomPassword(event.target.value)} placeholder="可选" />
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="max-viewers">人数上限</label>
                <div className="input-shell compact-input">
                  <UsersRound size={18} />
                  <input id="max-viewers" type="number" min="1" max="100" value={maxViewers} onChange={(event) => setMaxViewers(Number(event.target.value))} />
                </div>
              </div>
            </div>

            <label className="approval-row">
              <span><strong>入房需要批准</strong><small>观众加入前由房主确认</small></span>
              <input type="checkbox" checked={requireApproval} onChange={(event) => setRequireApproval(event.target.checked)} />
              <span className="switch-track" aria-hidden="true"><span /></span>
            </label>

            <button className="primary-button sheet-submit" type="submit" disabled={creating || !connected}>
              {creating ? <RefreshCw className="spin" size={19} /> : <Plus size={19} />}
              {creating ? '正在创建' : '创建并进入房间'}
              {!creating && <ArrowRight size={19} />}
            </button>
          </form>
        </div>
      )}
      </>}
    </MobileAppearance>
  )
}
