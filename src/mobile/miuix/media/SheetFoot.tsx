import type { ReactNode } from 'react'

/** 弹层底部的固定按钮区，上面可以有一行状态文字。 */
export function SheetFoot({ status, children }: { status?: ReactNode; children: ReactNode }) {
  return <footer className="md-foot">{status && <p role="status">{status}</p>}<div>{children}</div></footer>
}
