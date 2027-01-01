import { useEffect, useRef } from 'react'
import { registerOverlayBack } from '@/components/ui/overlayBack'

/** 弹层打开期间登记到统一的返回栈：系统返回键先关最上面一层，而不是直接弹“离开房间”。 */
export function useOverlayBack(open: boolean, onBack: () => void) {
  const latest = useRef(onBack)
  latest.current = onBack
  useEffect(() => {
    if (!open) return
    return registerOverlayBack(() => latest.current())
  }, [open])
}
