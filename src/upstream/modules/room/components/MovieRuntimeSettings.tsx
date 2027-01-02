import { useAuthStore } from '@/store/authStore'
import { useRoomStore, type Movie } from '@/store/roomStore'
import { message } from '@/components/ui/message'
import { Card, Icon, PillBtn, Row, SmallTitle, SwitchRow } from '../../../../mobile/miuix/ui'
import { canSwitchEmbyPlayback } from '@/modules/emby/playbackMode'
import { needsContainerRemux } from '../../../../platform/mediaCapabilities'

export function MovieRuntimeSettings({ movie, isHost }: { movie: Movie; isHost: boolean }) {
  const user = useAuthStore(state => state.user)
  const owner = useRoomStore(state => state.roomOwnerUserId)
  const operation = useRoomStore(state => state.movieSettingsOperations[movie.id])
  const canEdit = isHost && !!user && (user.role === 'root' || String(user.id) === String(owner))
  const busy = operation?.status === 'saving' || operation?.status === 'applying'
  const embyLike = movie.sourceType === 'emby' || movie.sourceType === 'jellyfin'
  const showServerProxy = ['anime', 'kazumi', 'anich', 'cms', 'hghub'].includes(movie.sourceType) || canSwitchEmbyPlayback(movie)
  const serverProxy = embyLike ? movie.directLink !== true : movie.serverProxy === true
  const save = async (payload: { serverProxy?: boolean; playsvideoEnabled?: boolean }) => {
    if (!canEdit) return
    try { await useRoomStore.getState().saveMoviePlaybackSettings(movie.id, payload) }
    catch (error) { message.error(error instanceof Error ? error.message : '保存播放设置失败') }
  }
  return <>
    <SmallTitle>播放设置</SmallTitle>
    <Card>
      {showServerProxy && <SwitchRow title="服务器中转" sub={serverProxy ? '媒体流经服务器转发' : '直接连接片源'} checked={serverProxy}
        disabled={!canEdit || busy} onChange={event => void save({ serverProxy: event.target.checked })} />}
      <SwitchRow title="浏览器转码" sub={needsContainerRemux(movie.format) ? 'iOS 不能直接播放此格式，本机始终转换' : '片源格式不受支持时在本机转码'} checked={movie.playsvideoEnabled !== false}
        disabled={!canEdit || busy} onChange={event => void save({ playsvideoEnabled: event.target.checked })} />
    </Card>
    {operation?.error && <Card><Row role="alert" pre={<Icon name="error_f" className="mx-st-bad" />} title={operation.error}
      end={<PillBtn disabled={!canEdit || busy} onClick={() => void save(operation.requested || { playsvideoEnabled: movie.playsvideoEnabled !== false })}>重试</PillBtn>} /></Card>}
  </>
}
