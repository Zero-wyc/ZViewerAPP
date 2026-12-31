import { easyTier } from '../../platform/easytier'
import { readServerPolicy } from '../../platform/serverConnection'
import type { ConnectionFlow } from '../useConnectionFlow'
import { autoLoginText, connStateOf, type ConnState } from './connState'
import { AddressRow, Btn, Card, Icon, IconBtn, InputRow, Note, Page, PickRow, Row, RowMain, Seg, SmallTitle, Spinner, SwitchRow } from './ui'

const MODES = [{ value: 'auto', label: '自动', sub: '优先 HTTPS' }, { value: 'custom', label: '自定义完整地址' }] as const
const LOGIN_MODES = [{ value: 'account', label: '账号' }, { value: 'guest', label: '游客' }] as const
const ICON = { ok: ['check_circle_f', 'mx-st-ok'], warn: ['error_f', 'mx-st-warn'], bad: ['error_f', 'mx-st-bad'] } as const
const same = (a: string, b: string) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '')

function describe(state: ConnState, flow: ConnectionFlow): { icon: keyof typeof ICON | 'busy'; title: string; text: string; badge?: 'done' | 'busy' } {
  const typed = flow.serverUrl.trim(), actual = flow.selectedAddress || typed
  const reached = same(typed, actual) ? actual : `自动选用 ${actual}`
  switch (state) {
    case 'idle': return { icon: 'bad', title: '还不能连接', text: '' }
    case 'detecting': return { icon: 'busy', title: '正在检测服务器', text: typed }
    case 'meshing': return { icon: 'busy', title: '正在组网', text: '最多等约 20 秒，也可以直接登录', badge: 'busy' }
    case 'resume': return { icon: 'busy', title: '正在组网', text: `${autoLoginText(flow.username)}，最多等约 20 秒`, badge: 'busy' }
    case 'restore': return { icon: 'busy', title: '正在恢复上次的连接', text: typed }
    case 'meshok': return { icon: 'ok', title: '组网完成', text: reached, badge: 'done' }
    case 'meshfail': return { icon: 'warn', title: '组网失败，可直接登录', text: `将直接连接 ${actual}，组网会在后台继续重试` }
    case 'failed': return { icon: 'bad', title: '检测失败', text: '无法连接服务器，请检查地址和网络' }
    case 'loginerr': return { icon: 'bad', title: '登录失败', text: '' }
    default: return { icon: 'ok', title: '服务器可用', text: reached }
  }
}

/** 主按钮文字；busy 表示正在进行，按钮禁用。组网中不等待时用旁边的“直接登录”。 */
function mainButton(state: ConnState, guest: boolean): { text: string; busy?: boolean } {
  switch (state) {
    case 'idle': return { text: '连接并检测' }
    case 'detecting': return { text: '检测中', busy: true }
    case 'meshing': case 'resume': return { text: '组网中', busy: true }
    case 'restore': return { text: '正在恢复', busy: true }
    case 'logging': return { text: '正在连接', busy: true }
    case 'failed': return { text: '重新检测' }
    case 'meshfail': return { text: guest ? '以游客身份直接登录' : '直接登录' }
    default: return { text: guest ? '游客登录' : '登录' }
  }
}

/** 未登录时“服务器”页的内容。 */
export function ConnectPage({ flow, resuming, onCancelLogin }: { flow: ConnectionFlow; resuming: boolean; onCancelLogin: () => void }) {
  const state = connStateOf({ ...flow, meshSupported: easyTier.supported() })
  // 恢复会话期间改地址会取消恢复，但不会结束“正在恢复”状态，所以先锁住表单
  const locked = flow.loading || flow.restoring
  const guest = flow.mode === 'guest'
  // 直接用原地址恢复时仍可改填或手动登录，这会取消恢复；没有结果之前不写“服务器可用”
  const status = describe(resuming ? 'restore' : state, flow), button = mainButton(state, guest)
  const clearError = () => { if (flow.error) flow.setError('') } // 开始改账号密码后，上一次的登录错误不再适用
  const insecure = /^http:/i.test(flow.selectedAddress || flow.serverUrl.trim())
  return <Page title="服务器" sub="未连接" className="is-conn">
    <form onSubmit={flow.handleLogin}>
      <SmallTitle>连接</SmallTitle>
      <Card>
        <AddressRow id="server-url" title="地址" placeholder="192.168.1.10:3333" value={flow.serverUrl} disabled={locked}
          onChange={value => { flow.clearServerSelection(); flow.setServerUrl(value); flow.setAllowUntrusted(readServerPolicy(value)) }}
          end={<IconBtn icon="format_list_bulleted" label="选择已保存的服务器" aria-expanded={flow.serverMenuOpen} disabled={locked} onClick={() => { flow.setServerMenuOpen(true); flow.setPendingDeleteId(null) }} />} />
        <PickRow<'auto' | 'custom'> id="address-mode" title="连接模式" value={flow.addressMode} options={[...MODES]} disabled={locked}
          onPick={value => { flow.clearServerSelection(); flow.setAddressMode(value) }} />
        <SwitchRow title="允许不受信任的证书" sub={flow.allowUntrusted ? '仅对这个服务器生效，独立语音服务器仍会验证证书' : undefined} checked={flow.allowUntrusted} disabled={locked}
          onChange={event => { flow.clearServerSelection(); flow.setAllowUntrusted(event.target.checked) }} />
        {(state !== 'idle' || flow.error) && <Row className="mx-st-row" role="status"
          pre={status.icon === 'busy' ? <Spinner /> : <Icon name={ICON[status.icon][0]} className={ICON[status.icon][1]} />}
          title={status.badge ? <span className={status.badge === 'done' ? 'mesh-badge is-done' : 'mesh-badge'}>{status.title}</span> : status.title}
          sub={flow.error ? <span className="error-banner">{flow.error}</span> : status.text} />}
      </Card>
      {insecure && <Note>当前地址使用 HTTP，仅建议在局域网内使用；外网请用 HTTPS。</Note>}
      <SmallTitle>登录</SmallTitle>
      <Seg<'account' | 'guest'> label="登录方式" value={flow.mode} options={[...LOGIN_MODES]} disabled={locked} onChange={flow.setMode} />
      {guest ? <Card><div className="mx-row"><RowMain title="以 guest 身份进入" sub="可以浏览和加入房间，部分管理功能不可用" /></div></Card> : <Card>
        <InputRow id="username" title="用户名" placeholder="必填" autoCapitalize="none" autoComplete="username" spellCheck={false} value={flow.username} disabled={locked} onChange={event => { clearError(); flow.setUsername(event.target.value) }} />
        <InputRow id="password" title="密码" placeholder="必填" type={flow.showPassword ? 'text' : 'password'} autoCapitalize="none" autoComplete="current-password" spellCheck={false} value={flow.password} disabled={locked}
          onChange={event => { clearError(); flow.cancelPasswordRead(); flow.setPassword(event.target.value) }}
          end={<IconBtn icon={flow.showPassword ? 'visibility_off' : 'visibility'} label={flow.showPassword ? '隐藏密码' : '显示密码'} disabled={locked} onClick={() => flow.setShowPassword(!flow.showPassword)} />} />
      </Card>}
      <div className="mx-actions">
        <Btn type="submit" primary busy={button.busy} disabled={button.busy || flow.readingSavedPassword}>{button.text}</Btn>
        {(state === 'meshing' || state === 'resume') && <Btn onClick={flow.handleDirectMeshLogin}>直接登录</Btn>}
        {state === 'logging' && <Btn onClick={onCancelLogin}>取消连接</Btn>}
      </div>
    </form>
  </Page>
}
