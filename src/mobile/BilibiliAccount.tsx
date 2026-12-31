import { useEffect, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { message } from '@/components/ui/message'
import { embeddedBilibiliProxy, isEmbeddedBilibiliHost, startEmbeddedProxy, useEmbeddedProxyStatus } from '../platform/bilibiliProxy'
import type { BilibiliQrSession } from '../platform/contracts'
import { setBilibiliResolvePreference, useBilibiliResolvePreference } from '../platform/bilibiliResolvePreference'
import { getRuntimePlatform } from '../platform/runtime'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'
import { BilibiliSheet } from './miuix/BilibiliSheet'
import { snack } from './miuix/snack'
import { MIUIX_UI } from './miuix/flag'
import { Row } from './miuix/ui'

const notify = (text: string) => { if (MIUIX_UI) snack(text); else message.success(text) }

/** row：在设置页显示为一行；否则是房间设置里的图标按钮。 */
export function BilibiliAccount({ className = '', row = false }: { className?: string; row?: boolean }) {
  const proxy = useEmbeddedProxyStatus()
  const [open, setOpen] = useState(false)
  const [qr, setQr] = useState<BilibiliQrSession | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [expired, setExpired] = useState(false)
  const generation = useRef(0)
  const preferredResolveSource = useBilibiliResolvePreference()
  const allowCliHostResolve = useSystemSettingsStore(s => s.allowCliHostResolve)
  const selectedResolveSource = allowCliHostResolve ? preferredResolveSource : 'local'
  useEffect(() => { void startEmbeddedProxy() }, [])
  useEffect(() => {
    if (!open || !qr) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const result = await embeddedBilibiliProxy.pollQr(qr.qrcodeKey)
        if (cancelled) return
        if (result.loggedIn) { setQr(null); setError(''); notify('已登录，默认自动最高画质'); return }
        if (result.status === 3) { setExpired(true); setError('二维码已过期，请重新获取'); return }
        setStatus(result.status === 1 ? '已扫码，请在 B 站确认登录' : '等待扫码')
        timer = setTimeout(poll, 2500)
      } catch (err) {
        if (!cancelled) { setStatus(''); setError(err instanceof Error ? err.message : '登录检查失败，请重试') } // 已停止查询，不再写“等待扫码”
      }
    }
    void poll()
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
  }, [open, qr])
  const close = () => {
    generation.current++
    setOpen(false); setQr(null); setBusy(false); setError(''); setStatus(''); setExpired(false)
    void embeddedBilibiliProxy.cancelQr().catch(() => {})
  }
  const login = async () => {
    const seq = ++generation.current
    setBusy(true); setError(''); setExpired(false); setStatus('等待扫码'); setQr(null)
    try {
      await startEmbeddedProxy()
      const result = await embeddedBilibiliProxy.createQr()
      if (seq === generation.current) setQr(result)
    } catch (err) { if (seq === generation.current) setError(err instanceof Error ? err.message : '获取二维码失败') }
    finally { if (seq === generation.current) setBusy(false) }
  }
  // 关闭弹层后才返回的失败不再显示，否则下次打开会看到旧错误
  const run = async (task: Promise<unknown>, done?: string) => {
    const seq = generation.current
    try { await task; if (done) notify(done) } catch (err) { if (seq === generation.current) setError(err instanceof Error ? err.message : String(err)) }
  }
  const logout = () => void run(embeddedBilibiliProxy.logout())
  const saveQr = () => { if (qr && !expired) void run(embeddedBilibiliProxy.saveQr(), '二维码已保存或已打开分享入口') }
  if (!isEmbeddedBilibiliHost()) return null
  const resolveSourcePicker = <div className="bili-account-panel">
    <p className="m-0">解析来源</p>
    <div className="grid grid-cols-2 gap-1 rounded-md border border-white/10 p-1" role="group" aria-label="B站解析来源">
      <button type="button" aria-pressed={selectedResolveSource === 'host'} disabled={!allowCliHostResolve}
        className={`rounded px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-45 ${selectedResolveSource === 'host' ? 'bg-white/15 text-white' : 'text-white/70'}`}
        onClick={() => setBilibiliResolvePreference('host')}>房主账号</button>
      <button type="button" aria-pressed={selectedResolveSource === 'local'}
        className={`rounded px-3 py-2 text-sm ${selectedResolveSource === 'local' ? 'bg-white/15 text-white' : 'text-white/70'}`}
        onClick={() => setBilibiliResolvePreference('local')}>本机账号</button>
    </div>
    <p className="m-0 text-xs opacity-70">
      {allowCliHostResolve
        ? selectedResolveSource === 'host'
          ? 'CLI 模式启用时使用房间房主的 B 站身份解析，媒体由本机 CLI 转发。添加影片预览没有影片编号，无法使用房主身份解析。'
          : 'CLI 模式启用时使用本机 B 站账号；未启用 CLI 时仍按房间的服务器解析设置处理。'
        : '管理员已关闭 CLI 房主身份解析。CLI 模式使用本机 B 站账号；未启用 CLI 时按服务器解析设置处理。'}
    </p>
  </div>
  const trigger = <button className={`bilibili-account-trigger ${className}`} type="button" data-logged-in={proxy.loggedIn}
      aria-label={`B 站账号 · ${proxy.loggedIn ? '已登录' : '未登录'}`} title={`B 站账号 · ${proxy.loggedIn ? '已登录' : '未登录'}`}
      onClick={() => setOpen(true)}>
      <span className="bilibili-status-icon" aria-hidden="true" style={{
        maskImage: `url("${import.meta.env.BASE_URL}bilibili.svg")`, WebkitMaskImage: `url("${import.meta.env.BASE_URL}bilibili.svg")`,
      }} />
    </button>
  if (MIUIX_UI) return <>
    {row ? <Row title="哔哩哔哩账号" value={proxy.loggedIn ? proxy.user?.name || '已登录' : '未登录'} arrow onClick={() => setOpen(true)} /> : trigger}
    <BilibiliSheet open={open} onClose={close} busy={busy} qr={qr} status={status} expired={expired} error={error || proxy.error || ''}
      user={proxy.loggedIn ? { name: proxy.user?.name || '哔哩哔哩用户', vip: Boolean(proxy.user?.vipStatus) } : null}
      canSaveQr={getRuntimePlatform() === 'android'} source={selectedResolveSource} hostAllowed={allowCliHostResolve}
      onLogin={() => void login()} onLogout={logout} onSaveQr={saveQr}
      onSource={setBilibiliResolvePreference} />
  </>
  return <>
    {trigger}
    <Modal open={open} title={<span className="bili-account-title"><span>B站账号</span>{proxy.loggedIn && <>·<span className="bili-account-login-state">已登录</span></>}</span>} onClose={close} footer={null}>
      {proxy.loggedIn ? <div className="bili-account-panel">
        <p>{proxy.user?.name || 'B 站用户'} · {proxy.user?.vipStatus ? '大会员' : '普通账号'}</p>
        <p>默认自动选择本机可播放的最高普通画质；高画质不可用时优先 720p。自动模式排除 HDR 和杜比视界。</p>
        <button className="mobile-text-button" disabled={busy} onClick={() => void login()}>{busy ? '正在获取二维码' : '切换 B 站账号'}</button>
        <button className="mobile-text-button" onClick={logout}>退出 B 站登录</button>
      </div> : <div className="bili-account-panel">
        <p>登录后默认自动最高画质。登录凭据加密保存在本机，不发送给 ZViewer 服务器。</p>
        <button className="mobile-text-button" disabled={busy} onClick={() => void login()}>{busy ? '正在获取二维码' : qr ? '重新获取二维码' : '获取登录二维码'}</button>
      </div>}
      {resolveSourcePicker}
      {qr && <div className="bili-account-panel">
        <img src={qr.qrDataUrl} alt="B站登录二维码" style={{ width: 220, maxWidth: '100%', display: 'block', margin: '16px auto' }} />
        <p>{status}</p>
        {getRuntimePlatform() === 'android' && <button className="mobile-text-button" onClick={saveQr}>保存二维码</button>}
        <p>{getRuntimePlatform() === 'harmony' ? '可用另一设备扫码；同一手机请截图后在 B 站“扫一扫”中从相册识别。' : '同一手机可保存二维码后，在 B 站“扫一扫”中从相册识别；也可使用另一设备扫码。'}</p>
      </div>}
      {(error || proxy.error) && <p role="alert">{error || proxy.error}</p>}
    </Modal>
  </>
}
