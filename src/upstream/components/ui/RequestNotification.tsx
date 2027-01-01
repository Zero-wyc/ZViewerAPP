import { usePortalHost } from '@/lib/portal-host'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { X, Check, ChevronRight } from 'lucide-react'
import { Button } from './Button'
import { cn } from '@/lib/utils'
import { useSocket } from '@/hooks/useSocket'
import { Notice, YesNo } from '../../../mobile/miuix/room/Notice'
import { noticeHost, watchNoticeHost } from '../../../mobile/miuix/room/noticeHost'
import { topPanel, watchPanels } from '../../../mobile/miuix/openPanels'
import { placeSnacks } from '../../../mobile/miuix/placement'
import { createRequestNotificationState } from './requestNotificationState'

export interface RequestNotificationItem {
  /** 唯一标识，用于 React key 与状态管理 */
  id: string
  /** 通知标题，如「跳转申请」「暂停申请」「观看请求」 */
  title: string
  /** 通知正文（ReactNode 允许高亮用户名/时间等关键字） */
  content: React.ReactNode
  /** 同意按钮文本，默认「同意」 */
  okText?: string
  /** 拒绝按钮文本，默认「拒绝」 */
  cancelText?: string
  /** 同意回调 */
  onOk?: () => void
  /** 拒绝回调 */
  onCancel?: () => void
  /**
   * 自动关闭延时（毫秒），0 表示不自动关闭。
   * 默认 8000ms 后自动按拒绝处理（避免长时间堆积）。
   */
  autoCloseMs?: number
}

export interface RequestNotificationProps {
  /** 当前展示的通知列表（通常同时只展示 1-3 条） */
  items: RequestNotificationItem[]
  /** 通知被关闭（手动 X 或自动超时）时的统一回调，参数为对应 item.id */
  onClose: (id: string) => void
}

/**
 * 房主端顶部居中申请通知组件。
 *
 * 替代原 ConfirmModal 居中弹窗：观众申请（加入/跳转/暂停）从屏幕顶部居中
 * 滑入显示，不遮挡正在观看的内容。多条通知垂直堆叠，最新一条在底部。
 *
 * - 自动超时：默认 8s 后自动按「拒绝」处理（避免遗漏堆积）
 * - 手动关闭：右上角 X 按钮等同于「拒绝」
 * - ESC 关闭最新一条
 * - 同意/拒绝后通知立即消失
 */
