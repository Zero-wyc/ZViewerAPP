import { Text, Paragraph } from '@/components/ui/Typography'
import { cn } from '@/lib/utils'
import { PlayerDisplayControls } from '../../../../mobile/PlayerDisplayControls'
import { Card, IconBtn } from '../../../../mobile/miuix/ui'

interface WatchControlsBarProps {
  isMuted: boolean
  isPlaying: boolean
  hasRemoteAudio: boolean
  hasRemoteStream: boolean
  isPictureInPicture: boolean
  isPiPSupported: boolean
  canEnterPiP: boolean
  pipLabel?: string
  connected: boolean
  connectionState: 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed'
  videoResolution: { width: number; height: number } | null
  onToggleMute: () => void
  onTogglePlayPause: () => void
  onFullscreen: () => void
  onTogglePiP: () => void
  onRefresh: () => void
  controlBarVisible?: boolean
  isWebFullscreen?: boolean
  onToggleWebFullscreen?: () => void
}

function getConnectionStateText(state: WatchControlsBarProps['connectionState']): string {
  switch (state) {
    case 'connecting': return '连接中'
    case 'connected': return '已连接'
    case 'disconnected': return '已断开'
    case 'failed': return '连接失败'
    case 'closed': return '连接已关闭'
    default: return '等待连接'
  }
}

function getConnectionStateTone(state: WatchControlsBarProps['connectionState']): string {
  if (state === 'connected') return 'is-success'
  if (state === 'connecting') return 'is-primary'
  if (state === 'disconnected' || state === 'failed' || state === 'closed') return 'is-danger'
  return ''
}

function action(onClick: () => void) {
  return (event: React.MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); onClick() }
}

export function WatchControlsBar({
  isMuted,
  isPlaying,
  hasRemoteAudio,
  hasRemoteStream,
  isPictureInPicture,
  isPiPSupported,
  canEnterPiP,
  pipLabel = '画中画',
  connected,
  connectionState,
  videoResolution,
  onToggleMute,
  onTogglePlayPause,
  onFullscreen,
  onTogglePiP,
  onRefresh,
  controlBarVisible = true,
  isWebFullscreen = false,
  onToggleWebFullscreen,
}: WatchControlsBarProps): JSX.Element {
  const hidden = !controlBarVisible
  return <Card className={cn('mx-watch-controls', hidden && 'is-hidden')}>
    <div className="mx-watch-controls-row">
      <IconBtn className="mx-watch-control" icon={isPlaying ? 'pause_f' : 'play_arrow_f'} label={isPlaying ? '暂停' : '播放'} onClick={action(onTogglePlayPause)} />
      {hasRemoteAudio && <IconBtn className="mx-watch-control" icon={isMuted ? 'volume_off_f' : 'volume_up_f'} label={isMuted ? '取消静音' : '静音'} onClick={action(onToggleMute)} />}
      <PlayerDisplayControls fullscreen={isWebFullscreen} onFullscreen={onToggleWebFullscreen ?? onFullscreen} />
      {isPiPSupported && <IconBtn className="mx-watch-control" icon={isPictureInPicture ? 'fullscreen_exit' : 'picture_in_picture_f'} label={isPictureInPicture ? `退出${pipLabel}` : pipLabel} disabled={!isPictureInPicture && !canEnterPiP} onClick={action(onTogglePiP)} />}
      <IconBtn className="mx-watch-control" icon="refresh" label="刷新连接" onClick={action(onRefresh)} />
    </div>
    {!isWebFullscreen && <div className="mx-watch-status-row">
      <span className={cn('mx-watch-status', connected && 'is-success')}>{connected ? '已连接' : '未连接'}</span>
      <span className="mx-watch-status is-primary">已加入</span>
      <span className={cn('mx-watch-status', getConnectionStateTone(connectionState))}>{getConnectionStateText(connectionState)}</span>
      {hasRemoteStream && hasRemoteAudio && <span className="mx-watch-status">{isMuted ? '静音中' : '音频开启'}</span>}
    </div>}
    {!isWebFullscreen && videoResolution && <Paragraph className="mx-watch-resolution"><Text type="secondary">分辨率：{videoResolution.width} x {videoResolution.height}</Text></Paragraph>}
  </Card>
}