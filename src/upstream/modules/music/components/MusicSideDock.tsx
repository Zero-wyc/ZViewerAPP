/**
 * 一起听右侧悬浮工具坞（Hydrogen 侧栏范式）。
 *
 * 把「语音聊天 / 评论区 / 房间状态 / 流量统计」四个悬浮面板集成进一个右侧边栏：
 * - 默认隐藏，仅在屏幕右缘垂直居中处显示一条 5px 竖线把手；
 * - 鼠标移入竖线（或移入侧边栏）→ 侧边栏从右缘滑入悬浮展示（不挤压内容）；
 * - 鼠标移出 320ms 后自动收起（延迟避免从把手移动到面板途中误收）；
 * - 点击竖线可切换显隐（触屏设备无 hover 时的兜底交互）。
 *
 * 侧边栏内部为各面板纵向堆叠、同时可见（各自保留标题栏与高度上限，
 * 超出部分在侧边栏容器内滚动）；面板常挂载：useVoiceChat 的语音连接、
 * RoomInfoPanel 的房间监听与 CommentPanel 的评论监听不因滚动位置而中断。
 * 完整播放器覆盖层打开时由 MusicAppShell 门控整坞卸载，保持沉浸。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Socket } from 'socket.io-client'
import { X } from 'lucide-react'
import { VoiceChatPanel } from '@/modules/voice-chat/components/VoiceChatPanel'
import { TrafficPanel } from '@/modules/room/components/TrafficPanel'
import { RoomInfoPanel } from '@/modules/room/components/RoomInfoPanel'
import { CommentPanel, type CommentItem } from '@/components/CommentPanel'
import { cn } from '@/lib/utils'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'

interface MusicSideDockProps {
  socket: Socket | null
  roomId: string
  username?: string
  isHost: boolean
  /** 队列/房间管理权限（房主或房管），透传为语音禁言/踢出权限 */
  canManage: boolean
  showVoice?: boolean
  /** 移动房间已有独立房间/语音入口，侧栏仅保留评论。 */
  commentsOnly?: boolean
  /** Miuix 顶栏控制的聊天弹层状态。省略时保留旧侧栏的内部开关。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** 让外层在弹层关闭时统计未读消息，评论监听仍常驻。 */
  onNewComment?: (comment: CommentItem) => void
  /** 移动端使用顶栏入口时不再显示右缘竖线把手。 */
  hideHandle?: boolean
}

/** 鼠标移出后的收起延迟：覆盖「把手 → 面板」之间的空隙移动与误滑出 */
const DOCK_CLOSE_DELAY_MS = 320

