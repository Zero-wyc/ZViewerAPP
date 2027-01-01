import { useRoomDisplayName } from '@/modules/room/hooks/useRoomDisplayName'
import { useRoomMoviePermission } from '@/modules/room/hooks/useRoomMoviePermission'
import { canRequestMovie } from '@/store/moviePermission'
import { usePosterRefresh } from '@/hooks/usePosterRefresh'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { useSocket, reconnectSocket } from '@/hooks/useSocket'
import { useRoomStore } from '@/store/roomStore'
import { useAuthStore } from '@/store/authStore'
import { canRoomViewerPerform, useSystemSettingsStore } from '@/store/systemSettingsStore'
import { WatchTogetherPanel } from '@/modules/room/watch-together/WatchTogetherPanel'
import { usePlayerRemountKey } from '@/modules/room/watch-together/usePlayerRemountKey'
import { MovieListPanel } from '@/modules/room/components/MovieListPanel'
import { MoviePushPanel } from '@/modules/room/components/MoviePushPanel'
import { RoomInfoPanel } from '@/modules/room/components/RoomInfoPanel'
import { useRoomModeSwitch } from '@/modules/room/components/useRoomModeSwitch'
import { DanmakuTrackCard } from '@/modules/room/watch-together/DanmakuTrackCard'
import { RealtimeDanmakuCard } from '@/modules/room/watch-together/RealtimeDanmakuCard'
import { usePortalHost } from '@/lib/portal-host'
import { MusicAppShell } from '@/modules/music/components/MusicAppShell'
import { MusicPlayerProvider } from '@/modules/music/MusicPlayerContext'
import { useMusicStore } from '@/modules/music/store'
import WebrtcWatchPage from '@/modules/screen-sharing/components/WebrtcWatchPage'
import { useShareMethod } from '@/modules/screen-sharing/hooks/useShareMethod'
import { useViewerList } from '@/modules/sync-playback/hooks/useViewerList'
import { consumeOverlayBack } from '@/components/ui/overlayBack'
import { useMobileRoom } from './useMobileRoom'
import { dispatchRoomMediaTeardown } from '@/lib/mediaTeardown'
import { message } from '@/components/ui/message'
import { Modal } from '@/components/ui/Modal'
import { restoreDisplay, ScreenOrientationButton } from './PlayerDisplayControls'
import { VoiceChatPanel } from '@/modules/voice-chat/components/VoiceChatPanel'
import { useMusicAudioRouting } from './useMusicAudioRouting'
import { BilibiliAccount } from './BilibiliAccount'
import { isGlobalAppearanceRuntime } from '../platform/runtime'
import MobileScreenShareHost from './MobileScreenShareHost'
import { useScreenShareCapabilities } from './useScreenShareCapabilities'
import { Dialog } from './miuix/layers'
import { ChatPanel } from './miuix/room/ChatPanel'
import { Notice, YesNo } from './miuix/room/Notice'
import { setNoticeHost } from './miuix/room/noticeHost'
import { topPanel, watchPanels } from './miuix/openPanels'
import { Btn, Card, Icon, IconBtn, PillBtn, Row, Seg, Spinner, SwitchRow } from './miuix/ui'

type RoomMode = ReturnType<typeof useRoomStore.getState>['mode']
type Tab = 'chat' | 'danmaku' | 'movies'
const TABS: { value: Tab; label: string }[] = [{ value: 'chat', label: '聊天' }, { value: 'danmaku', label: '弹幕' }, { value: 'movies', label: '片单' }]

