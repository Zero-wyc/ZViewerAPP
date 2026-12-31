import { usePortalHost } from '@/lib/portal-host'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Maximize, Minimize } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './Button'
import { useIsMobile } from '@/hooks/useMediaQuery'
import { useSheetDrag } from './useSheetDrag'
import { MIUIX_UI } from '../../../mobile/miuix/flag'
import { useLayerSolid, useOverlay } from '../../../mobile/miuix/layers'
import { Icon } from '../../../mobile/miuix/ui'

const MODAL_ANIMATION_DURATION = 220

export interface ModalProps {
  open: boolean
  onClose: () => void
  title?: React.ReactNode
  headerActions?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  className?: string
  container?: HTMLElement | null
  expandable?: boolean
  variant?: 'dialog' | 'sheet'
  /** 保留关闭时的内容挂载，供需要持续监听房间事件的面板使用。 */
  keepMounted?: boolean
}

export function Modal({
  open,
  onClose,
  title,
  headerActions,
  children,
  footer,
  className,
  container,
  expandable = false,
  variant = 'dialog',
  keepMounted = false,
}: ModalProps) {
  const autoHost = usePortalHost()
  const isMobile = useIsMobile()
  const isSheet = variant === 'sheet' && isMobile
  const [expanded, setExpanded] = useState(false)
  const [viewport, setViewport] = useState(() => ({ height: window.visualViewport?.height ?? window.innerHeight, top: window.visualViewport?.offsetTop ?? 0 }))
  const backRef = useRef(() => {})
  backRef.current = () => { if (expanded && !isSheet) setExpanded(false); else onClose() }
  useEffect(() => { if (!open) setExpanded(false) }, [open])
  useEffect(() => {
    if (!open) return
    const update = () => setViewport({ height: window.visualViewport?.height ?? window.innerHeight, top: window.visualViewport?.offsetTop ?? 0 })
    update()
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => { window.visualViewport?.removeEventListener('resize', update); window.visualViewport?.removeEventListener('scroll', update); window.removeEventListener('resize', update) }
  }, [open])
  const [visible, setVisible] = useState(open)
  const [exiting, setExiting] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevOpenRef = useRef(open)

  useLayoutEffect(() => {
    if (open && !prevOpenRef.current) {
      setVisible(true)
      setExiting(false)
    } else if (!open && prevOpenRef.current) {
      setExiting(true)
      closeTimerRef.current = setTimeout(() => {
        setVisible(false)
        setExiting(false)
      }, MODAL_ANIMATION_DURATION)
    }
    prevOpenRef.current = open

    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
    }
  }, [open])

  const panelRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const sheetDrag = useSheetDrag(panelRef, scrimRef, onClose, isSheet, open)
  const titleId = useId()
  // 返回键、Esc、滚动锁定、焦点归还和“压在视频上用纯色”都由客户端的弹层底座处理
  useOverlay(open, () => backRef.current(), panelRef)
  const solid = useLayerSolid(open)
  const surface = MIUIX_UI && `mx-glass is-popup${solid}`
  // 收起途中保留关闭前的内容；keepMounted 的面板要持续更新，不冻结
  const live = { title, headerActions, children, footer }
  const view = useRef(live)
  if (open || keepMounted) view.current = live
  const shown = view.current

  if (!visible && !open && !keepMounted) return null

  const header = (
    <div className={cn('flex shrink-0 flex-wrap items-start justify-between gap-2', 'zv-modal-header', isSheet && 'zv-sheet-header')}>
      {shown.title ? (
        <h3 id={titleId} className="min-w-0 max-w-full flex-[0_1_auto] break-words text-lg font-semibold text-[var(--md-sys-color-on-surface)]">
          {shown.title}
        </h3>
      ) : (
        <span />
      )}
      <div className="zv-modal-tools ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-2">
        {shown.headerActions && <div className="zv-modal-extra flex flex-wrap items-center gap-2">{shown.headerActions}</div>}
        {!isSheet && expandable && <button type="button" aria-label={expanded ? '退出面板全屏' : '面板全屏'} onClick={() => setExpanded(value => !value)} className="zv-modal-expand rounded p-2 text-[var(--md-sys-color-on-surface-variant)]">{expanded ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}</button>}
        <button
          type="button"
          aria-label="关闭面板"
          onClick={onClose}
          className="zv-modal-close rounded-[var(--md-sys-shape-corner)] p-1 text-[var(--md-sys-color-on-surface-variant)] transition-all hover:bg-[var(--md-sys-color-surface-container)] hover:text-[var(--md-sys-color-on-surface)] hover:scale-110 active:scale-95"
        >
          <Icon name="close" />
        </button>
      </div>
    </div>
  )

  return createPortal(
    <div
      className={cn('secondary-panel fixed inset-x-0 flex justify-center', isSheet ? 'items-end zv-sheet-layer' : 'items-center zv-dialog-layer')}
      data-open={open ? '1' : undefined}
      style={{ display: visible || open ? undefined : 'none', pointerEvents: open ? undefined : 'none', zIndex: 999, top: viewport.top, height: viewport.height, padding: isSheet ? 'var(--zv-sheet-pad, max(8px, var(--app-safe-top, 0px)) 0 0)' : 'var(--zv-dialog-pad, max(8px, var(--app-safe-top, 0px)) max(8px, var(--app-safe-right, 0px)) max(8px, var(--app-safe-bottom, 0px)) max(8px, var(--app-safe-left, 0px)))', transform: 'translateZ(0)' }}
      // 阻止滚轮事件冒泡到 document，防止触发底层页面滚动
      onWheel={(e) => e.stopPropagation()}
    >
      <div
        ref={scrimRef}
        className={cn(
          'zv-modal-scrim absolute inset-0 bg-black/40',
          exiting ? 'zen-modal-backdrop-exit' : 'zen-modal-backdrop-enter',
          isSheet && 'zv-sheet-scrim'
        )}
        style={{
          // 蒙层模糊度跟随主题设置（取 glass-blur 的 40%，避免大模糊度时背景过度模糊）
          backdropFilter: 'var(--zv-scrim-filter, blur(var(--glass-blur-mask)))',
          WebkitBackdropFilter: 'var(--zv-scrim-filter, blur(var(--glass-blur-mask)))',
        }}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={shown.title ? titleId : undefined}
        tabIndex={-1}
        data-state={isSheet ? (open ? 'open' : 'closing') : undefined}
        className={isSheet ? cn('zv-sheet', surface, className) : cn(
          'glass-strong relative z-10 flex w-full max-w-md flex-col overflow-hidden rounded-[var(--md-sys-shape-corner)] p-6 shadow-lg',
          exiting ? 'zen-modal-content-exit' : 'zen-modal-content-enter',
          'zv-dialog', surface,
          className,
          expanded && '!h-full !max-w-none'
        )}
        style={isSheet ? undefined : {
          maxHeight: '100%',
          boxShadow:
            'var(--zv-dialog-shadow, 0 8px 24px -8px color-mix(in srgb, var(--md-sys-color-primary) 25%, transparent))',
        }}
      >
        {isSheet ? (
          <div className="zv-sheet-drag" {...sheetDrag}>
            <div className="zv-sheet-grab" aria-hidden="true" />
            {header}
          </div>
        ) : header}
        {/* 内容超出可用高度（小屏）时出滚动条，而不是被裁掉 */}
        <div className={cn('zv-modal-body', isSheet ? 'zv-sheet-body' : 'mt-4', 'flex min-h-0 flex-1 flex-col overflow-y-auto text-sm text-[var(--md-sys-color-on-surface-variant)]')}>
          {shown.children}
        </div>
        {shown.footer && (
          <div className="zv-modal-foot mt-6 flex shrink-0 items-center justify-end gap-3">
            {shown.footer}
          </div>
        )}
      </div>
    </div>,
    container ?? autoHost ?? document.body
  )
}

export interface ConfirmModalProps extends Omit<ModalProps, 'footer'> {
  okText?: string
  cancelText?: string
  onOk?: () => void
  onCancel?: () => void
  confirmLoading?: boolean
  /** 删除等不能撤销的操作：确认按钮用红色 */
  danger?: boolean
}

export function ConfirmModal({
  okText = '确认',
  cancelText = '取消',
  onOk,
  onCancel,
  confirmLoading,
  danger = false,
  ...modalProps
}: ConfirmModalProps) {
  return (
    <Modal
      {...modalProps}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={onCancel ?? modalProps.onClose}
            disabled={confirmLoading}
          >
            {cancelText}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={onOk}
            loading={confirmLoading}
            disabled={confirmLoading}
          >
            {okText}
          </Button>
        </>
      }
    />
  )
}
