/** 软键盘弹出时两端的网页可视高度都会变矮。同一宽度下比见过的最大高度矮得多，且正在输入，才算键盘弹出。 */
export const KEYBOARD_MIN_HEIGHT = 140

export function isKeyboardOpen(height: number, tallest: number, editing: boolean): boolean {
  return editing && tallest - height > KEYBOARD_MIN_HEIGHT
}

const EDITABLE = 'input:not([type="checkbox"]):not([type="range"]):not([type="file"]), textarea, [contenteditable="true"]'

/** 键盘弹出期间在 <html> 上写 data-keyboard="1"，底栏据此隐藏。 */
export function watchKeyboard(): () => void {
  const root = document.documentElement, viewport = window.visualViewport
  let width = 0, tallest = 0
  const update = () => {
    const height = viewport?.height ?? window.innerHeight
    if (window.innerWidth !== width) { width = window.innerWidth; tallest = 0 } // 旋转或分屏后重新计算
    tallest = Math.max(tallest, height)
    const open = isKeyboardOpen(height, tallest, Boolean(document.activeElement?.matches(EDITABLE)))
    if (open === (root.dataset.keyboard === '1')) return
    if (open) root.dataset.keyboard = '1'
    else delete root.dataset.keyboard
    if (open) requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: 'nearest' }))
  }
  const target = viewport ?? window
  target.addEventListener('resize', update)
  window.addEventListener('focusin', update)
  update()
  return () => {
    target.removeEventListener('resize', update)
    window.removeEventListener('focusin', update)
    delete root.dataset.keyboard
  }
}
