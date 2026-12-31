import type { BilibiliQrSession } from '../../platform/contracts'
import type { BilibiliResolveSource } from '../../platform/bilibiliResolvePreference'
import { Sheet } from './layers'
import { Card, Icon, Note, PickRow, Row } from './ui'

export interface BilibiliSheetProps {
  open: boolean
  onClose: () => void
  user: { name: string; vip: boolean } | null
  busy: boolean
  qr: BilibiliQrSession | null
  status: string
  expired: boolean
  error: string
  /** 只有安卓能把二维码存进相册 */
  canSaveQr: boolean
  source: BilibiliResolveSource
  hostAllowed: boolean
  onLogin: () => void
  onLogout: () => void
  onSaveQr: () => void
  onSource: (value: BilibiliResolveSource) => void
}

export function BilibiliSheet(props: BilibiliSheetProps) {
  const { user, busy, qr, canSaveQr, hostAllowed, source } = props
  return <Sheet open={props.open} title="哔哩哔哩账号" onClose={props.onClose}>
    {user ? <>
      <Card>
        <Row pre={<span className="mx-av">{[...user.name][0]}</span>} title={user.name} sub={user.vip ? '大会员' : '普通账号'} />
        <Row title={busy ? '正在获取二维码' : '切换账号'} disabled={busy} onClick={props.onLogin} />
        <Row title="退出登录" danger onClick={props.onLogout} />
      </Card>
      <Note>默认选用本机能播放的最高画质，不含 HDR 和杜比视界。</Note>
    </> : <>
      <Card><Row title={busy ? '正在获取二维码' : qr ? '重新获取二维码' : '获取登录二维码'} primary disabled={busy} onClick={props.onLogin} /></Card>
      <Note>登录信息加密保存在本机，不会发送给 ZViewer 服务器。</Note>
    </>}
    {props.error && <Card><Row role="alert" pre={<Icon name="error_f" className="mx-st-bad" />} title={props.error} /></Card>}
    {qr && <>
      <img className="mx-qr" data-off={props.expired ? '1' : undefined} src={qr.qrDataUrl} alt="哔哩哔哩登录二维码" />
      {!props.expired && props.status && <Note center role="status">{props.status}</Note>}
      {canSaveQr && !props.expired && <Card><Row title="保存二维码" onClick={props.onSaveQr} /></Card>}
      {!props.expired && <Note>可以用另一台设备扫码。在这台手机上登录时，先{canSaveQr ? '保存二维码' : '截图'}，再在哔哩哔哩“扫一扫”里从相册识别。</Note>}
    </>}
    <Card>
      <PickRow title="解析来源" value={source} disabled={!hostAllowed} onPick={props.onSource}
        sub={!hostAllowed ? '管理员已关闭房主账号解析' : source === 'host' ? 'CLI 模式启用时用房主账号解析；添加影片时的预览除外' : 'CLI 模式启用时用本机账号解析'}
        options={[{ value: 'host', label: '房主账号' }, { value: 'local', label: '本机账号' }]} />
    </Card>
  </Sheet>
}
