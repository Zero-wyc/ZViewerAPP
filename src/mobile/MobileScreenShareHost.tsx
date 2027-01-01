import { useEffect, useState } from 'react'
import type { Socket } from 'socket.io-client'
import { AppIcon } from './AppIcon'
import { getScreenShareNative, subscribeScreenShare } from '../platform/screenShare'
import { useScreenShareCapabilities } from './useScreenShareCapabilities'
import { createScreenShareSession } from './screenShareSession'
import type { ScreenShareSnapshot } from './screenShareSession'
import { ROOM_MEDIA_TEARDOWN_EVENT } from '@/lib/mediaTeardown'
import { screenShareResolutions } from '../platform/screenShareQuality'
import type { ScreenShareVideoOptions } from '../platform/contracts'
import { ScreenShareDiagnostics } from './ScreenShareDiagnostics'
import { Btn, Card, Icon, InputRow, Note, PickRow, SmallTitle, Spinner, SwitchRow } from './miuix/ui'

const labels = { idle: '准备就绪', 'requesting-permission': '等待系统授权', starting: '已采集，等待开播确认', sharing: '正在共享', paused: '共享已暂停', stopping: '正在停止', stopped: '共享已结束', error: '共享未成功' }
const transportLabels = { idle: '尚未连接', 'waiting-viewers': '等待观众', connecting: '正在连接观众', connected: '观众已连接', disconnected: '网络已断开' }

