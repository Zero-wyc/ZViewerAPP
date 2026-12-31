import type { ConnectionFlow, Room } from '../useConnectionFlow'
import { autoLoginText } from './connState'
import { Card, Icon, IconBtn, Page, PillBtn, Row, SmallTitle, Spinner } from './ui'

const MODE_LABELS: Record<string, string> = { 'screen-share': '投屏', 'listen-together': '一起听' }

/** 未登录时“房间”页的空状态；启动恢复会话时停在这里等，不先跳到登录表单。 */
export function RoomsWaiting({ flow, resuming, onConnect }: { flow: ConnectionFlow; resuming: boolean; onConnect: () => void }) {
  if (flow.restoring || resuming) {
    const meshing = flow.connectPhase === 'meshing'
    return <Page title="房间" sub="未连接"><section className="mobile-loading" role="status" aria-live="polite">
      <Spinner />
      <span>{meshing ? `正在组网，${autoLoginText(flow.username)}` : '正在恢复上次的连接'}</span>
      <small>{flow.serverUrl}</small>
      {meshing && <PillBtn primary onClick={flow.handleDirectMeshLogin}>直接使用原地址恢复</PillBtn>}
    </section></Page>
  }
  const [text, action] = flow.loading || flow.connectPhase === 'detecting' || flow.connectPhase === 'meshing' ? ['正在连接服务器', '查看进度']
    : flow.connectPhase === 'ready' ? ['登录后显示房间', '去登录'] : ['连接服务器后显示房间', '去连接']
  return <Page title="房间" sub="未连接"><div className="mx-empty">{text}<br /><PillBtn primary onClick={onConnect}>{action}</PillBtn></div></Page>
}

export function RoomsPage({ flow, onOpenRoom }: { flow: ConnectionFlow; onOpenRoom: (room: Room) => Promise<void> }) {
  const { session, rooms, roomsLoading, openingRoom, canCreateRoom, connected } = flow
  const guest = session?.user.role === 'guest'
  const row = (room: Room) => <Row key={room.roomId} title={room.name || `房间 ${room.roomId}`}
    sub={[`${room.viewerCount}/${room.maxViewers} 人`, room.requireApproval && '需要批准', room.hasPassword && '有密码'].filter(Boolean).join('，')}
    value={openingRoom === room.roomId ? <Spinner /> : MODE_LABELS[room.mode ?? ''] ?? '一起看'} arrow
    disabled={openingRoom !== null} onClick={() => void onOpenRoom(room)} />
  const online = rooms.filter(room => room.sharerOnline), offline = rooms.filter(room => !room.sharerOnline)
  return <section className="rooms-view"><Page title="房间"
    sub={<>{guest ? '游客' : session?.user.username}，{connected ? '已连接' : '正在连接'}{!guest && !canCreateRoom && <><br />仅管理员可以创建房间</>}</>}
    actions={<IconBtn icon="refresh" label="刷新房间" className={roomsLoading ? 'is-turning' : undefined} disabled={roomsLoading} onClick={() => void flow.loadRooms()} />}>
    {flow.error && <Card><Row role="alert" pre={<Icon name="error_f" className="mx-st-bad" />} title={<span className="error-banner">{flow.error}</span>} /></Card>}
    {online.length > 0 && <><SmallTitle>进行中</SmallTitle><Card>{online.map(row)}</Card></>}
    {offline.length > 0 && <><SmallTitle>房主不在线</SmallTitle><Card>{offline.map(row)}</Card></>}
    {rooms.length === 0 && (roomsLoading ? <div className="mx-empty" role="status"><Spinner /><br />正在获取房间</div>
      : !flow.error && <div className="mx-empty">还没有房间{canCreateRoom && <><br />点右下角的加号创建一个</>}</div>)}
  </Page></section>
}
