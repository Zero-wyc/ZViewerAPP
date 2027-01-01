import type { ReactNode } from 'react'
import { Icon, PillBtn, Spinner } from '../ui'
import type { IconName } from '../icons'

/** 列表区的三种占位：加载中、空、出错。各片源共用，样子一致。 */
export function Loading({ children = '正在加载' }: { children?: ReactNode }) {
  return <div className="mx-empty md-state" role="status"><Spinner /><p>{children}</p></div>
}

export function Empty({ icon = 'search', children, sub, action, onAction }: {
  icon?: IconName; children: ReactNode; sub?: ReactNode; action?: string; onAction?: () => void
}) {
  return <div className="mx-empty md-state"><Icon name={icon} /><p>{children}</p>{sub && <small>{sub}</small>}{action && <PillBtn primary onClick={onAction}>{action}</PillBtn>}</div>
}

export function Failed({ children, onRetry, retry = '重试' }: { children: ReactNode; onRetry?: () => void; retry?: string }) {
  return <div className="mx-empty md-state" role="alert"><Icon name="error_f" className="mx-st-bad" /><p>{children}</p>{onRetry && <PillBtn onClick={onRetry}>{retry}</PillBtn>}</div>
}