export default function MobileScreenShareHost({ socket, roomId, streamPush, roomViewerCount = 0 }: { socket: Socket | null; roomId: string; streamPush: boolean; roomViewerCount?: number }) {
  const capability = useScreenShareCapabilities()
  const [snapshot, setSnapshot] = useState<ScreenShareSnapshot>({ state: 'idle', transport: 'idle', viewers: 0 })
  const [controller, setController] = useState<ReturnType<typeof createScreenShareSession>>()
  const [audioOptions, setAudioOptions] = useState({ systemAudio: true, microphone: false })
  const [videoOptions, setVideoOptions] = useState<ScreenShareVideoOptions>({ resolution: '720p', frameRate: 30 })
  const [frameRateInput, setFrameRateInput] = useState('30')

  useEffect(() => {
    if (snapshot.videoChanging || !snapshot.settings?.videoOptions) return
    setVideoOptions(snapshot.settings.videoOptions)
    setFrameRateInput(String(snapshot.settings.videoOptions.frameRate))
  }, [snapshot.settings?.videoOptions, snapshot.videoChanging])

  useEffect(() => {
    setController(undefined)
    setSnapshot({ state: 'idle', transport: 'idle', viewers: 0 })
    setAudioOptions({ systemAudio: true, microphone: false })
    const native = getScreenShareNative()
    if (!socket || !native || streamPush) return
    const session = createScreenShareSession({ roomId, socket, native, subscribe: subscribeScreenShare, changed: setSnapshot, newId: () => crypto.randomUUID() })
    setController(session)
    const stop = () => { void session.stop() }
    window.addEventListener(ROOM_MEDIA_TEARDOWN_EVENT, stop)
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener(ROOM_MEDIA_TEARDOWN_EVENT, stop)
      window.removeEventListener('pagehide', stop)
      void session.dispose()
    }
  }, [socket, roomId, streamPush])

  const running = snapshot.state === 'sharing' || snapshot.state === 'paused'
  const busy = ['requesting-permission', 'starting', 'stopping'].includes(snapshot.state)
  const videoBusy = busy || snapshot.videoChanging
  const maxFrameRate = capability?.maxFrameRate ?? 30
  const changeVideo = (next: ScreenShareVideoOptions) => {
    if (running) void controller?.setVideoOptions(next)
    else { setVideoOptions(next); setFrameRateInput(String(next.frameRate)) }
  }
  const commitFrameRate = (input: HTMLInputElement) => {
    if (!input.checkValidity() || !Number.isInteger(Number(input.value))) {
      setFrameRateInput(String(videoOptions.frameRate))
      return
    }
    const frameRate = Number(input.value)
    if (frameRate !== videoOptions.frameRate) changeVideo({ ...videoOptions, frameRate })
  }
  const selectedAudio = { systemAudio: !!capability?.systemAudio && audioOptions.systemAudio, microphone: !!capability?.microphone && audioOptions.microphone }
  const changeAudio = (key: 'systemAudio' | 'microphone', enabled: boolean) => {
    const next = { ...selectedAudio, [key]: enabled }
    setAudioOptions(next)
    if (running) void controller?.setAudioOptions(next)
  }
  const systemAudioHint = !capability?.systemAudio ? '当前设备暂不支持' : snapshot.state === 'paused' ? '声音已暂停发送' : running ? snapshot.settings?.systemAudio ? '正在共享设备播放的声音' : '设备声音未发送' : '一起听到设备播放的声音'
  const microphoneHint = !capability?.microphone ? '当前设备暂不支持' : snapshot.settings?.microphoneSuppressionReason === 'admin-muted' ? '管理员已关闭你的麦克风' : snapshot.settings?.microphoneSuppressed ? '麦克风由房间语音发送' : snapshot.state === 'paused' ? '声音已暂停发送' : running ? snapshot.settings?.microphone ? '正在共享你的声音' : '麦克风声音未发送' : '将你的声音加入共享'
  const resolutionOptions = screenShareResolutions.map(option => ({ value: option.value, label: option.label }))

  return <section className="mobile-screen-share-host mx-root" aria-label="房主屏幕共享" data-state={snapshot.state}>
    <header className="mobile-screen-share-heading">
      <AppIcon />
      <div><h2>屏幕共享</h2><p>把正在看的内容分享给房间</p></div>
    </header>
    {streamPush ? <Card className="mx-share-message"><Icon name="monitor_f" /><p>当前房间使用 OBS 推流，请在电脑推流软件中开始。</p></Card> : <>
      <Card className="mx-share-status" role="status" aria-live="polite">
        <span className="mobile-screen-share-symbol" aria-hidden="true"><Icon name={snapshot.state === 'requesting-permission' ? 'shield_lock_f' : snapshot.state === 'paused' ? 'pause_f' : 'monitor_f'} /></span>
        <div className="mobile-screen-share-status-copy"><strong>{labels[snapshot.state]}</strong><span>{running || busy ? transportLabels[snapshot.transport] : '开始后，房间观众就能看到你的屏幕'}</span></div>
        <span className="mobile-screen-share-viewers"><Icon name="group_f" /><span><strong>{roomViewerCount}</strong> 位成员</span></span>
      </Card>
      {!!snapshot.settings?.width && !!snapshot.settings?.height && <Note>实际采集 {snapshot.settings.width} × {snapshot.settings.height}{snapshot.settings.frameRateMeasured || snapshot.settings.frameRate > 0 ? <> · 采集实测 {snapshot.settings.frameRate} fps</> : <> · 尚无实测帧率</>}</Note>}
      {capability && !capability.video && <Card className="mx-share-message" role="status"><Icon name="info_f" /><p>{capability.reason}</p></Card>}
      <Card className="mx-share-card">
        <SmallTitle>画面质量</SmallTitle>
        <PickRow title="分辨率" value={videoOptions.resolution} options={resolutionOptions} disabled={videoBusy || !capability?.video} onPick={resolution => changeVideo({ ...videoOptions, resolution })} />
        <InputRow title="目标帧率（fps）" type="number" inputMode="numeric" aria-label="共享帧率" min={1} max={maxFrameRate} step={1} value={frameRateInput} disabled={videoBusy || !capability?.video} onChange={event => setFrameRateInput(event.target.value)} onBlur={event => commitFrameRate(event.currentTarget)} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
        <Note>按屏幕比例缩放，不放大原始画面。实际画质和帧率受设备性能、屏幕刷新率与网络影响。</Note>
        {capability?.maxFrameRate && <Note>当前设备采集上限 {capability.maxFrameRate} fps，实际帧率以采集实测为准。</Note>}
        {snapshot.autoDowngrade && <Note role="status">{snapshot.autoDowngrade}</Note>}
      </Card>
      <Card className="mx-share-card">
        <SmallTitle>音频</SmallTitle>
        <SwitchRow title="系统音频" sub={systemAudioHint} checked={selectedAudio.systemAudio} disabled={!capability?.systemAudio || busy} onChange={event => changeAudio('systemAudio', event.target.checked)} />
        <SwitchRow title="麦克风" sub={microphoneHint} checked={selectedAudio.microphone} disabled={!capability?.microphone || busy} onChange={event => changeAudio('microphone', event.target.checked)} />
      </Card>
      {running && <ScreenShareDiagnostics edges={snapshot.edges ?? []} settings={snapshot.settings} />}
      {snapshot.state === 'paused' && <Card className="mx-share-message"><Icon name="info_f" /><p>画面和声音已暂停发送。停止共享后，系统采集才会结束。</p></Card>}
      {!running && <Note><Icon name="shield_lock_f" />开始后需在系统弹窗中授权，请注意隐藏屏幕上的个人信息。</Note>}
      <div className="mobile-screen-share-actions">
        {!running && !busy && <Btn primary disabled={!capability?.video || !socket?.connected || !controller || !snapshot.ready} onClick={() => { void controller?.start({ ...selectedAudio, ...videoOptions }) }}><Icon name="monitor_f" />{snapshot.ready ? '开始共享' : '正在连接共享服务'}</Btn>}
        {busy && <Btn disabled><Spinner />正在连接共享服务</Btn>}
        {running && <Btn onClick={() => { void controller?.pause(snapshot.state === 'sharing') }}><Icon name={snapshot.state === 'sharing' ? 'pause_f' : 'play_arrow_f'} />{snapshot.state === 'sharing' ? '暂停' : '恢复'}</Btn>}
        {(running || busy) && <Btn danger disabled={snapshot.state === 'stopping'} onClick={() => { void controller?.stop() }}><Icon name="stop_f" />{snapshot.state === 'requesting-permission' ? '取消共享' : '停止共享'}</Btn>}
      </div>
      <details className="mobile-screen-share-help">
        <summary><Icon name="info_f" />共享说明<Icon name="keyboard_arrow_down" /></summary>
        <div>
          <p>房间最多支持 20 位观众，观众设备可协助转发。当前房主直连 {snapshot.directConnections ?? 0} 路。</p>
          {capability?.video && !capability.background && <p>当前设备需保持应用在前台，退到后台会停止共享。</p>}
          <p>系统音频可共享允许录制的媒体声音，部分应用可能限制声音采集。</p>
          <p>房间语音使用麦克风时，共享会自动让出麦克风，避免重复发送你的声音。</p>
          {capability?.experimental && <p>屏幕共享功能仍在测试中。</p>}
        </div>
      </details>
    </>}
    {snapshot.error && <Card className="mobile-screen-share-error" role="alert"><Icon name="error_f" /><p>{snapshot.error}</p></Card>}
  </section>
}
