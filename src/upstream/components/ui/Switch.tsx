import { cn } from '@/lib/utils'

export interface SwitchProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type'
> {
  label?: string
}

export function Switch({ label, className, checked, ...props }: SwitchProps) {
  return (
    <label
      data-off={props.disabled ? '1' : undefined}
      className={cn('zv-switch inline-flex cursor-pointer items-center gap-2', className)}
    >
      <div className="relative shrink-0">
        <input
          type="checkbox"
          className="sr-only"
          checked={checked}
          {...props}
        />
        <i className="mx-switch block" aria-hidden="true" />
      </div>
      {label && (
        <span className="text-sm text-[var(--md-sys-color-on-surface-variant)]">
          {label}
        </span>
      )}
    </label>
  )
}

Switch.displayName = 'Switch'
