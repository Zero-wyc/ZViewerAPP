import type { FormEvent } from 'react'
import type { SavedServer } from './savedServers'
import type { ConnectionFlow, Room, RoomMode } from './useConnectionFlow'

export type HomeTab = 'rooms' | 'server' | 'settings'

/** 需要用户确认的操作 */
export type HomeAsk = { kind: 'disconnect' } | { kind: 'revoke' } | { kind: 'switch'; server: SavedServer }

export interface RoomCreation {
  open: boolean
  setOpen: (value: boolean) => void
  creating: boolean
  name: string
  setName: (value: string) => void
  password: string
  setPassword: (value: string) => void
  maxViewers: number
  setMaxViewers: (value: number) => void
  requireApproval: boolean
  setRequireApproval: (value: boolean) => void
  mode: RoomMode
  setMode: (value: RoomMode) => void
  /** 设备支持投屏时才显示投屏模式 */
  screenShare: boolean
  /** 本次创建失败的原因；不含房间列表的错误 */
  error: string
  submit: (event: FormEvent) => Promise<void>
}

export interface HomeProps {
  flow: ConnectionFlow
  /** 已改用原地址恢复上次的会话，还没有结果 */
  resuming: boolean
  creation: RoomCreation
  tab: HomeTab
  onTab: (tab: HomeTab) => void
  ask: HomeAsk | null
  onAsk: (ask: HomeAsk | null) => void
  onCancelLogin: () => void
  onOpenRoom: (room: Room) => Promise<void>
}