export function RequestNotification({
  items,
  onClose,
}: RequestNotificationProps) {
  const portalHost = usePortalHost()
  const strip = useSyncExternalStore(watchNoticeHost, noticeHost)
  const panel = useSyncExternalStore(watchPanels, topPanel)
  const state = useRef(createRequestNotificationState())
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set())
  const container = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<CSSProperties>({})
  const useStrip = Boolean(strip && !panel)
  const deadlines = items.map(item => ({
    item,
    deadline: state.current.deadline(item.id, item.autoCloseMs ?? 8000),
  }))

  const handleAction = useCallback((item: RequestNotificationItem, accepted: boolean) => {
    if (!state.current.claim(item.id)) return
    setLeavingIds(previous => new Set(previous).add(item.id))
    if (accepted) item.onOk?.()
    else item.onCancel?.()
    window.setTimeout(() => onClose(item.id), 380)
  }, [onClose])

  useEffect(() => {
    state.current.prune(new Set(items.map(item => item.id)))
    setLeavingIds(previous => {
      const next = new Set([...previous].filter(id => items.some(item => item.id === id)))
      return next.size === previous.size ? previous : next
    })
  }, [items])

  useEffect(() => {
    const timers: number[] = []
    for (const { item } of deadlines) {
      if ((item.autoCloseMs ?? 8000) <= 0) continue
      const remaining = state.current.remaining(item.id)
      if (remaining <= 0) handleAction(item, false)
      else timers.push(window.setTimeout(() => handleAction(item, false), remaining))
    }
    return () => timers.forEach(timer => window.clearTimeout(timer))
  }, [deadlines, handleAction])

  useLayoutEffect(() => {
    if (useStrip) return
    const update = () => {
      const node = container.current
      if (!node) return
      const currentPanel = panel?.isConnected ? panel : null
      if (!currentPanel) {
        setPlacement(previous => Object.keys(previous).length === 0 ? previous : {})
        return
      }
      const header = currentPanel.querySelector<HTMLElement>('.mx-sheet-head, .zv-modal-header, h2') ?? currentPanel
      const safeTop = parseFloat(getComputedStyle(node).scrollPaddingTop) || 0
      const top = placeSnacks(
        currentPanel.getBoundingClientRect().top,
        header.getBoundingClientRect().bottom,
        node.offsetHeight,
        safeTop,
      )
      setPlacement(previous => previous.top === top && previous.bottom === 'auto' ? previous : { top, bottom: 'auto' })
    }
    update()
    const timer = window.setInterval(update, 150)
    window.addEventListener('resize', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('resize', update)
    }
  }, [panel, useStrip, items.length])

  // ESC 关闭最新一条（仅当有通知时）
  useEffect(() => {
    if (items.length === 0) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 关闭最后一条（数组末尾为最新）
        const latest = items[items.length - 1]
        if (latest) handleAction(latest, false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [items, handleAction])

  if (items.length === 0) return null

  const cards = deadlines.map(({ item, deadline }) => (
    <NotificationCard
      key={item.id}
      item={item}
      deadline={deadline}
      leaving={leavingIds.has(item.id)}
      onAction={accepted => handleAction(item, accepted)}
      strip={useStrip}
    />
  ))

  // 一起看页面有自己的提示区，申请排在标签下面，不盖住视频
  if (useStrip) return createPortal(cards, strip!)

  return createPortal(
    <div
      ref={container}
      className="zen-request-container fixed left-1/2 z-[1400] flex w-96 max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col gap-2"
      style={{ ...placement, pointerEvents: 'none', perspective: '800px' }}
    >
      {cards}
    </div>,
    portalHost ?? document.body
  )
}

interface NotificationCardProps {
  item: RequestNotificationItem
  deadline: number | null
  leaving: boolean
  onAction: (accepted: boolean) => void
  strip?: boolean
}

function NotificationCard({ item, deadline, leaving, onAction, strip = false }: NotificationCardProps) {
  const { connected } = useSocket()
  const { autoCloseMs = 8000 } = item

  const remaining = deadline === null ? 0 : Math.max(0, deadline - Date.now())
  if (strip) return <Notice timeout={remaining} end={<YesNo yes={item.okText} no={item.cancelText} disabled={leaving || !connected} onAnswer={onAction} />}>{item.content}</Notice>

  return (
    <div
      className={cn(
        'pointer-events-auto overflow-hidden rounded-[var(--md-sys-shape-corner)] border border-[var(--glass-border)] bg-[var(--md-sys-color-surface-container)] text-[var(--md-sys-color-on-surface)] shadow-lg',
        leaving ? 'zen-notification-exit' : 'zen-notification-enter'
      )}
      style={{
        boxShadow:
          '0 12px 32px -8px color-mix(in srgb, var(--md-sys-color-shadow) 45%, transparent), 0 0 0 1px color-mix(in srgb, var(--md-sys-color-primary) 12%, transparent)',
        transformStyle: 'preserve-3d',
      }}
      role="dialog"
      aria-live="polite"
    >
      {/* 顶部自动关闭进度条 */}
      {autoCloseMs > 0 && (
        <div className="relative h-0.5 w-full overflow-hidden bg-[var(--md-sys-color-surface-container-highest)]">
          <div
            className="absolute left-0 top-0 h-full bg-[var(--md-sys-color-primary)]"
            style={{
              animation: `request-notification-shrink ${remaining}ms linear forwards`,
              boxShadow:
                '0 0 6px color-mix(in srgb, var(--md-sys-color-primary) 50%, transparent)',
            }}
          />
        </div>
      )}

      <div className="p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ChevronRight
              className="h-4 w-4 shrink-0"
              style={{ color: 'var(--md-sys-color-primary)' }}
            />
            <span
              className="text-sm font-semibold"
              style={{ color: 'var(--md-sys-color-on-surface)' }}
            >
              {item.title}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onAction(false)}
            aria-label="关闭"
            className="rounded-[var(--md-sys-radius-small)] p-0.5 text-[var(--md-sys-color-on-surface-variant)] transition-all hover:bg-[var(--md-sys-color-surface-container)] hover:text-[var(--md-sys-color-on-surface)] hover:scale-110 active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="mt-2 text-sm leading-relaxed"
          style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
        >
          {item.content}
        </div>

        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="h-8 px-3 text-xs"
            onClick={() => onAction(false)}
          >
            {item.cancelText ?? '拒绝'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-8 px-3 text-xs"
            icon={<Check className="h-3.5 w-3.5" />}
            onClick={() => onAction(true)}
          >
            {item.okText ?? '同意'}
          </Button>
        </div>
      </div>

      <style>{`
        @keyframes request-notification-shrink {
          from { width: 100%; }
          to { width: 0%; }
        }
      `}</style>
    </div>
  )
}
