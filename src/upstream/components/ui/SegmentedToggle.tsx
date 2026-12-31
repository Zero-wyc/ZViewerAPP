import { cn } from '@/lib/utils'
import { Seg } from '../../../mobile/miuix/ui'

export interface SegmentedToggleOption {
  value: string
  label: string
}

export interface SegmentedToggleProps {
  options: SegmentedToggleOption[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
}

/** 分段切换：各段等宽，滑块由 CSS 定位，隐藏时挂载也不会量错宽度。 */
export function SegmentedToggle({
  options,
  value,
  onChange,
  disabled = false,
  className,
}: SegmentedToggleProps) {
  return (
    <div className={cn('zv-segbox', className)}>
      <Seg
        label="切换"
        value={value}
        options={options}
        disabled={disabled}
        onChange={(next) => {
          if (next !== value) onChange(next)
        }}
      />
    </div>
  )
}
