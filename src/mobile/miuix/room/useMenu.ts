import { useRef, useState } from 'react'

/** 下拉菜单的开关和锚点：点哪个按钮就贴着哪个按钮打开。 */
export function useMenu() {
  const anchor = useRef<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
  return {
    anchor, open,
    show: (event: { currentTarget: HTMLElement }) => { anchor.current = event.currentTarget; setOpen(true) },
    hide: () => setOpen(false),
  }
}
