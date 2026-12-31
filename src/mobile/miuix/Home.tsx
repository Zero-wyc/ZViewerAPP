import { saveServerPolicy } from '../../platform/serverConnection'
import type { HomeProps, HomeTab } from '../homeProps'
import { ConnectPage } from './ConnectPage'
import { CreateRoomSheet } from './CreateRoomSheet'
import { Dialog, Sheet } from './layers'
import { NavAction, NavBar, type NavItem } from './nav'
import { RoomsPage, RoomsWaiting } from './RoomsPage'
import { ServerList, ServerPage } from './ServerPage'
import { SettingsPage, UpdateSheet } from './SettingsPage'
import { snack } from './snack'
import { useAppUpdate } from './useAppUpdate'

const TABS: NavItem<HomeTab>[] = [
  { value: 'rooms', label: '房间', icon: 'meeting_room_f' },
  { value: 'server', label: '服务器', icon: 'dns_f' },
  { value: 'settings', label: '设置', icon: 'settings_f' },
]

/** 登录前后共用的外壳：底栏和加号常驻，切换和登录时只换上面的内容。连接过程在外壳之上，不受切换影响。 */
export function Home({ flow, resuming, creation, tab, onTab, ask, onAsk, onCancelLogin, onOpenRoom }: HomeProps) {
  const updates = useAppUpdate()
  const { session, resetConnection } = flow
  const signedIn = flow.screen === 'rooms' && !flow.restoring && Boolean(session)
  const deleting = flow.pendingDeleteId, deletingUrl = flow.savedServers.find(server => server.id === deleting)?.resolvedUrl
  const revoke = () => {
    if (session) saveServerPolicy(session.serverUrl, false)
    flow.setAllowUntrusted(false)
    flow.setSelectedAddress('')
    resetConnection()
  }
  return <>
    <main className="mx-home has-nav">
      {tab === 'settings' ? <SettingsPage updates={updates} />
        : tab === 'rooms' ? signedIn ? <RoomsPage flow={flow} onOpenRoom={onOpenRoom} /> : <RoomsWaiting flow={flow} resuming={resuming} onConnect={() => onTab('server')} />
        : signedIn ? <ServerPage flow={flow} onAsk={onAsk} /> : <ConnectPage flow={flow} resuming={resuming} onCancelLogin={onCancelLogin} />}
      <div className="mx-navwrap">
        <NavBar items={TABS} value={tab} onChange={onTab} />
        <NavAction icon="add" label="创建房间" dim={!signedIn} hidden={signedIn && !flow.canCreateRoom}
          onClick={() => signedIn ? creation.setOpen(true) : snack('连接服务器后才能创建房间')} />
      </div>
    </main>
    <Sheet open={flow.serverMenuOpen} title="已保存的服务器" onClose={() => { flow.setServerMenuOpen(false); flow.setPendingDeleteId(null) }}>
      <ServerList flow={flow} onPick={flow.applySavedServer} />
    </Sheet>
    <CreateRoomSheet creation={creation} connected={flow.connected} />
    <UpdateSheet updates={updates} />
    <Dialog open={deleting !== null} title="删除这个服务器？" text={`${deletingUrl ? `将删除 ${deletingUrl}，` : ''}保存的账号和密码会一起删除`} ok="删除" danger
      onOk={() => deleting === null ? undefined : flow.deleteSavedServer(deleting)} onClose={() => flow.setPendingDeleteId(null)} />
    <Dialog open={ask?.kind === 'disconnect'} title="断开当前服务器？" text="会退出登录，之后可以连接其他服务器" ok="断开" onOk={resetConnection} onClose={() => onAsk(null)} />
    <Dialog open={ask?.kind === 'revoke'} title="撤销证书例外？" text="会断开当前连接，下次需要重新允许" ok="撤销并断开" danger onOk={revoke} onClose={() => onAsk(null)} />
    <Dialog open={ask?.kind === 'switch'} title="切换服务器？" text={ask?.kind === 'switch' ? `会断开当前连接，改连 ${ask.server.resolvedUrl}` : undefined} ok="切换" onClose={() => onAsk(null)}
      onOk={() => { if (ask?.kind !== 'switch') return; resetConnection(); return flow.applySavedServer(ask.server) }} />
  </>
}
