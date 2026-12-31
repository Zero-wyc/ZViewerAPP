import { useCallback, useEffect, useRef, useState } from 'react'
import { getRuntimePlatform } from '../../platform/runtime'
import { installedAppVersion, openReleaseLink } from '../../platform/appUpdates'
import { checkAppUpdate, RELEASES_URL, type AppUpdate, type UpdatePlatform } from '../appUpdates'

let automaticChecked = false

/** 版本检查。启动时自动检查一次，只有发现新版本才打开弹层。 */
export function useAppUpdate() {
  const [open, setOpen] = useState(false)
  const [update, setUpdate] = useState<AppUpdate | null>(null)
  const [info, setInfo] = useState<{ version: string; build: string } | null>(null)
  const [checking, setChecking] = useState(false)
  const [message, setMessage] = useState('')
  const [visitError, setVisitError] = useState('')
  const operation = useRef<AbortController | null>(null)
  const platform = getRuntimePlatform(), supported = platform === 'android' || platform === 'harmony'
  const check = useCallback(async (automatic: boolean) => {
    operation.current?.abort()
    const controller = new AbortController()
    operation.current = controller
    const timeout = setTimeout(() => controller.abort(), 15000)
    setChecking(true)
    setMessage('')
    try {
      const current = await installedAppVersion()
      if (controller.signal.aborted) return
      setInfo(current)
      if (!supported) { setMessage('请在安卓或鸿蒙应用中检查更新'); return }
      const latest = await checkAppUpdate(platform as UpdatePlatform, current.version, controller.signal)
      if (controller.signal.aborted) return
      setUpdate(latest)
      setMessage(latest ? `发现新版本 V${latest.version}` : '当前已是最新版本')
      if (latest) setOpen(true)
    } catch (error) {
      if (operation.current === controller && !automatic) setMessage(controller.signal.aborted ? '检查超时，请检查网络后重试' : error instanceof Error ? error.message : '检查失败，请稍后重试')
    } finally {
      clearTimeout(timeout)
      if (automatic && !controller.signal.aborted) automaticChecked = true
      if (operation.current === controller) { operation.current = null; setChecking(false) }
    }
  }, [platform, supported])
  useEffect(() => {
    if (!automaticChecked) void check(true)
    else void installedAppVersion().then(setInfo).catch(() => {})
    return () => operation.current?.abort()
  }, [check])
  const visit = async (url: string) => {
    setVisitError('')
    try { await openReleaseLink(url) } catch (error) { setVisitError(error instanceof Error && error.message ? error.message : '无法打开浏览器') }
  }
  const show = (value: boolean) => { setVisitError(''); setOpen(value) }
  return { open, setOpen: show, update, info, checking, message, visitError, platform, check, visit, releasesUrl: update?.releaseUrl || RELEASES_URL }
}
export type AppUpdateState = ReturnType<typeof useAppUpdate>
