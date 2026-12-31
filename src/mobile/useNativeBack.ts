import { useEffect, useRef } from 'react'
import { appLifecycle } from '../platform/lifecycle'
import { consumeOverlayBack } from '@/components/ui/overlayBack'

export function useNativeBack(handler: () => void, intercept: boolean) {
  const latest = useRef({ handler, intercept })
  latest.current = { handler, intercept }

  useEffect(() => {
    let disposed = false
    let remove = () => {}
    void appLifecycle.addBackListener(() => {
      if (consumeOverlayBack()) return
      if (document.querySelector('[data-mobile-appearance]')) {
        window.dispatchEvent(new Event('mobile-appearance-close'))
        return
      }
      if (document.fullscreenElement) {
        void document.exitFullscreen()
      } else if (latest.current.intercept) {
        latest.current.handler()
      } else {
        void appLifecycle.minimize()
      }
    }).then(unsubscribe => {
      if (disposed) unsubscribe()
      else remove = unsubscribe
    })
    return () => {
      disposed = true
      remove()
    }
  }, [])
}
