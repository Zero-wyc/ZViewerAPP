import { useAuthStore } from '@/store/authStore'
import { useRoomStore, type Movie } from '@/store/roomStore'
import { message } from '@/components/ui/message'
import { isTwitchVodUrl } from '@/modules/twitch/live'
import { Card, Icon, PickRow, PillBtn, Row, SmallTitle } from '../../../../mobile/miuix/ui'

/**
 * Twitch 直播 / 往期直播的播放线路（对齐服务端 v5.4.3 的 LiveRouteSettings）。
 *
 * serverProxy=false 表示「CLI」：已连接 ZViewer CLI 的电脑端直连 Twitch；
 * 线路写回影片属性，全房间一致。移动端没有 CLI，本机始终经服务器中转
 * （useVideoSource 对 HLS 直播自动回退）。保存与重载复用影片播放设置流程。
 */
export function TwitchRouteSettings({ movie, isHost }: { movie: Movie; isHost: boolean }) {
  const user = useAuthStore(state => state.user)
  const owner = useRoomStore(state => state.roomOwnerUserId)
  const operation = useRoomStore(state => state.movieSettingsOperations[movie.id])
  const canEdit = isHost && !!user && (user.role === 'root' || String(user.id) === String(owner))
  const busy = operation?.status === 'saving' || operation?.status === 'applying'
  const serverProxy = movie.serverProxy !== false
  const apply = async (target: boolean) => {
    if (!canEdit || busy || target === serverProxy) return
    try { await useRoomStore.getState().saveMoviePlaybackSettings(movie.id, { serverProxy: target }) }
    catch (error) { message.error(error instanceof Error ? error.message : '切换播放线路失败') }
  }
  const title = isTwitchVodUrl(movie.url) ? 'Twitch 往期直播线路' : 'Twitch 直播线路'
  return <>
    <SmallTitle>{title}</SmallTitle>
    <Card>
      <PickRow<'server' | 'cli'> title="线路" value={serverProxy ? 'server' : 'cli'} disabled={!canEdit || busy}
        sub={serverProxy
          ? '媒体流经本服务器转发；观众越多，服务器出口带宽占用越大'
          : '已连接 ZViewer CLI 的电脑端直连 Twitch；手机端和未开 CLI 的一端自动经服务器中转'}
        options={[{ value: 'server', label: '服务器中转' }, { value: 'cli', label: '电脑端 CLI' }]}
        onPick={value => void apply(value === 'server')} />
    </Card>
    {operation?.error && <Card><Row role="alert" pre={<Icon name="error_f" className="mx-st-bad" />} title={operation.error}
      end={<PillBtn disabled={!canEdit || busy} onClick={() => void apply(operation.requested?.serverProxy ?? serverProxy)}>重试</PillBtn>} /></Card>}
  </>
}