export default function MobileRoom({ roomId, onLeave }: { roomId: string; onLeave: () => void }) {
  usePosterRefresh(roomId)
  const { socket, connected, recoveryError } = useSocket()
  const screenShareCapability = useScreenShareCapabilities()
  const location = useLocation()
  useViewerList(roomId)
  const room = useMobileRoom(socket, roomId, location.state || {})
  useRoomMoviePermission(socket, room.phase === 'ready' ? roomId : undefined, room.isHost)
  const { name: roomDisplayName } = useRoomDisplayName(roomId)
  const mode = useRoomStore(s => s.mode)
  const name = useRoomStore(s => s.roomName)
  const viewers = useRoomStore(s => s.viewers)
  const moderators = useRoomStore(s => s.moderators)
  const guestModerators = useRoomStore(s => s.guestModerators)
  const moviePermission = useRoomStore(s => s.moviePermission)
  const user = useAuthStore(s => s.user)
  const displayName = roomDisplayName || user?.username
  const matrix = useSystemSettingsStore(s => s.roomPermissionMatrix)
  const showVoiceChatButton = useSystemSettingsStore(s => s.showVoiceChatButton)
  const { isModeSwitching, handleSwitchMode } = useRoomModeSwitch(socket, roomId, room.isHost)
  const { shareMethod } = useShareMethod(socket, roomId, room.isHost)
  const playerKey = usePlayerRemountKey()
  const [tab, setTab] = useState<Tab>('chat')
  const [password, setPassword] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [voiceJoined, setVoiceJoined] = useState(false)
  const [voiceMicEnabled, setVoiceMicEnabled] = useState(false)
  const [voiceAudioActive, setVoiceAudioActive] = useState(false)
  const [voiceAvailable, setVoiceAvailable] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [requests, setRequests] = useState<{ viewerSocketId: string; username: string }[]>([])
  const roomElement = useRef<HTMLElement>(null)
  const hostOffline = useRoomStore(s => s.hostOffline)
  const portalHost = usePortalHost()
  const panel = useSyncExternalStore(watchPanels, topPanel)
  const [noticeArea, setNoticeArea] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const root = roomElement.current, header = root?.querySelector<HTMLElement>('.mobile-room-header')
    if (!root || !header) return
    const update = () => root.style.setProperty('--mobile-room-header-bottom', `${Math.max(0, header.getBoundingClientRect().bottom)}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(header)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, { passive: true })
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update)
      window.visualViewport?.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('scroll', update)
      root.style.removeProperty('--mobile-room-header-bottom')
    }
  }, [])
  const [chatFollow, setChatFollow] = useState(true)
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null)
  const userId = user?.id != null ? Number(user.id) : 0
  const loggedInModerator = userId > 0 && moderators.includes(userId)
  const isModerator = loggedInModerator || (!!socket?.id && guestModerators.includes(socket.id))
  const myGuestId = viewers.find(viewer => viewer.socketId === socket?.id)?.guestId
  const permissions = { isHost: room.isHost, isModerator, role: user?.role }
  const canManage = canRoomViewerPerform(matrix, 'manageMovie', permissions)
  const canAddByMatrix = userId > 0 && canRoomViewerPerform(matrix, 'addMovie', {
    isHost: room.isHost, isModerator: loggedInModerator, role: user?.role,
  })
  const canAdd = canAddByMatrix || canRequestMovie(moviePermission, {
    isHost: room.isHost, role: user?.role, userId, guestId: myGuestId,
  })
  const reportedName = useRef<{ socketId: string; roomId: string; name: string } | null>(null)
  useEffect(() => {
    if (!socket) return
    const onDisconnect = () => { reportedName.current = null }
    socket.on('disconnect', onDisconnect)
    return () => {
      socket.off('disconnect', onDisconnect)
      reportedName.current = null
    }
  }, [socket])
  useEffect(() => {
    if (room.phase !== 'ready' || !connected || !socket?.connected || !socket.id || !roomDisplayName) return
    const previous = reportedName.current
    if (previous?.socketId === socket.id && previous.roomId === roomId && previous.name === roomDisplayName) return
    socket.emit('set-display-name', { roomId, name: roomDisplayName })
    reportedName.current = { socketId: socket.id, roomId, name: roomDisplayName }
  }, [socket, connected, room.phase, roomId, roomDisplayName])
  const canQueue = canRoomViewerPerform(matrix, 'musicQueue', permissions)
  useMusicAudioRouting(mode === 'listen-together' && room.phase === 'ready', voiceAudioActive)
  useEffect(() => () => { void restoreDisplay().catch(() => {}) }, [])
  useEffect(() => { setTab('chat'); setFullscreen(false); setAddOpen(false) }, [mode])
  useEffect(() => {
    if (room.phase === 'ready') setVoiceAvailable(true)
    else {
      setVoiceAvailable(false)
      setVoiceOpen(false)
      setVoiceJoined(false)
      setVoiceMicEnabled(false)
    }
  }, [room.phase])

  useEffect(() => {
    const back = () => {
      if (consumeOverlayBack()) return
      if (document.fullscreenElement) { void document.exitFullscreen(); return }
      if (document.querySelector('[data-music-immersive="true"]')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        return
      }
      if (fullscreen) setFullscreen(false)
      else if (document.querySelector('.zart-web-fullscreen')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (addOpen) setAddOpen(false)
      else if (settingsOpen) setSettingsOpen(false)
      else if (voiceOpen) setVoiceOpen(false)
      else if (leaveOpen) setLeaveOpen(false)
      else if (useRoomStore.getState().mode === 'listen-together' && useMusicStore.getState().playerOverlayOpen) {
        // Expanded music owns the screen; Back returns to the room before leaving.
        const music = useMusicStore.getState()
        if (!music.playerOverlayClosing) music.closePlayerOverlay()
      }
      else setLeaveOpen(true)
    }
    window.addEventListener('mobile-room-back', back)
    return () => window.removeEventListener('mobile-room-back', back)
  }, [fullscreen, addOpen, settingsOpen, voiceOpen, leaveOpen])

  useEffect(() => {
    if (!voiceOpen) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setVoiceOpen(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [voiceOpen])
  useEffect(() => {
    if (!showVoiceChatButton) setVoiceOpen(false)
  }, [showVoiceChatButton])

  useEffect(() => {
    if (!socket || !room.isHost || (mode !== 'listen-together' && mode !== 'screen-share')) return
    const receive = (data: { viewerSocketId: string; username: string; roomId: string }) => {
      if (data.roomId !== roomId) return
      setRequests(current => [...current.filter(r => r.viewerSocketId !== data.viewerSocketId), data])
    }
    socket.on('join-request', receive)
    return () => { socket.off('join-request', receive) }
  }, [socket, room.isHost, mode, roomId])

  const approve = (viewerSocketId: string, accepted: boolean) => {
    if (!socket?.connected) { message.error('服务器连接已断开'); return }
    setApprovalBusy(viewerSocketId)
    socket.timeout(8000).emit(accepted ? 'approve-join' : 'reject-join', { roomId, viewerSocketId },
      (error: Error | null, ack: { success?: boolean; message?: string }) => {
        setApprovalBusy(null)
        if (error || !ack?.success) { message.error(ack?.message || '处理失败，请重试'); return }
        setRequests(current => current.filter(r => r.viewerSocketId !== viewerSocketId))
      })
  }

  // 全屏时看不到标签下面的提示区，控播申请回到屏幕顶部
  const noticeVisible = !fullscreen && !panel && (portalHost === null || portalHost === document.body)
  useLayoutEffect(() => {
    setNoticeHost(noticeVisible ? noticeArea : null)
    return () => setNoticeHost(null)
  }, [noticeVisible, noticeArea])
  // 有视频的房间里不做任何背景模糊：样式据此统一关掉，新加的元素也不会漏
  const overVideo = room.phase === 'ready' && mode !== 'listen-together'
  useLayoutEffect(() => {
    const root = document.documentElement
    root.toggleAttribute('data-over-video', overVideo)
    return () => root.removeAttribute('data-over-video')
  }, [overVideo])

  const leave = () => {
    room.cancel()
    dispatchRoomMediaTeardown(true)
    socket?.disconnect()
    onLeave()
    // Reconnect only after room listeners have unmounted.
    window.setTimeout(() => { if (useRoomStore.getState().activeRoomId === null) socket?.connect() }, 100)
  }
  const music = mode === 'listen-together'
  const ready = room.phase === 'ready'
  const modeOptions: { value: RoomMode; label: string }[] = [
    { value: 'watch-together', label: '一起看' },
    ...(screenShareCapability?.video ? [{ value: 'screen-share' as const, label: '投屏' }] : []),
    { value: 'listen-together', label: '一起听' },
  ]
  const watching = mode === 'watch-together'
  const appearanceRow = isGlobalAppearanceRuntime() && <Row title="外观与背景" arrow onClick={() => {
    setSettingsOpen(false)
    window.dispatchEvent(new Event('mobile-appearance-open'))
  }} />
  const role = room.isHost ? '房主' : isModerator ? '房管' : '观众'
  const notices = <>
    {!connected && <Notice pre={recoveryError ? <Icon name="error_f" className="mx-st-warn" /> : <Spinner />}
      end={recoveryError ? <PillBtn onClick={reconnectSocket}>重试连接</PillBtn> : undefined}>{recoveryError || '连接已断开，正在重连'}</Notice>}
    {ready && watching && hostOffline && !room.isHost && <Notice pre={<Icon name="info_f" />}>房主不在线，正在跟随服务器进度播放</Notice>}
    {ready && requests.map(request => <Notice key={request.viewerSocketId}
      end={<YesNo yesLabel={`批准 ${request.username}`} noLabel={`拒绝 ${request.username}`} disabled={approvalBusy !== null || !connected}
        onAnswer={accepted => approve(request.viewerSocketId, accepted)} />}>{request.username} 申请加入</Notice>)}
  </>
  return (
    <main ref={roomElement} data-room-mode={ready ? mode : undefined} className={`mobile-room ${music && ready ? 'mobile-room-music' : ''}`}>
      <header className="mobile-room-header mx-root">
        <IconBtn icon="arrow_back" label="离开房间" onClick={() => setLeaveOpen(true)} />
        <div className="mobile-room-title"><strong>{name || roomId}</strong><span>{role}，{music ? '一起听' : mode === 'screen-share' ? '投屏' : '一起看'}</span></div>
        {ready && <ScreenOrientationButton className="mx-iconbtn mobile-orientation-button" />}
        {ready && showVoiceChatButton && <IconBtn icon={voiceJoined ? (voiceMicEnabled ? 'mic_f' : 'mic_off_f') : 'headphones_f'} label="语音聊天" className={`mobile-voice-trigger ${voiceJoined ? 'is-connected' : ''}`} title={voiceJoined ? (voiceMicEnabled ? '语音已连接' : '语音已静音') : '语音聊天'} aria-expanded={voiceOpen} onClick={() => setVoiceOpen(value => !value)} />}
        <IconBtn icon="group_f" label="房间设置" onClick={() => setSettingsOpen(true)} />
      </header>
      {(!ready || music) && <div className="rm-notes mx-root">{notices}</div>}
      {!ready ? (
        <section className="rm-join mx-root">
          {(room.phase === 'joining' || room.phase === 'connecting' || room.phase === 'waiting') && <Spinner />}
          <h1>{room.phase === 'password' ? '输入房间密码' : room.phase === 'waiting' ? '等待房主批准' : room.phase === 'closed' ? '房间已关闭' : room.phase === 'error' ? '无法加入房间' : '正在加入房间'}</h1>
          {room.phase === 'waiting' && !room.error && <p>房主同意后会自动进入</p>}
          {room.error && <p role="alert">{room.error}</p>}
          {room.phase === 'password' && <form onSubmit={event => { event.preventDefault(); room.join(password) }}>
            <label className="mx-field"><input aria-label="房间密码" placeholder="房间密码" autoFocus type="password" value={password} onChange={event => setPassword(event.target.value)} /></label>
            <Btn primary type="submit" disabled={!connected}>进入房间</Btn>
          </form>}
          {room.phase === 'error' && <Btn primary onClick={() => room.join()} disabled={!connected}>重试</Btn>}
          <Btn primary={room.phase === 'closed'} onClick={leave}>返回房间列表</Btn>
        </section>
      ) : music ? (
        <div className="mobile-music-content" data-snack-avoid=".music-widget-bar">
          <MusicPlayerProvider socket={socket} roomId={roomId} isHost={room.isHost} username={displayName}>
            <MusicAppShell voiceManagedExternally socket={socket} roomId={roomId} isHost={room.isHost} username={displayName}
              canManage={canQueue} isModeSwitching={isModeSwitching} commentsOnlyDock />
          </MusicPlayerProvider>
        </div>
      ) : (
        <div className="mobile-watch-layout">
          <div className="mobile-player-stage"><div className="mobile-player" data-testid="player" data-snack-avoid={fullscreen ? '.rm-ctl' : undefined}>
            {mode === 'screen-share'
              ? room.isHost
                ? <MobileScreenShareHost socket={socket} roomId={roomId} streamPush={shareMethod === 'stream-push'} roomViewerCount={viewers.length} />
                : <WebrtcWatchPage roomId={roomId} playerOnly />
              : <WatchTogetherPanel key={`${room.isHost}:${playerKey}`} roomId={roomId} isHost={room.isHost}
                  isWebFullscreen={fullscreen} onToggleWebFullscreen={() => setFullscreen(value => !value)} initialPlayback={playerKey === 'init' ? room.playback : null} />}
          </div></div>
          <section className="mobile-room-details mx-root" data-snack-avoid={fullscreen ? undefined : '.comment-composer'}>
            {watching && <nav className="mx-tabs rm-tabs" role="tablist" aria-label="房间面板">
              {TABS.map(item => <button key={item.value} type="button" role="tab" aria-selected={tab === item.value} onClick={() => setTab(item.value)}>{item.label}</button>)}
            </nav>}
            <div className="rm-notes" data-slim={tab === 'chat' ? undefined : ''}>{notices}<div ref={setNoticeArea} className="rm-notes-more" /></div>
            <div className="rm-panel" hidden={tab !== 'chat'}><ChatPanel socket={socket} roomId={roomId} active={tab === 'chat'} follow={chatFollow} /></div>
            {watching && tab === 'danmaku' && <div className="rm-panel rm-scroll"><DanmakuTrackCard /><RealtimeDanmakuCard /></div>}
            {watching && <div className="rm-panel" hidden={tab !== 'movies'}>
              <MovieListPanel isHost={room.isHost} canManage={canManage} onAdd={canAdd ? () => setAddOpen(true) : undefined} />
            </div>}
          </section>
        </div>
      )}
      {voiceAvailable && <section className="mobile-voice-panel" hidden={!showVoiceChatButton || !voiceOpen || !ready} aria-label="语音面板">
        <div className="mobile-voice-heading"><strong>房间语音</strong><button className="icon-button" aria-label="收起语音面板" title="收起语音面板" onClick={() => setVoiceOpen(false)}><Icon name="close" /></button></div>
        <VoiceChatPanel embedded socket={socket} roomId={roomId} username={displayName}
          canManageVoice={room.isHost || permissions.isModerator} onConnectionChange={setVoiceJoined}
          onAudioSessionChange={setVoiceAudioActive} onMicStateChange={setVoiceMicEnabled} />
      </section>}
      <MoviePushPanel isHost={canAdd} open={addOpen && canAdd && room.phase === 'ready'} onClose={() => setAddOpen(false)} />
      <Modal variant="sheet" keepMounted open={settingsOpen} title="房间" onClose={() => setSettingsOpen(false)} footer={null}>
        <div className="mx-root mx-inlay">
          {ready && room.isHost && <Seg<RoomMode> label="房间模式" value={mode} options={modeOptions} disabled={isModeSwitching || !connected} onChange={handleSwitchMode} />}
          {ready
            ? <RoomInfoPanel roomId={roomId} isHost={room.isHost} more={<>
              {!music && <SwitchRow title="聊天自动滚动" sub="有新消息时滚到最后一条" checked={chatFollow} onChange={event => setChatFollow(event.target.checked)} />}
              <BilibiliAccount row />
              {appearanceRow}
            </>} />
            : appearanceRow && <Card>{appearanceRow}</Card>}
          {ready && <Card><Row title="离开房间" danger onClick={() => { setSettingsOpen(false); setLeaveOpen(true) }} /></Card>}
        </div>
      </Modal>
      <Dialog open={leaveOpen} title="离开房间？" text={room.isHost ? '本机会停止播放，房间按服务器的离线规则保留' : '会停止本机播放'} ok="离开" danger onOk={leave} onClose={() => setLeaveOpen(false)} />
    </main>
  )
}
