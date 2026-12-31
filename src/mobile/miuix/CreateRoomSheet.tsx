import type { RoomCreation } from '../homeProps'
import type { RoomMode } from '../useConnectionFlow'
import { Sheet } from './layers'
import { Btn, Card, InputRow, Note, Seg, SliderRow, SwitchRow } from './ui'

export function CreateRoomSheet({ creation, connected, error }: { creation: RoomCreation; connected: boolean; error: string }) {
  const modes: { value: RoomMode; label: string }[] = [
    { value: 'watch-together', label: '一起看' },
    ...(creation.screenShare ? [{ value: 'screen-share' as const, label: '投屏' }] : []),
    { value: 'listen-together', label: '一起听' },
  ]
  return <Sheet open={creation.open} title="创建房间" onClose={() => { if (!creation.creating) creation.setOpen(false) }}>
    <form onSubmit={creation.submit}>
      <div className="mx-inset"><Seg label="房间模式" value={creation.mode} options={modes} onChange={creation.setMode} /></div>
      <Card>
        <InputRow id="room-name" title="名称" placeholder="留空自动生成" maxLength={80} value={creation.name} onChange={event => creation.setName(event.target.value)} />
        <InputRow id="room-password" title="密码" placeholder="可选" type="password" autoComplete="new-password" value={creation.password} onChange={event => creation.setPassword(event.target.value)} />
      </Card>
      <Card>
        <SliderRow title="人数上限" value={creation.maxViewers} min={1} max={100} unit=" 人" onChange={creation.setMaxViewers} />
        <SwitchRow title="加入需要批准" sub="观众加入前由房主确认" checked={creation.requireApproval} onChange={event => creation.setRequireApproval(event.target.checked)} />
      </Card>
      {error && <Note role="alert"><span className="mx-st-bad">{error}</span></Note>}
      <div className="mx-actions"><Btn type="submit" primary busy={creation.creating} disabled={creation.creating || !connected}>{creation.creating ? '正在创建' : connected ? '创建并进入' : '正在连接服务器'}</Btn></div>
    </form>
  </Sheet>
}
