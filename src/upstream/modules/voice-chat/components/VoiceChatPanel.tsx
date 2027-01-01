import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Socket } from 'socket.io-client'
import { useVoiceChat, type VoiceMember } from '../hooks/useVoiceChat'
import { useVoiceComponent } from '../hooks/useVoiceComponent'
import { cn } from '@/lib/utils'
import { message } from '@/components/ui/message'
import { Btn, Card, Icon, IconBtn, SliderRow, SmallTitle, Spinner } from '../../../../mobile/miuix/ui'

interface VoiceChatPanelProps {
  socket: Socket | null
  roomId: string | undefined
  username?: string
  isHost?: boolean
  canManageVoice?: boolean
  embedded?: boolean
  onConnectionChange?: (joined: boolean) => void
  onAudioSessionChange?: (active: boolean) => void
  onMicStateChange?: (enabled: boolean) => void
  visible?: boolean
}

export function VoiceChatPanel({
  socket,
  roomId,
  username,
  canManageVoice = false,
  embedded = false,
  onConnectionChange,
  onAudioSessionChange,
  onMicStateChange,
  visible = true,
}: VoiceChatPanelProps) {
  const [expanded, setExpanded] = useState(false)
  const [editingPeer, setEditingPeer] = useState<string | null>(null)
  const {
    transport,
    joined,
    mediaConnected,
    mediaStatus,
    joining,
    micEnabled,
    members,
    globalVolume,
    peerVolumes,
    selfId,
    audioBlocked,
    resumeAudio,
    micVolume,
    monitorEnabled,
    audioLevels,
    voiceMutedIds,
    join,
    leave,
    toggleMic,
    toggleMonitor,
    setGlobalVolume,
    setPeerVolume,
    setMicVolume,
    muteVoiceMember,
    kickVoiceMember,
  } = useVoiceChat({ roomId, username })
  const { status: component, busy: componentBusy, refresh } = useVoiceComponent(Boolean(roomId), roomId)
  const componentMissing = !component.available

  useEffect(() => { onConnectionChange?.(joined) }, [joined, onConnectionChange])
  useEffect(() => { onAudioSessionChange?.(joining || joined) }, [joining, joined, onAudioSessionChange])
  useEffect(() => { onMicStateChange?.(joined && micEnabled) }, [joined, micEnabled, onMicStateChange])
  useEffect(() => () => { onAudioSessionChange?.(false) }, [onAudioSessionChange])

  if (!roomId || !visible) return null

  const memberCount = members.length
  const isMe = (socketId: string) => socketId === selfId
  const displayName = (member: VoiceMember, me: boolean) => {
    if (me) return '我'
    const name = member.username?.trim()
    if (name && name !== '游客' && name !== 'guest') return name
    return `游客 ${member.id.replace(/^guest:/, '').slice(0, 4).toUpperCase()}`
  }
  const statusText = mediaStatus === 'timeout' ? '媒体连接超时' : mediaStatus === 'recovering' ? '媒体连接中断，正在恢复' : mediaStatus === 'connecting' ? '媒体连接中…' : joined ? mediaConnected ? `${memberCount} 人在线${transport ? ' · ' + transport.toUpperCase() : ''}` : `${memberCount} 人在线 · 媒体状态待确认` : joining ? '正在准备语音…' : '未连接'

  const panel = (
    <Card className={cn('mx-voice-panel', embedded ? 'is-embedded' : 'is-floating')}>
      <div className="mx-voice-heading">
        <div className="mx-voice-heading-icon"><Icon name="headphones_f" /></div>
        <div className="mx-voice-heading-copy"><strong>语音聊天</strong><span role="status">{statusText}</span></div>
        {!embedded && <IconBtn icon="keyboard_arrow_down" label="收起语音面板" onClick={() => setExpanded(false)} />}
      </div>

      {joined && <div className="mx-voice-slider"><SliderRow title="全局音量" value={Math.round(globalVolume * 100)} min={0} max={100} onChange={value => setGlobalVolume(value / 100)} /></div>}
      {joined && <div className="mx-voice-slider"><SliderRow title="麦克风音量" value={Math.round(micVolume * 100)} min={0} max={100} onChange={value => setMicVolume(value / 100)} /></div>}

      {joined && memberCount > 0 && <div className="mx-voice-members">
        <SmallTitle>成员</SmallTitle>
        {members.map(member => {
          const me = isMe(member.id)
          const peerVolume = peerVolumes.get(member.id) ?? 1
          const audioLevel = audioLevels.get(me ? 'self' : member.id) ?? 0
          const memberMuted = voiceMutedIds.has(member.id)
          return <div className="mx-voice-member" key={member.id}>
            <div className="mx-voice-member-main">
              <span className={cn('mx-voice-member-avatar', me && 'is-me')}><Icon name={me ? (micEnabled ? 'mic_f' : 'mic_off_f') : 'group_f'} /></span>
              <span className={cn('mx-voice-member-name', memberMuted && 'is-muted')} title={memberMuted ? '已被语音禁言' : undefined}>{displayName(member, me)}</span>
              <span className="mx-voice-level"><i style={{ width: `${Math.max(2, audioLevel * 100)}%` }} /></span>
              {memberMuted && <Icon name="mic_off_f" className="mx-voice-muted" />}
              {me && !micEnabled && <Icon name="mic_off_f" className="mx-voice-muted" />}
              {!me && <IconBtn className="mx-voice-mini-btn" icon="volume_up_f" label={`调整 ${displayName(member, false)} 音量`} aria-pressed={editingPeer === member.id} onClick={() => setEditingPeer(previous => previous === member.id ? null : member.id)} />}
              {canManageVoice && component.backend !== 'piik' && !me && <>
                <IconBtn className="mx-voice-mini-btn" icon={memberMuted ? 'mic_f' : 'mic_off_f'} label={memberMuted ? '解除语音禁言' : '语音禁言'} onClick={() => { void muteVoiceMember(member.id, !memberMuted).then(result => { if (!result.success && result.message) message.error(result.message) }) }} />
                <IconBtn className="mx-voice-mini-btn" icon="person_remove_f" label="移出语音" onClick={() => { void kickVoiceMember(member.id).then(result => { if (result.success) message.success(`已将 ${displayName(member, false)} 移出语音`); else if (result.message) message.error(result.message) }) }} />
              </>}
            </div>
            {!me && editingPeer === member.id && <SliderRow title="单独音量" value={Math.round(peerVolume * 100)} min={0} max={100} format={value => `${value}%`} onChange={value => setPeerVolume(member.id, value / 100)} />}
          </div>
        })}
      </div>}

      {joined && audioBlocked && <Btn primary onClick={() => void resumeAudio()}>点击恢复语音声音</Btn>}
      {componentMissing && !joined && <div className="mx-voice-note">{component.message && <p role={component.state === 'error' ? 'alert' : undefined}>{component.message}</p>}</div>}
      {!joined && !joining && !componentMissing && <p className="mx-voice-note">点击加入即可与房间内其他观众语音交流</p>}

      <div className="mx-voice-actions">
        {joined ? <>
          <Btn onClick={toggleMic}><Icon name={micEnabled ? 'mic_f' : 'mic_off_f'} />{micEnabled ? '静音' : '取消静音'}</Btn>
          <IconBtn icon="headphones_f" label={monitorEnabled ? '关闭反送' : '开启反送'} aria-pressed={monitorEnabled} onClick={toggleMonitor} />
          <Btn danger onClick={leave}><Icon name="call_end_f" />断开</Btn>
        </> : componentMissing ? <Btn primary busy={componentBusy} disabled={!socket?.connected || componentBusy} onClick={refresh}><Icon name="refresh" />{componentBusy ? '正在查询语音服务' : '重新检查语音服务'}</Btn> : <Btn primary busy={joining} disabled={!socket?.connected} onClick={join}><Icon name="call_f" />加入语音</Btn>}
      </div>
    </Card>
  )

  if (embedded) return panel
  return createPortal(
    <div className="mx-voice-floating">
      {expanded && panel}
      {!expanded && <IconBtn className={cn('mx-voice-trigger', joined && 'is-connected')} icon={joined ? (micEnabled ? 'mic_f' : 'mic_off_f') : 'headphones_f'} label="语音聊天" data-badge={joined && memberCount > 1 ? String(memberCount) : undefined} onClick={() => setExpanded(true)} />}
    </div>,
    document.body,
  )
}
