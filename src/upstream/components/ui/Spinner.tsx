import { cn } from '@/lib/utils'

export interface SpinnerProps extends React.HTMLAttributes<HTMLDivElement> {
  tip?: string
  size?: number
}

export function Spinner({ tip, size = 24, className }: SpinnerProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center gap-2 text-[var(--md-sys-color-primary)]',
        className
      )}
    >
      <i className="mx-spin" style={{ '--sp': `${size}px` } as React.CSSProperties} aria-hidden="true" />
      {tip && (
        <span className="text-sm text-[var(--md-sys-color-on-surface-variant)] zen-text-reveal">
          {tip}
        </span>
      )}
    </div>
  )
}
