/**
 * 媒体库浏览（Emby、Jellyfin，以及番剧源、采集源、插件源的搜索结果和选集）。
 *
 * Emby 是媒体库型（itemId 树形），无路径概念，
 * 因此用历史栈（{name, path}）模拟"上级目录"：文件夹进入，文件选中后一起添加。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFullMediaNames, mediaNameClass } from '@/hooks/useFullMediaNames'
import { EpisodeCard, type EpisodeCoverProps } from '@/components/EpisodeCard'
import { episodeGridColumns, useEpisodeViewMode } from '@/hooks/useEpisodeViewMode'
import { Sheet } from '../../../mobile/miuix/layers'
import { Crumbs } from '../../../mobile/miuix/media/Crumbs'
import { EpisodeViewButton, NameMenu, ViewButton } from '../../../mobile/miuix/media/DisplayMenu'
import { SearchBar } from '../../../mobile/miuix/media/SearchBar'
import { SheetFoot } from '../../../mobile/miuix/media/SheetFoot'
import { Empty, Failed, Loading } from '../../../mobile/miuix/media/States'
import { Btn, Card, Icon, PillBtn, Spinner } from '../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import {
  browseEmbyMount,
  buildEmbyImageUrl,
  parseEpisodeFromFilePath,
  searchEmbyMount,
} from './embyApi'
import type { EmbyDirectoryEntry } from './types'

export interface MediaLibraryBrowserProps {
  mountId: number | null
  open: boolean
  onClose: () => void
  /**
   * 选中回调。paths 为条目 path 列表；entries 为对应完整条目信息
   * （含 embyType/imageTag 等，供剧集整卡添加等场景判断类型），可能为 undefined。
   */
  onSelectFiles?: (
    paths: string[],
    entries?: EmbyDirectoryEntry[]
  ) => void | Promise<void | string[]>
  /**
   * 一键添加整部影片（Series → 整部剧 / Season → 整季）。
   * 提供时，剧集/季条目上会渲染快捷按钮，点击直接走整卡添加流程，
   * 无需进入目录逐个勾选分集。
   */
  onQuickAddSeries?: (entry: EmbyDirectoryEntry) => void
  selectable?: boolean
  /** 浏览函数（Emby/Jellyfin 传入各自实现），默认 Emby */
  browse?: (mountId: number, path?: string) => Promise<EmbyDirectoryEntry[]>
  /** 全库搜索函数（官方 API SearchTerm 递归检索），缺省不显示搜索框 */
  search?: (mountId: number, term: string) => Promise<EmbyDirectoryEntry[]>
  /** 弹窗标题，默认「Emby 媒体库」 */
  title?: string
  /** 海报图代理的 API 前缀（Jellyfin 传 'jellyfin'），默认 'emby' */
  imageApi?: 'emby' | 'jellyfin'
  /** 搜索框上方的附加行，如选择数据源 */
  searchPrefix?: React.ReactNode
  /** 数据源读取失败的原因；mountId 为 null 且没有原因时显示加载中 */
  sourceError?: string
  onRetrySource?: () => void
  /** 正在进行的添加步骤，显示在底部按钮上方 */
  status?: string
  episodeGrid?: boolean
  /** Keep anime keywords while changing sources or browsing episodes. */
  preserveSearchTerm?: boolean
  searchOnSourceChange?: boolean
  rootLabel?: string
  searchPlaceholder?: string
  emptyText?: string
  renderPoster?: (entry: EmbyDirectoryEntry, imageProps?: EpisodeCoverProps) => React.ReactNode
  /** Adapters provide their real cover URL so unavailable covers take no space. */
  getEpisodeCover?: (entry: EmbyDirectoryEntry) => string | undefined
  disabled?: boolean
}

interface Crumb {
  name: string
  path: string | undefined
}

