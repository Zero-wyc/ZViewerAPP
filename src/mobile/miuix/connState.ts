import type { ConnectPhase } from '../useConnectionFlow'

/** 连接页的 11 种状态 */
export type ConnState = 'idle' | 'detecting' | 'meshing' | 'resume' | 'restore' | 'meshok' | 'meshfail' | 'ready' | 'failed' | 'loginerr' | 'logging'

export interface ConnFacts {
  loading: boolean
  restoring: boolean
  connectPhase: ConnectPhase
  error: string
  meshAdvertised: boolean
  meshCompleted: boolean
  meshSupported: boolean
}

/** 从连接逻辑的字段得出要显示的状态，从上往下先中先用。只读取，不改变连接过程。 */
export function connStateOf(facts: ConnFacts): ConnState {
  if (facts.loading) return 'logging'
  if (facts.restoring) return facts.connectPhase === 'meshing' ? 'resume' : 'restore'
  if (facts.connectPhase !== 'ready') return facts.connectPhase
  if (facts.error) return 'loginerr'
  // 先看是否已经组好：恢复会话时没有单独的“服务器支持组网”检测结果，但组网可能已经完成
  if (facts.meshCompleted) return 'meshok'
  return facts.meshAdvertised && facts.meshSupported ? 'meshfail' : 'ready'
}

/** “服务器”页的自动组网一行，判断顺序与上面一致。 */
export function meshLabel(facts: Pick<ConnFacts, 'meshAdvertised' | 'meshCompleted'>): string {
  return facts.meshCompleted ? '已连接' : facts.meshAdvertised ? '后台连接中' : '服务器未开启'
}

/** 组网后自动登录的说明；游客没有用户名。 */
export function autoLoginText(username: string): string {
  return username ? `完成后用 ${username} 自动登录` : '完成后自动登录'
}
