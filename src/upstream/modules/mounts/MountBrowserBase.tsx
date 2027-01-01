import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileSheet } from '../../../mobile/miuix/media/FileSheet'
import { toggled, toggledAll, type FileItem } from '../../../mobile/miuix/media/selection'
import type { Crumb } from '../../../mobile/miuix/media/Crumbs'

export interface DirectoryEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size?: number
  lastModified?: string
}

interface MountBrowserBaseProps<T extends DirectoryEntry> {
  title: string
  mountId: number | null
  open: boolean
  onClose: () => void
  /** 不传时只能浏览，不能选择（管理挂载里的“浏览”） */
  onConfirm?: (paths: string[]) => void
  browse: (mountId: number, path?: string) => Promise<T[]>
}

/** WebDAV、OpenList、FTP 共用的目录浏览。 */
export default function MountBrowserBase<T extends DirectoryEntry>({
  title,
  mountId,
  open,
  onClose,
  onConfirm,
  browse,
}: MountBrowserBaseProps<T>) {
  const [currentPath, setCurrentPath] = useState<string | undefined>(undefined)
  const [entries, setEntries] = useState<T[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<ReadonlyMap<string, FileItem>>(new Map())
  const request = useRef(0)
  /** 最近一次要打开的目录；失败后重试的是它，不是原来的目录 */
  const target = useRef<string | undefined>(undefined)

  const load = useCallback(
    async (path?: string) => {
      if (mountId === null) return
      const seq = ++request.current
      target.current = path
      setLoading(true)
      setError('')
      try {
        const data = await browse(mountId, path)
        if (seq !== request.current) return
        setEntries(data)
        setCurrentPath(path)
      } catch (err) {
        if (seq !== request.current) return
        setError(err instanceof Error ? err.message : '加载失败')
      } finally {
        if (seq === request.current) setLoading(false)
      }
    },
    [mountId, browse]
  )

  // React Compiler 严格规则误报：弹层打开时重置浏览状态并加载目录。
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (open && mountId !== null) {
      setCurrentPath(undefined)
      setEntries([])
      setSelected(new Map())
      void load()
    }
    return () => { ++request.current }
  }, [open, mountId, load])
  /* eslint-enable react-hooks/set-state-in-effect */

  const crumbs = useMemo<Crumb[]>(() => {
    const items: Crumb[] = [{ name: '根目录', path: undefined }]
    let acc = ''
    for (const part of (currentPath ?? '').replace(/\/$/, '').split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part
      items.push({ name: part, path: acc })
    }
    return items
  }, [currentPath])

  return (
    <FileSheet
      open={open}
      title={title}
      crumbs={crumbs}
      entries={entries}
      selected={selected}
      loading={loading}
      error={error}
      onCrumb={(index) => void load(crumbs[index].path)}
      onOpen={(path) => void load(path)}
      onToggle={(entry) => setSelected((current) => toggled(current, entry))}
      onToggleAll={(files) => setSelected((current) => toggledAll(current, files))}
      onRetry={() => void load(target.current)}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}