export default function EmbyBrowser({
  mountId,
  open,
  onClose,
  onSelectFiles,
  onQuickAddSeries,
  browse = browseEmbyMount,
  search = searchEmbyMount,
  title = 'Emby 媒体库',
  imageApi = 'emby',
  searchPrefix,
  sourceError,
  onRetrySource,
  status,
  episodeGrid = false,
  preserveSearchTerm = false,
  searchOnSourceChange = false,
  rootLabel = '媒体库',
  searchPlaceholder = '搜索电影、剧集、单集',
  emptyText = '这里还没有内容',
  renderPoster,
  getEpisodeCover,
  disabled = false,
}: MediaLibraryBrowserProps) {
  const { showFullNames } = useFullMediaNames()
  const { episodeViewMode } = useEpisodeViewMode()
  /** 面包屑历史栈：不含根（根 = 媒体库） */
  const [crumbs, setCrumbs] = useState<Crumb[]>([])
  /** 当前目录条目 */
  const [entries, setEntries] = useState<EmbyDirectoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [adding, setAdding] = useState(false)
  const busy = disabled || adding
  /** 视图模式：list = 列表，wall = 海报墙 */
  const [viewMode, setViewMode] = useState<'list' | 'wall'>(() => {
    const saved = localStorage.getItem('media-library-view-mode')
    return saved === 'wall' ? 'wall' : 'list'
  })
  // 全库搜索：非空时结果替代目录浏览（官方 API SearchTerm 递归检索）
  const [searchTerm, setSearchTerm] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<EmbyDirectoryEntry[]>([])
  const [searchView, setSearchView] = useState(false)
  /** 结果对应的关键词；输入框里的字可能已经改了 */
  const [searchedTerm, setSearchedTerm] = useState('')
  const searchRequest = useRef(0)
  const loadRequest = useRef(0)
  /** 最近一次要打开的目录；失败后重试的是它 */
  const target = useRef<Crumb[]>([])
  const searchActive = searchView

  const switchViewMode = (mode: 'list' | 'wall') => {
    setViewMode(mode)
    localStorage.setItem('media-library-view-mode', mode)
  }

  const currentPath =
    crumbs.length > 0 ? crumbs[crumbs.length - 1].path : undefined
  /** 当前展示的条目：搜索态 = 搜索结果，否则 = 当前目录 */
  const displayEntries = searchActive ? searchResults : entries
  const isEpisodeEntry = (entry: EmbyDirectoryEntry) => {
    const filename = entry.filePath?.split(/[\\/]/).pop() || ''
    // Only explicit episode markers promote mistagged media to this layout.
    // The display-name parser also accepts [2026] / bare numbers, which could
    // otherwise turn an ordinary movie library into an episode picker.
    const hasEpisodeMarker = /S\d{1,2}\s*E\d{1,3}|第\s*\d{1,4}\s*[话話集]|(?:^|[\s._\-[\]])(?:EP|E)\d{1,4}(?=$|[\s._\-\]])/i.test(filename)
    return entry.type === 'file' && (
      entry.embyType === 'Episode' || hasEpisodeMarker ||
      (episodeGrid && !!currentPath && !searchActive)
    )
  }
  // Typed or filename-recognized episodes also use the compact picker at the
  // library root and in search results; mixed folders/movies retain navigation.
  const compactEpisodes = displayEntries.length > 0
    ? displayEntries.every(isEpisodeEntry)
    : episodeGrid && !!currentPath && !searchActive

  const load = useCallback(
    async (nextCrumbs: Crumb[]) => {
      if (mountId === null) return
      const request = ++loadRequest.current
      target.current = nextCrumbs
      setSelectedPaths(new Set())
      searchRequest.current++
      setSearching(false)
      setLoading(true)
      setError('')
      try {
        const path =
          nextCrumbs.length > 0
            ? nextCrumbs[nextCrumbs.length - 1].path
            : undefined
        const data = await browse(mountId, path)
        if (request !== loadRequest.current) return
        setEntries(data)
        setCrumbs(nextCrumbs)
      } catch (err) {
        if (request !== loadRequest.current) return
        const msg = err instanceof Error ? err.message : '加载失败'
        setError(msg)
      } finally {
        if (request === loadRequest.current) setLoading(false)
      }
    },
    [mountId, browse]
  )

  const doSearch = useCallback(
    async (term: string) => {
      const trimmed = term.trim()
      if (!search || mountId === null || busy) return
      const request = ++searchRequest.current
      setSelectedPaths(new Set())
      loadRequest.current++
      setLoading(false)
      setSearchView(!!trimmed)
      if (!trimmed) {
        setSearchResults([])
        setSearching(false)
        return
      }
      setSearchedTerm(trimmed)
      setSearching(true)
      setError('')
      try {
        const data = await search(mountId, trimmed)
        if (request !== searchRequest.current) return
        setSearchResults(data)
      } catch (err) {
        if (request !== searchRequest.current) return
        setSearchResults([])
        setError(err instanceof Error ? err.message : '搜索失败')
      } finally {
        if (request === searchRequest.current) setSearching(false)
      }
    },
    [search, mountId, busy]
  )

  const browserContext = useRef<{
    open: boolean
    mountId: number | null
    load: typeof load
  } | null>(null)
  // Reset source contents once per context change; typing must never trigger a search.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const previous = browserContext.current
    browserContext.current = { open, mountId, load }
    if (!open || mountId === null) return
    if (
      previous?.open &&
      previous.mountId === mountId &&
      previous.load === load
    )
      return
    setCrumbs([])
    setEntries([])
    setSelectedPaths(new Set())
    setAdding(false)
    setLoading(false)
    setSearching(false)
    if (!preserveSearchTerm) setSearchTerm('')
    setSearchView(false)
    setSearchResults([])
    const switchedSource =
      previous?.open &&
      previous.mountId !== null &&
      (previous.mountId !== mountId || previous.load !== load)
    if (searchOnSourceChange && switchedSource && searchTerm.trim())
      void doSearch(searchTerm)
    else void load([])
  }, [
    open,
    mountId,
    load,
    preserveSearchTerm,
    searchOnSourceChange,
    searchTerm,
    doSearch,
  ])
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => () => { ++loadRequest.current; ++searchRequest.current; ++addRequest.current }, [open, mountId, load])

  const openDirectory = (entry: EmbyDirectoryEntry) => {
    // 搜索结果进入目录：清搜索态并重置面包屑（搜索结果与浏览路径无层级关系）
    if (searchActive) {
      if (!preserveSearchTerm) setSearchTerm('')
      setSearchView(false)
      setSearchResults([])
      void load([{ name: entry.name, path: entry.path }])
      return
    }
    void load([...crumbs, { name: entry.name, path: entry.path }])
  }

  const goRoot = () => {
    if (!preserveSearchTerm) setSearchTerm('')
    setSearchView(false)
    setSearchResults([])
    void load([])
  }

  const toggleSelection = (path: string) => {
    if (busy) return
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }

  const addRequest = useRef(0)
  const currentFiles = displayEntries.filter(entry => entry.type === "file")
  const allSelected = currentFiles.length > 0 && currentFiles.every(entry => selectedPaths.has(entry.path))
  const toggleSelectAll = () => {
    if (busy || loading || searching) return
    setSelectedPaths(allSelected ? new Set() : new Set(currentFiles.map(entry => entry.path)))
  }

  const selectedFiles = useMemo(
    () =>
      displayEntries.filter(entry => entry.type === 'file' && selectedPaths.has(entry.path)),
    [selectedPaths, displayEntries]
  )

  const confirmSelection = async () => {
    if (busy || loading || searching || selectedFiles.length === 0) return
    const request = ++addRequest.current
    setAdding(true)
    try {
      const added = await onSelectFiles?.(
        selectedFiles.map((f) => f.path),
        selectedFiles
      )
      if (request !== addRequest.current) return
      if (Array.isArray(added)) {
        setSelectedPaths(
          (previous) =>
            new Set([...previous].filter((path) => !added.includes(path)))
        )
        if (selectedFiles.some((file) => !added.includes(file.path))) return
      }
      onClose()
    } catch (error) {
      if (request === addRequest.current) message.error(error instanceof Error ? error.message : "添加失败，请重试")
    } finally {
      if (request === addRequest.current) setAdding(false)
    }
  }

  /** 剧集/季/普通文件夹条目支持一键整卡添加（Series=整部剧，Season=整季，
   *  Folder=该目录下全部视频文件；CollectionFolder=媒体库根不显示） */
  const canQuickAdd = (entry: EmbyDirectoryEntry) =>
    !!onQuickAddSeries &&
    (entry.embyType === 'Series' ||
      entry.embyType === 'Season' ||
      (entry.type === 'directory' && entry.embyType !== 'CollectionFolder'))

  const quickAddLabel = (entry: EmbyDirectoryEntry) =>
    `${entry.embyType === 'Season' ? '添加整季' : '添加整部'} ${entry.name}`

  /**
   * 条目显示名：Episode 常全部同名（如「Sousou no Frieren」×28），
   * 无法分辨集数——识别顺序：
   * 1. Episode 类型自带 IndexNumber → 「S1E3 · 名称」
   * 2. 无序号时从文件路径解析集号（非刮削库的 Video 条目）→ 「EP03 · 名称」
   */
  const entryDisplayName = (entry: EmbyDirectoryEntry) => {
    if (entry.embyType === 'Episode' && entry.indexNumber != null) {
      const label = `S${entry.parentIndexNumber ?? '?'}E${entry.indexNumber}`
      return `${label} · ${entry.name}`
    }
    if (entry.type === 'file' && entry.filePath) {
      const parsed = parseEpisodeFromFilePath(entry.filePath)
      if (parsed) {
        const season = parsed.season != null ? `S${parsed.season}` : ''
        return `EP${season}${parsed.episode} · ${entry.name}`
      }
    }
    return entry.name
  }

  /**
   * 条目的类型说明。误刮削兜底：剧集文件常被 Emby 统一刮成 Movie 类型——
   * 文件名能解析出集号时按分集显示，不再显示「电影」。
   */
  const entryKind = (entry: EmbyDirectoryEntry): string => {
    if (entry.embyType === 'Series') {
      const count = entry.recursiveItemCount ?? entry.childCount
      return count == null ? '剧集' : `${count} 集`
    }
    if (entry.embyType === 'Movie') {
      const parsed = entry.filePath ? parseEpisodeFromFilePath(entry.filePath) : null
      return parsed ? `EP${parsed.episode}` : '电影'
    }
    if (entry.embyType === 'Episode' && entry.indexNumber != null)
      return `S${entry.parentIndexNumber ?? '?'}E${entry.indexNumber}`
    if (entry.type === 'file') return '文件'
    return entry.childCount ? `${entry.childCount} 项` : ''
  }
  const describe = (entry: EmbyDirectoryEntry) =>
    [entryKind(entry), entry.productionYear].filter(Boolean).join('，')

  const renderEpisodeCard = (entry: EmbyDirectoryEntry, mode: 'list' | 'grid') => {
    const cover = getEpisodeCover
      ? getEpisodeCover(entry)
      : buildEmbyImageUrl(mountId ?? 0, entry.path, entry.imageTag, imageApi, 300) || undefined
    return <EpisodeCard
      key={`episode-${entry.path}`}
      data-media-entry={entry.path}
      title={entryDisplayName(entry)}
      cover={cover}
      renderCover={renderPoster ? (imageProps) => renderPoster(entry, imageProps) : undefined}
      mode={mode}
      selected={selectedPaths.has(entry.path)}
      showFullName={showFullNames}
      disabled={busy || loading || searching}
      onClick={() => toggleSelection(entry.path)}
    />
  }

  const pick = (entry: EmbyDirectoryEntry) => {
    if (busy || loading || searching) return
    if (entry.type === 'directory') openDirectory(entry)
    else toggleSelection(entry.path)
  }

  const renderEntry = (entry: EmbyDirectoryEntry) => {
    const isSelected = selectedPaths.has(entry.path)
    const isDirectory = entry.type === 'directory'
    const sub = describe(entry)
    return (
      <div key={entry.path} className="md-split">
        <button type="button" className="mx-row md-file" data-media-entry={entry.path}
          aria-pressed={isDirectory ? undefined : isSelected} onClick={() => pick(entry)}>
          <Icon name={isDirectory && entry.embyType !== 'Series' ? 'folder_f' : 'movie_f'} className={isDirectory ? 'md-dir' : undefined} />
          <span className="mx-row-main">
            <span data-media-name className={`mx-row-t ${mediaNameClass(showFullNames)}`}>{entryDisplayName(entry)}</span>
            {sub && <span className="mx-row-s">{sub}</span>}
          </span>
          {isDirectory
            ? !canQuickAdd(entry) && <Icon name="chevron_right" />
            : <i className="md-check" data-on={isSelected ? '' : undefined} aria-hidden="true">{isSelected && <Icon name="check" />}</i>}
        </button>
        {canQuickAdd(entry) && (
          <PillBtn aria-label={quickAddLabel(entry)} disabled={busy} onClick={() => onQuickAddSeries?.(entry)}>
            {entry.embyType === 'Season' ? '整季' : '整部'}
          </PillBtn>
        )}
      </div>
    )
  }

  /** 海报墙卡片：封面(刮削 Primary 海报) + 名称 + 类型和年份 */
  const renderWallCard = (entry: EmbyDirectoryEntry) => {
    const isSelected = selectedPaths.has(entry.path)
    const isDirectory = entry.type === 'directory'
    return (
      <div key={entry.path} className="md-poster">
        <button type="button" data-media-entry={entry.path} aria-pressed={isDirectory ? undefined : isSelected} onClick={() => pick(entry)}>
          <span className="md-cover" data-wide={entry.embyType === 'Episode' ? '' : undefined}>
            {/* 图标兜底层：没有封面或加载失败时露出 */}
            <Icon name={isDirectory ? 'folder_f' : 'movie_f'} />
            {renderPoster ? (
              renderPoster(entry)
            ) : (
              <img
                key={`${mountId}:${entry.path}:${entry.imageTag}`}
                src={buildEmbyImageUrl(
                  mountId ?? 0,
                  entry.path,
                  entry.imageTag,
                  imageApi,
                  300
                ) || undefined}
                alt=""
                loading="lazy"
                onError={(e) => {
                  ;(e.target as HTMLImageElement).style.visibility = 'hidden'
                }}
              />
            )}
            {!isDirectory && <i className="md-check" data-on={isSelected ? '' : undefined} aria-hidden="true">{isSelected && <Icon name="check" />}</i>}
          </span>
          <span data-media-name className={`md-name ${mediaNameClass(showFullNames, 'card')}`}>{entryDisplayName(entry)}</span>
          <span className="md-sub">{describe(entry)}</span>
        </button>
        {canQuickAdd(entry) && (
          <button type="button" className="md-quick" aria-label={quickAddLabel(entry)} title={quickAddLabel(entry)} disabled={busy} onClick={() => onQuickAddSeries?.(entry)}>
            <i><Icon name="add" /></i>
          </button>
        )}
      </div>
    )
  }

  const breadcrumb = useMemo(
    () =>
      searchActive
        // 番剧源的根本来就是搜索结果，不用再加一级
        ? [...(preserveSearchTerm ? [] : [{ name: rootLabel, path: undefined as string | undefined }]), { name: `搜索“${searchedTerm}”`, path: undefined }]
        : [{ name: rootLabel, path: undefined as string | undefined }, ...crumbs],
    [crumbs, rootLabel, preserveSearchTerm, searchActive, searchedTerm]
  )
  const goTo = (index: number) => {
    if (busy || (searchActive && preserveSearchTerm)) return
    if (index === 0) goRoot()
    else if (!searchActive) void load(crumbs.slice(0, index))
  }
  const clearSearch = () => {
    searchRequest.current++
    setSearching(false)
    setSearchView(false)
    setSearchResults([])
  }
  const close = () => {
    if (!busy) onClose()
  }
  const pending = mountId === null || searching || (loading && entries.length === 0)
  const episodes = displayEntries.filter(isEpisodeEntry)
  const others = displayEntries.filter((entry) => !isEpisodeEntry(entry))

  return (
    <Sheet
      open={open}
      title={title}
      page={JSON.stringify([currentPath ?? '', searchActive, mountId])}
      height="88%"
      onClose={close}
      onBack={searchActive ? (preserveSearchTerm ? undefined : () => goTo(0)) : crumbs.length > 0 ? () => goTo(crumbs.length - 1) : undefined}
      top={
        <>
          {searchPrefix}
          <SearchBar
            value={searchTerm}
            placeholder={searchPlaceholder}
            busy={searching}
            disabled={!searchTerm.trim() || mountId === null}
            locked={busy}
            onChange={(value) => {
              setSearchTerm(value)
              if (!value.trim()) clearSearch()
            }}
            onSearch={() => void doSearch(searchTerm)}
          />
          <Crumbs items={breadcrumb} disabled={busy} onPick={goTo}>
            {loading && entries.length > 0 && <Spinner />}
            {compactEpisodes ? <EpisodeViewButton /> : <ViewButton grid={viewMode === 'wall'} gridName="海报墙" onChange={(wall) => switchViewMode(wall ? 'wall' : 'list')} />}
            <NameMenu />
          </Crumbs>
        </>
      }
      foot={onSelectFiles && (status || currentFiles.length > 0) && (
        <SheetFoot status={status || (selectedFiles.length > 0 ? `已选 ${selectedFiles.length} ${compactEpisodes ? '集' : '个'}` : undefined)}>
          <Btn disabled={busy || loading || searching || !currentFiles.length} onClick={toggleSelectAll}>{allSelected ? '取消全选' : '全选'}</Btn>
          <Btn primary busy={adding} disabled={busy || loading || searching || selectedFiles.length === 0} onClick={() => void confirmSelection()}>
            {selectedFiles.length > 1 ? `添加 ${selectedFiles.length} ${compactEpisodes ? '集' : '个'}` : '添加'}
          </Btn>
        </SheetFoot>
      )}
    >
      {mountId === null && sourceError ? (
        <Failed onRetry={onRetrySource}>{sourceError}</Failed>
      ) : error ? (
        <Failed onRetry={() => { if (searchActive) void doSearch(searchTerm); else void load(target.current) }}>{error}</Failed>
      ) : pending ? (
        <Loading>{mountId === null ? '正在读取数据源' : searching ? '正在搜索' : '正在加载'}</Loading>
      ) : displayEntries.length === 0 ? (
        searchActive
          ? <Empty>没有找到“{searchedTerm}”</Empty>
          : <Empty icon={crumbs.length > 0 ? 'folder_f' : 'search'}>{compactEpisodes ? '暂无集数信息' : emptyText}</Empty>
      ) : (
        <div data-media-directory>
          {others.length > 0 && (viewMode === 'wall'
            ? <div data-media-grid="wall" className="md-wall">{others.map(renderWallCard)}</div>
            : <Card>{others.map(renderEntry)}</Card>)}
          {episodes.length > 0 && (
            <div data-media-grid={episodeViewMode} className="md-eps" style={{ gridTemplateColumns: episodeGridColumns(compactEpisodes ? episodeViewMode : viewMode === 'wall' ? 'grid' : 'list') }}>
              {episodes.map((entry) => renderEpisodeCard(entry, compactEpisodes ? episodeViewMode : viewMode === 'wall' ? 'grid' : 'list'))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  )
}
