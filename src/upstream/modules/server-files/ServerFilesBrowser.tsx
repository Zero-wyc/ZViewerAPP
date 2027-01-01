import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileSheet } from '../../../mobile/miuix/media/FileSheet'
import { toggled, toggledAll, type FileItem } from '../../../mobile/miuix/media/selection'
import { Card, PickRow } from '../../../mobile/miuix/ui'
import {
  browseServerFiles,
  listServerRoots,
  extractRootKey,
} from './serverFilesApi'
import type { ServerFileEntry, ServerFileRoot } from './types'

interface ServerFilesBrowserProps {
  open: boolean
  onClose: () => void
  /** 确认添加所选文件（单选模式为单个路径，多选模式为批量路径） */
  onConfirm: (paths: string[]) => void
}

/** 解析前缀式路径（uploads:/a/b 或 custom:3:/a/b），非法路径返回 null */
function splitPrefixedPath(
  path: string
): { rootKey: string; rel: string } | null {
  const match = path.match(/^(uploads|custom:\d+):(.*)$/)
  if (!match) return null
  return { rootKey: match[1], rel: match[2].replace(/^\/+/, '') }
}

export default function ServerFilesBrowser({
  open,
  onClose,
  onConfirm,
}: ServerFilesBrowserProps) {
  const [currentPath, setCurrentPath] = useState<string>('uploads:/')
  const [entries, setEntries] = useState<ServerFileEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<ReadonlyMap<string, FileItem>>(new Map())
  // 根目录列表（本地浏览特有：uploads / custom:N）
  const [roots, setRoots] = useState<ServerFileRoot[]>([])
  const request = useRef(0)
  const target = useRef('uploads:/')

  const currentRootKey = extractRootKey(currentPath)

  const load = useCallback(async (path: string) => {
    const seq = ++request.current
    target.current = path
    setLoading(true)
    setError('')
    try {
      const data = await browseServerFiles(path)
      if (seq !== request.current) return
      setEntries(data.entries)
      setCurrentPath(data.currentPath)
    } catch (err) {
      if (seq !== request.current) return
      setError(err instanceof Error ? err.message : '加载失败')
    } finally {
      if (seq === request.current) setLoading(false)
    }
  }, [])

  const loadRoots = useCallback(async () => {
    try {
      setRoots(await listServerRoots())
    } catch {
      // 静默失败，根目录加载错误不影响浏览
    }
  }, [])

  // React Compiler 严格规则误报：弹层打开时重置浏览状态并加载根目录。
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (open) {
      setCurrentPath('uploads:/')
      setEntries([])
      setSelected(new Map())
      void loadRoots()
      void load('uploads:/')
    }
    return () => { ++request.current }
  }, [open, load, loadRoots])
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleSwitchRoot = (key: string) => {
    if (key === currentRootKey || !roots.find((root) => root.key === key)?.exists) return
    setSelected(new Map())
    void load(`${key}:/`)
  }

  const crumbs = useMemo(() => {
    const parts = splitPrefixedPath(currentPath)
    if (!parts) return [{ name: '根目录', path: 'uploads:/' }]
    const items = [{ name: '根目录', path: `${parts.rootKey}:/` }]
    let acc = ''
    for (const seg of parts.rel.split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${seg}` : seg
      items.push({ name: seg, path: `${parts.rootKey}:/${acc}` })
    }
    return items
  }, [currentPath])

  return (
    <FileSheet
      open={open}
      title="服务器文件"
      head={roots.length > 1 && (
        <Card>
          <PickRow
            title="根目录"
            value={currentRootKey ?? ''}
            options={roots.map((root) => ({
              value: root.key,
              label: root.name,
              sub: !root.exists ? '目录不存在' : root.readonly ? '只读' : undefined,
              disabled: !root.exists,
            }))}
            onPick={handleSwitchRoot}
          />
        </Card>
      )}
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
