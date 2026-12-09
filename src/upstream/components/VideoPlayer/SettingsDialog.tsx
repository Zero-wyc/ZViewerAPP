import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import { lockBodyScroll } from '@/components/ui/bodyScrollLock'
import { registerOverlayBack } from '@/components/ui/overlayBack'

interface SettingsDialogProps {
  title: string
  onBack?: () => void
  onClose: () => void
  children: ReactNode
}

/** Top-layer dialog also stays above the video controls in native fullscreen. */
export function SettingsDialog({ title, onBack, onClose, children }: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const backRef = useRef(onBack ?? onClose)
  backRef.current = onBack ?? onClose

  useEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    const unlock = lockBodyScroll()
    const unregisterBack = registerOverlayBack(() => backRef.current())
    const updateViewport = () => {
      const viewport = window.visualViewport
      dialog.style.height = `${viewport?.height ?? window.innerHeight}px`
      dialog.style.top = `${viewport?.offsetTop ?? 0}px`
    }
    updateViewport()
    window.addEventListener('resize', updateViewport)
    window.visualViewport?.addEventListener('resize', updateViewport)
    window.visualViewport?.addEventListener('scroll', updateViewport)
    return () => {
      window.removeEventListener('resize', updateViewport)
      window.visualViewport?.removeEventListener('resize', updateViewport)
      window.visualViewport?.removeEventListener('scroll', updateViewport)
      unregisterBack()
      dialog.close()
      unlock()
    }
  }, [])

  useEffect(() => {
    bodyRef.current?.scrollTo(0, 0)
    headingRef.current?.focus({ preventScroll: true })
  }, [title])

  return (
    <dialog
      ref={dialogRef}
      className="player-settings-dialog"
      data-player-settings
      data-portal-menu
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        backRef.current()
      }}
      onClick={(event) => event.stopPropagation()}
      // Player shortcuts must not seek or exit fullscreen while editing settings.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <section className="player-settings-dialog-card">
        <header className="player-settings-dialog-header">
          {onBack && (
            <button type="button" onClick={onBack} aria-label="返回上一级设置">
              <ArrowLeft size={20} />
            </button>
          )}
          <h2 ref={headingRef} tabIndex={-1}>{title}</h2>
          <button type="button" onClick={onClose} aria-label="关闭播放设置">
            <X size={20} />
          </button>
        </header>
        <div ref={bodyRef} className="player-settings-dialog-body">{children}</div>
      </section>
    </dialog>
  )
}
