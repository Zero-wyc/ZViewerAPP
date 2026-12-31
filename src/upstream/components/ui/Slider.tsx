import { forwardRef, useCallback } from 'react'
import { cn } from '@/lib/utils'

export interface SliderProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type' | 'onChange' | 'value' | 'size'
> {
  label?: string
  value?: number
  min?: number
  max?: number
  step?: number
  showValue?: boolean
  valueFormatter?: (value: number) => string
  onChange?: (value: number) => void
  size?: 'sm' | 'md'
}

export const Slider = forwardRef<HTMLInputElement, SliderProps>(
  (
    {
      label,
      value = 0,
      min = 0,
      max = 100,
      step = 1,
      showValue = true,
      valueFormatter,
      onChange,
      className,
      disabled,
      size = 'md',
      ...props
    },
    ref
  ) => {
    const clamped = Math.min(max, Math.max(min, value))
    const filled = max > min ? (clamped - min) / (max - min) : 0

    const format = useCallback(
      (v: number) => {
        if (valueFormatter) return valueFormatter(v)
        return String(v)
      },
      [valueFormatter]
    )

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      onChange?.(Number(e.target.value))
    }

    const isSm = size === 'sm'

    return (
      <div className={cn('zv-slider w-full text-left', className)}>
        {(label || showValue) && (
          <div
            className={cn(
              'mb-1.5 flex items-center justify-between gap-2 text-[var(--md-sys-color-on-surface-variant)]',
              isSm ? 'text-xs' : 'text-sm'
            )}
          >
            {label && <span>{label}</span>}
            {showValue && <span className="tabular-nums">{format(clamped)}</span>}
          </div>
        )}
        <div className="mx-slider w-full" data-off={disabled ? '1' : undefined}>
          <i style={{ '--p': filled } as React.CSSProperties} aria-hidden="true" />
          <input
            ref={ref}
            type="range"
            min={min}
            max={max}
            step={step}
            value={clamped}
            disabled={disabled}
            onChange={handleChange}
            {...props}
          />
        </div>
      </div>
    )
  }
)

Slider.displayName = 'Slider'
