import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Icon } from '../ui'

export interface Crumb { name: string; path: string | undefined }

/** 当前位置。放不下时横向滚动，始终露出最后一级；右边放显示方式按钮。 */
export function Crumbs({ items, disabled, onPick, children }: { items: Crumb[]; disabled?: boolean; onPick: (index: number) => void; children?: ReactNode }) {
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => { if (nav.current) nav.current.scrollLeft = nav.current.scrollWidth }, [items])
  return <div className="md-crumbs">
    <nav ref={nav} aria-label="当前位置">
      {items.map((item, index) => <span key={`${index}:${item.path ?? ''}`}>
        {index > 0 && <Icon name="chevron_right" />}
        <button type="button" disabled={disabled} aria-current={index === items.length - 1 ? 'location' : undefined} onClick={() => onPick(index)}>{item.name}</button>
      </span>)}
    </nav>
    {children}
  </div>
}
