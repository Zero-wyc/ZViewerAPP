import { useCallback, useEffect, useRef, useState } from 'react'
import { getRuntimePlatform, isNativeRuntime } from '../../platform/runtime'
import { useAppVisibility } from '../useAppVisibility'
import { installedAppVersion, openReleaseLink } from '../../platform/appUpdates'
import { checkAppUpdate, RELEASES_URL, type AppUpdate, type UpdatePlatform } from '../appUpdates'

/** 应用常驻后台时很少重新启动，所以回到前台也会检查，间隔至少这么久。 */
const AUTOMATIC_INTERVAL_MS = 12 * 60 * 60_000
/** 检查失败（多半是启动时还没有网络）后，再次自动检查前的等待时间。 */
const AUTOMATIC_RETRY_MS = 10 * 60_000
let nextAutomaticCheck = 0

/** 版本检查。启动和回到前台时自动检查，只有发现新版本才打开弹层。 */
export function useAppUpdate() {
  const [open, setOpen] = useState(false)
  const [update, setUpdate] = useState<AppUpdate | null>(null)
  const [info, setInfo] = useState<{ version: string; build: string } | null>(null)
  const [checking, setChecking] = useState(false)
  const [message, setMessage] = useState('')
  const [visitError, setVisitError] = useState('')
  const operation = useRef<AbortController | null>(null)
  const platform = getRuntimePlatform(), supported = isNativeRuntime()
  const check = useCallback(async (automatic: boolean) => {
    operation.current?.abort()
    const controller = new AbortController()
    operation.current = controller
    const timeout = setTimeout(() => controller.abort(), 15000)
    setChecking(true)
    setMessage('')
    if (automatic) nextAutomaticCheck = Date.now() + AUTOMATIC_RETRY_MS
    try {
      const current = await installedAppVersion()
      if (controller.signal.aborted) return
      setInfo(current)
      if (!supported) { setMessage('请在安卓、iOS 或鸿蒙应用中检查更新'); return }
      const latest = await checkAppUpdate(platform as UpdatePlatform, current.version, controller.signal)
      if (controller.signal.aborted) return
      nextAutomaticCheck = Date.now() + AUTOMATIC_INTERVAL_MS
      setUpdate(latest)
      setMessage(latest ? `发现新版本 V${latest.version}` : '当前已是最新版本')
      if (latest) setOpen(true)
    } catch (error) {
      if (operation.current === controller && !automatic) setMessage(controller.signal.aborted ? '检查超时，请检查网络后重试' : error instanceof Error ? error.message : '检查失败，请稍后重试')
    } finally {
      clearTimeout(timeout)
      if (operation.current === controller) { operation.current = null; setChecking(false) }
    }
  }, [platform, supported])
  const visible = useAppVisibility()
  useEffect(() => {
    if (visible && Date.now() >= nextAutomaticCheck) void check(true)
  }, [check, visible])
  useEffect(() => {
    void installedAppVersion().then(setInfo).catch(() => {})
    return () => {
      // 检查途中离开大厅（例如进入房间）时没有结果，回来后重新检查
      if (operation.current) nextAutomaticCheck = 0
      operation.current?.abort()
    }
  }, [])
  const visit = async (url: string) => {
    setVisitError('')
    try { await openReleaseLink(url) } catch (error) { setVisitError(error instanceof Error && error.message ? error.message : '无法打开浏览器') }
  }
  const show = (value: boolean) => { setVisitError(''); setOpen(value) }
  return { open, setOpen: show, update, info, checking, message, visitError, platform, check, visit, releasesUrl: update?.releaseUrl || RELEASES_URL }
}
export type AppUpdateState = ReturnType<typeof useAppUpdate>