export function MusicSideDock({
  socket,
  roomId,
  username,
  isHost,
  canManage,
  showVoice = true,
  commentsOnly = false,
  open: controlledOpen,
  onOpenChange,
  onNewComment,
  hideHandle = false,
}: MusicSideDockProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    const next = typeof value === 'function' ? value(open) : value
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }, [controlledOpen, onOpenChange, open])
  const showVoiceChatButton = useSystemSettingsStore(state => state.showVoiceChatButton)
  const showTrafficPanel = useSystemSettingsStore(state => state.showTrafficPanel)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const handleEnter = useCallback(() => {
    clearCloseTimer()
    setOpen(true)
  }, [clearCloseTimer])

  const handleLeave = useCallback(() => {
    clearCloseTimer()
    closeTimerRef.current = setTimeout(
      () => setOpen(false),
      DOCK_CLOSE_DELAY_MS
    )
  }, [clearCloseTimer])

  // 卸载时清理收起定时器
  useEffect(() => clearCloseTimer, [clearCloseTimer])

  return (
    <>
      {/* 右缘竖线把手：默认态的唯一可见元素；hover 滑出侧边栏，点击切换（触屏兜底） */}
      {!hideHandle && <button
        type="button"
        aria-expanded={open}
        aria-label={commentsOnly ? (open ? '收起侧边评论' : '展开侧边评论') : (open ? '收起侧边工具栏' : '展开侧边工具栏')}
        onPointerEnter={(event) => { if (!commentsOnly && event.pointerType === 'mouse') handleEnter() }}
        onPointerLeave={(event) => { if (!commentsOnly && event.pointerType === 'mouse') handleLeave() }}
        onClick={() => {
          clearCloseTimer()
          setOpen((value) => !value)
        }}
        className="music-dock-handle fixed inset-y-0 right-0 z-[46] my-auto flex h-28 w-5 touch-manipulation items-stretch justify-end bg-transparent p-0 max-md:h-44 max-md:w-8"
      >
        <span aria-hidden="true" className="pointer-events-none w-[5px] rounded-l-md max-md:w-2"
          style={{ backgroundColor: open ? 'var(--md-sys-color-primary)' : 'color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent)' }}
        />
      </button>}

      {/* 悬浮侧边栏：三面板纵向堆叠同时可见（各自高度上限 + 容器滚动兜底）。
          毛玻璃：半透明底 + backdrop 高斯模糊（移动端经 lt-blur-surface 降档 8px） */}
      <aside
        aria-hidden={!open}
        data-miuix-chat-sheet={commentsOnly ? 'true' : undefined}
        onPointerEnter={(event) => { if (!commentsOnly && event.pointerType === 'mouse') handleEnter() }}
        onPointerLeave={(event) => { if (!commentsOnly && event.pointerType === 'mouse') handleLeave() }}
        className={cn(
          'music-side-dock lt-blur-surface fixed right-1.5 top-1/2 z-[45] flex w-[344px] max-w-[calc(100vw-1.5rem)] -translate-y-1/2 flex-col overflow-hidden',
          'rounded-[var(--md-sys-shape-corner)] transition-all duration-300',
          open
            ? 'pointer-events-auto translate-x-0 opacity-100'
            : 'invisible pointer-events-none translate-x-6 opacity-0'
        )}
        style={{
          maxHeight: 'min(760px, calc(100vh - 100px))',
          backgroundColor:
            'color-mix(in srgb, var(--md-sys-color-surface-container) 90%, transparent)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          border:
            '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 60%, transparent)',
          boxShadow: '0 8px 28px color-mix(in srgb, var(--md-sys-color-shadow) 18%, transparent)',
        }}
      >
        {commentsOnly && <header className="music-chat-sheet-header">
          <strong>聊天</strong>
          <button type="button" aria-label="关闭聊天" onClick={() => setOpen(false)}><X size={20} /></button>
        </header>}
        {/* 内容区：三面板纵向堆叠、常挂载（保持语音连接/房间监听）。
            side-dock-body：内嵌 glass-card 面板去白底只留分隔描边（见 index.css） */}
        <div className="side-dock-body zen-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
          {/* 语音聊天（成员较多时面板内部滚动，高度上限保护后面面板可见性） */}
          {!commentsOnly && showVoice && <div className="flex min-h-0 shrink-0 flex-col">
            <VoiceChatPanel
              embedded
              visible={showVoiceChatButton}
              socket={socket}
              roomId={roomId}
              username={username}
              canManageVoice={canManage}
            />
          </div>}
          {/* 评论区（房间成员实时讨论；一起听无视频画面，隐藏弹幕开关）。
              评论监听常挂载：收起侧栏不中断 new-comment 监听 */}
          <div className="flex h-[min(42vh,360px)] min-h-0 shrink-0 flex-col">
            <CommentPanel
              socket={socket}
              roomId={roomId}
              commentsOnly
              allowDanmaku={false}
              onNewComment={onNewComment}
            />
          </div>
          {/* 房间状态（成员/设置较多，内部滚动） */}
          {!commentsOnly && <div className="max-h-[min(56vh,460px)] shrink-0 overflow-y-auto">
            <RoomInfoPanel roomId={roomId} isHost={isHost} />
          </div>}
          {/* 流量统计（内容较少，自适应高度） */}
          {!commentsOnly && showTrafficPanel && <div className="shrink-0">
            <TrafficPanel embedded />
          </div>}
        </div>
      </aside>
    </>
  )
}
