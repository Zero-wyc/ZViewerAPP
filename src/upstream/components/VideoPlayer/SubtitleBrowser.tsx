import { readSubtitleLoadResponse } from './subtitleResponse'
/**
 * 字幕目录浏览器组件。
 *
 * 播放设置里的下一级页面，列出当前影片所在目录的文件列表。
 * 支持目录导航（进入子目录 / 返回上级），点击字幕文件即加载。
 *
 * 内部调用：
 *   GET /api/subtitles/browse?movieId=&path=  列出目录
 *   GET /api/subtitles/load?movieId=&path=    读取字幕内容
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Card, Icon, Row, SmallTitle, Spinner } from '../../../mobile/miuix/ui'
import { apiFetch } from '@/lib/api'

interface BrowseEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  isSubtitle: boolean
  size?: number
}

interface BrowseResponse {
  success: boolean
  entries?: BrowseEntry[]
  currentPath?: string
  parentPath?: string | null
  message?: string
}


interface SubtitleBrowserProps {
  movieId: number
  onSelect: (content: string, filename: string, format: string) => void
}

export function SubtitleBrowser({ movieId, onSelect }: SubtitleBrowserProps) {
  const [entries, setEntries] = useState<BrowseEntry[]>([])
  const [currentPath, setCurrentPath] = useState<string>('')
  const [parentPath, setParentPath] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingFile, setLoadingFile] = useState<string | null>(null)
  const [error, setError] = useState('')
  const directoryRequest = useRef(0)

  const fetchDir = useCallback(
    async (dirPath?: string) => {
      const requestId = ++directoryRequest.current
      setLoading(true)
      setError('')
      try {
        const params = new URLSearchParams({ movieId: String(movieId) })
        if (dirPath) params.set('path', dirPath)
        const res = await apiFetch(`/api/subtitles/browse?${params}`)
        const data = (await res.json()) as BrowseResponse
        if (requestId !== directoryRequest.current) return
        if (!res.ok || !data.success) {
          setError(data.message || '浏览目录失败')
          setEntries([])
          return
        }
        setEntries(data.entries || [])
        setCurrentPath(data.currentPath || '')
        setParentPath(data.parentPath ?? null)
      } catch (err) {
        if (requestId !== directoryRequest.current) return
        setError(err instanceof Error ? err.message : '网络错误')
        setEntries([])
      } finally {
        if (requestId === directoryRequest.current) setLoading(false)
      }
    },
    [movieId]
  )

  // 首次挂载时加载影片所在目录
  useEffect(() => {
    void fetchDir()
  }, [fetchDir])

  const handleEntryClick = useCallback(
    async (entry: BrowseEntry) => {
      if (loading || loadingFile) return
      if (entry.type === 'directory') {
        void fetchDir(entry.path)
        return
      }
      if (!entry.isSubtitle) return
      setLoadingFile(entry.path)
      setError('')
      try {
        const params = new URLSearchParams({
          movieId: String(movieId),
          path: entry.path,
        })
        const res = await apiFetch(`/api/subtitles/load?${params}`)
        const data = await readSubtitleLoadResponse(res)
        onSelect(
          data.content,
          data.filename || entry.name,
          data.format || 'srt'
        )
      } catch (err) {
        setError(err instanceof Error ? err.message : '网络错误')
      } finally {
        setLoadingFile(null)
      }
    },
    [movieId, onSelect, loadingFile, fetchDir]
  )

  const handleBack = useCallback(() => {
    if (parentPath) void fetchDir(parentPath)
  }, [parentPath, fetchDir])

  // 显示当前路径的简短形式（仅最后一级目录名）
  const shortPath = (() => {
    if (!currentPath) return ''
    const parts = currentPath.replace(/\\/g, '/').split('/').filter(Boolean)
    if (parts.length === 0) return '/'
    return parts[parts.length - 1]
  })()

  return (
    <>
      <SmallTitle>{shortPath || '根目录'}</SmallTitle>
      {(parentPath || loadingFile || loading) && (
        <Card>
          <Row title="返回上一级目录" pre={<Icon name="arrow_back" />} end={loading ? <Spinner /> : undefined} disabled={!parentPath || loading} onClick={handleBack} />
        </Card>
      )}
      {error && <Card><Row role="alert" pre={<Icon name="error_f" className="mx-st-bad" />} title={error} /></Card>}
      {!loading && !error && entries.length === 0 && <div className="mx-empty">目录为空</div>}
      {entries.length > 0 && (
        <Card>
          {entries.map((entry) => (
            <Row
              key={entry.path}
              title={entry.name}
              pre={<Icon name={entry.type === 'directory' ? 'folder_f' : 'subtitles_f'} className={entry.isSubtitle ? 'mx-st-ok' : undefined} />}
              end={loadingFile === entry.path ? <Spinner /> : undefined}
              arrow={entry.type === 'directory'}
              disabled={loading || !(entry.type === 'directory' || entry.isSubtitle) || loadingFile === entry.path}
              onClick={() => void handleEntryClick(entry)}
            />
          ))}
        </Card>
      )}
    </>
  )
}
