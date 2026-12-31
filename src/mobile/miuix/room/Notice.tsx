import type { ReactNode } from 'react'
import { PillBtn } from '../ui'

/** 提示区里的一行：左边文字，右边操作。 */
export function Notice({ pre, end, children, timeout }: { pre?: ReactNode; end?: ReactNode; children: ReactNode; timeout?: number }) {
  return <div className="rm-note" role="status">
    {pre}<span className="rm-note-t">{children}</span>{end}
    {Boolean(timeout) && <i className="rm-note-time" style={{ animationDuration: `${timeout}ms` }} aria-hidden="true" />}
  </div>
}

export function YesNo({ yes = '同意', no = '拒绝', yesLabel, noLabel, disabled, onAnswer }: {
  yes?: string; no?: string; yesLabel?: string; noLabel?: string; disabled?: boolean; onAnswer: (accepted: boolean) => void
}) {
  return <>
    <PillBtn aria-label={noLabel} disabled={disabled} onClick={() => onAnswer(false)}>{no}</PillBtn>
    <PillBtn primary aria-label={yesLabel} disabled={disabled} onClick={() => onAnswer(true)}>{yes}</PillBtn>
  </>
}
