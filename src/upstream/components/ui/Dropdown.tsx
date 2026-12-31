import { Select } from './Select'

export interface DropdownOption {
  label: string
  value: string | number
  /** 禁用该项：不可选择，显示为灰色 */
  disabled?: boolean
}

export interface DropdownProps {
  label?: string
  error?: string
  options: DropdownOption[]
  value?: string | number
  placeholder?: string
  disabled?: boolean
  className?: string
  onChange?: (value: string) => void
}

/** 与 Select 外观和行为相同，多了可单独禁用的选项。 */
export function Dropdown(props: DropdownProps) {
  return <Select {...props} />
}
