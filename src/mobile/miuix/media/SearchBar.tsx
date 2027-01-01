import type { ReactNode } from 'react'
import { Icon, PillBtn, Spinner } from '../ui'

/** 各片源共用的搜索栏。键盘的搜索键和右边的按钮都能提交。 */
export function SearchBar({ value, onChange, onSearch, onClear, placeholder, action = '搜索', icon = 'search', busy = false, disabled = false, locked = false }: {
  value: string
  onChange: (value: string) => void
  onSearch: () => void
  /** 清空之外还要做的事，如退出搜索结果 */
  onClear?: () => void
  placeholder: string
  action?: ReactNode
  icon?: 'search' | 'link'
  busy?: boolean
  /** 不能提交 */
  disabled?: boolean
  /** 连输入也不行 */
  locked?: boolean
}) {
  return <form className="rm-toolbar md-search" role="search" onSubmit={event => { event.preventDefault(); if (!disabled && !busy && !locked) onSearch() }}>
    <div className="mx-field mx-search">
      <Icon name={icon} />
      <input type={icon === 'link' ? 'text' : 'search'} value={value} aria-label={placeholder} placeholder={placeholder} disabled={locked}
        enterKeyHint={icon === 'link' ? 'go' : 'search'} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={event => onChange(event.target.value)} />
      {value && !locked && <button type="button" className="md-clear" aria-label="清空" onClick={() => { onChange(''); onClear?.() }}><Icon name="close" /></button>}
    </div>
    <PillBtn primary type="submit" disabled={disabled || busy || locked}>{busy ? <Spinner /> : action}</PillBtn>
  </form>
}
