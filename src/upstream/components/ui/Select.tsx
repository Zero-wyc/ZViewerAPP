import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Popup, type PopupItem } from '../../../mobile/miuix/layers'
import { Icon } from '../../../mobile/miuix/ui'

export interface SelectOption {
  label: string
  value: string | number
}

export interface SelectProps {
  label?: string
  error?: string
  options: SelectOption[]
  onChange?: (value: string) => void
  /** 当前选中值 */
  value?: string | number
  /** 占位文本 */
  placeholder?: string
  /** 是否禁用 */
  disabled?: boolean
  /** 尺寸：md 默认，sm 紧凑（用于视频控制栏等空间受限场景） */
  size?: 'sm' | 'md'
  /** 展开菜单按选项内容增宽，并限制在视口内；默认与触发器等宽。 */
  menuWidth?: 'trigger' | 'content'
  /** Opt in for episode names; ordinary menus retain their compact layout. */
  wrapLabels?: boolean
  className?: string
  /** 透传到 trigger 按钮上的 ARIA 属性 */
  'aria-label'?: string
}

/**
 * 选择框。菜单用客户端的弹层底座（miuix Popup）：定位、安全区、返回键、Esc、
 * 压在视频上时的纯色档都由底座处理，这里只负责触发按钮。
 */
export const Select = forwardRef<HTMLButtonElement, SelectProps>(
  (
    {
      label,
      error,
      options,
      onChange,
      value,
      placeholder = '请选择',
      disabled = false,
      size = 'md',
      menuWidth = 'trigger',
      wrapLabels = false,
      className,
      ...rest
    },
    ref
  ) => {
    const [open, setOpen] = useState(false)
    const triggerRef = useRef<HTMLButtonElement>(null)
    useImperativeHandle(ref, () => triggerRef.current!, [])

    const selected = useMemo(
      () => options.find((opt) => String(opt.value) === String(value)),
      [options, value]
    )
    const items: PopupItem[] = options.map((opt) => ({
      key: String(opt.value),
      title: opt.label,
      checked: opt === selected,
      disabled: (opt as { disabled?: boolean }).disabled === true,
      onSelect: () => onChange?.(String(opt.value)),
    }))

    return (
      <div className={cn('w-full text-left', className)}>
        {label && (
          <label className="zv-label mb-1.5 block text-sm font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {label}
          </label>
        )}
        <button
          ref={triggerRef}
          type="button"
          data-zv-input={size}
          disabled={disabled}
          onClick={() => setOpen(true)}
          className={cn(
            'flex w-full items-center justify-between gap-2 rounded-[var(--md-sys-shape-corner)] border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60',
            size === 'sm' ? 'px-2 py-1 text-xs' : 'px-3 py-2 text-sm',
            error && 'border-[var(--md-sys-color-error)]'
          )}
          aria-label={rest['aria-label'] ?? label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-invalid={error ? true : undefined}
        >
          <span
            data-placeholder={selected ? undefined : ''}
            className={cn(
              'min-w-0 flex-1 text-left',
              wrapLabels ? 'whitespace-normal [overflow-wrap:anywhere]' : 'truncate'
            )}
          >
            {selected?.label ?? placeholder}
          </span>
          <Icon name="unfold_more" className="zv-select-mark" />
        </button>
        {error && (
          <p className="mt-1 text-xs text-[var(--md-sys-color-error)]">
            {error}
          </p>
        )}
        <Popup
          open={open}
          anchor={triggerRef}
          items={items}
          fit={menuWidth === 'content' || wrapLabels ? 'content' : 'field'}
          onClose={() => setOpen(false)}
        />
      </div>
    )
  }
)

Select.displayName = 'Select'
