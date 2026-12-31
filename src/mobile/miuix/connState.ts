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
  if (!facts.meshAdvertised || !facts.meshSupported) return 'ready'
  return facts.meshCompleted ? 'meshok' : 'meshfail'
}
