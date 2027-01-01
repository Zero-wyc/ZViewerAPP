/**
 * 未登录提示卡（NCM 需登录的页面共用：每日推荐 / 私人漫游 / 我的音乐 / 云盘）。
 *
 * Hydrogen 登录门范式：居中图标 + 提示文案 + 扫码登录按钮
 * （按钮经 store.loginModalOpen 打开 MusicAppShell 的共享登录弹窗）。
 */
import { UserRound } from 'lucide-react'
import { useMusicStore } from '../store'

export function MusicLoginGate({ hint }: { hint?: string }) {
  const setLoginModalOpen = useMusicStore((s) => s.setLoginModalOpen)
  return (
    <div className="music-login-card flex flex-col items-center justify-center gap-3 py-24">
      <div
        className="flex h-14 w-14 items-center justify-center rounded-full"
        style={{
          backgroundColor:
            'color-mix(in srgb, var(--md-sys-color-on-surface) 6%, transparent)',
        }}
      >
        <UserRound
          className="h-7 w-7 opacity-50"
          style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
        />
      </div>
      <span className="text-base font-medium text-[var(--md-sys-color-on-surface)]">
        请先登录网易云音乐
      </span>
      {hint && (
        <span className="text-sm text-[var(--md-sys-color-on-surface-variant)]">
          {hint}
        </span>
      )}
      <button
        type="button"
        className="music-login-action mt-1 px-4 py-1.5 text-sm font-medium transition-opacity hover:opacity-80"
        onClick={() => setLoginModalOpen(true)}
      >
        扫码登录
      </button>
    </div>
  )
}

/** 页面标题：标题加一行说明，右侧可以放按钮 */
export function PageBlockHeader({
  title,
  note,
  children,
}: {
  title: string
  note?: string
  children?: React.ReactNode
}) {
  return (
    <div className="music-page-title">
      <div className="min-w-0 flex-1">
        <h2>{title}</h2>
        {note && <p>{note}</p>}
      </div>
      {children}
    </div>
  )
}
