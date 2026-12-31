import { easyTier } from '../../platform/easytier'
import { readServerPolicy } from '../../platform/serverConnection'
import type { HomeAsk } from '../homeProps'
import type { SavedServer } from '../savedServers'
import type { ConnectionFlow } from '../useConnectionFlow'
import { Card, Icon, IconBtn, Page, PillBtn, Row, SmallTitle } from './ui'

const ROLES: Record<string, string> = { root: '超级管理员', admin: '管理员', user: '普通用户' }

/** 已保存的服务器：点一行使用，行尾可删除。 */
export function ServerList({ flow, current, onPick }: { flow: ConnectionFlow; current?: SavedServer; onPick: (server: SavedServer) => unknown }) {
  if (!flow.savedServers.length) return <div className="mx-empty">登录成功后会自动保存</div>
  return <Card>{flow.savedServers.map(entry => {
    const inUse = entry.id === current?.id, selected = inUse || entry.id === flow.selectedCandidateId
    return <div className="mx-split" key={entry.id}>
      <button className="server-candidate-main" type="button" aria-pressed={selected} disabled={flow.loading} onClick={() => onPick(entry)}>
        <span>{entry.resolvedUrl}</span>
        <small className="server-candidate-meta">{entry.loginMode === 'guest' ? '游客' : `账号 ${entry.username}`}{flow.candidateAllowsUntrusted(entry) && '，证书例外'}</small>
      </button>
      {selected && <Icon name="check" />}
      {/* 正在使用的服务器不能删：删除会清掉当前连接的地址 */}
      {!inUse && <IconBtn icon="delete" label={`删除 ${entry.resolvedUrl} 的保存信息`} disabled={flow.loading} onClick={() => flow.setPendingDeleteId(entry.id)} />}
    </div>
  })}</Card>
}

/** 已登录时的“服务器”页。 */
export function ServerPage({ flow, onAsk }: { flow: ConnectionFlow; onAsk: (ask: HomeAsk) => void }) {
  const { session, connected, savedServers } = flow
  if (!session) return null
  const guest = session.user.role === 'guest'
  const current = savedServers.find(entry => entry.resolvedUrl === session.serverUrl && (guest ? entry.loginMode === 'guest' : entry.loginMode === 'account' && entry.username === session.user.username))
  return <Page title="服务器" sub={`${session.serverUrl.replace(/^https?:\/\//, '')}，${connected ? '已连接' : '正在连接'}`}>
    <SmallTitle>当前连接</SmallTitle>
    <Card>
      <Row title="账号" value={guest ? '游客' : `${session.user.username}，${ROLES[session.user.role] ?? '普通用户'}`} />
      {easyTier.supported() && <Row title="自动组网" value={!flow.meshAdvertised ? '服务器未开启' : flow.meshCompleted ? '已连接' : '后台连接中'} />}
      {readServerPolicy(session.serverUrl) && <Row title="证书例外" sub="已对这个服务器启用" end={<PillBtn onClick={() => onAsk({ kind: 'revoke' })}>撤销并断开</PillBtn>} />}
      <Row title="断开并更换服务器" primary onClick={() => onAsk({ kind: 'disconnect' })} />
    </Card>
    <SmallTitle>已保存</SmallTitle>
    <ServerList flow={flow} current={current} onPick={server => { if (server.id !== current?.id) onAsk({ kind: 'switch', server }) }} />
  </Page>
}
