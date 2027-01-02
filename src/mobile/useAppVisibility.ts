import { useEffect, useState } from 'react'
import { appLifecycle } from '../platform/lifecycle'

/** Native playback WebViews can stay active while their application is hidden. */
export function useAppVisibility(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    let disposed = false
    let removeNative: (() => void) | undefined
    let nativeVisible: boolean | undefined
    const update = () => setVisible(nativeVisible ?? !document.hidden)
    const nativeVisibility = (event: Event) => {
      const active = (event as CustomEvent<{ active?: boolean }>).detail?.active
      if (typeof active === 'boolean') { nativeVisible = active; update() }
    }
    document.addEventListener('visibilitychange', update)
    window.addEventListener('zviewer:app-visibility', nativeVisibility)
    void appLifecycle.addAppStateListener((isActive) => {
      if (!disposed) { nativeVisible = isActive; update() }
    }).then(remove => {
      if (disposed) remove()
      else removeNative = remove
    }).catch(() => {})
    void appLifecycle.getActiveState().then((isActive) => {
      if (!disposed && typeof isActive === 'boolean' && nativeVisible === undefined) {
        nativeVisible = isActive
        update()
      }
    }).catch(() => {})
    return () => {
      disposed = true
      removeNative?.()
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('zviewer:app-visibility', nativeVisibility)
    }
  }, [])
  return visible
}
