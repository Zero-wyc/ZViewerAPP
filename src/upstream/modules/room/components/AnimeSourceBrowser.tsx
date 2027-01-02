import { getApiUrl } from '@/lib/api'
import { useRoomStore } from '@/store/roomStore'
import { useCallback, useEffect, useRef, useState } from 'react'
import EmbyBrowser from '@/modules/emby/EmbyBrowser'
import type { EmbyDirectoryEntry } from '@/modules/emby/types'
import type {
  AniSubsEpisode,
  AniSubsSearchResult,
  AniSubsSource,
} from '@/modules/anisubs'
import { getAniSubsSearchResultKey } from '@/modules/anisubs/source-key'
import { Card, PickRow } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { AnimePoster } from './AnimePoster'

/** 选中的一集，交给添加流程 */
export interface AnimeEpisodeSelection {
  sourceId: string
  episode: AniSubsEpisode
  title: string
}

export interface AnimeSourceBrowserProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectEpisodes: (items: AnimeEpisodeSelection[]) => Promise<string[]>
  disabled?: boolean
  /** 添加进度，显示在底部按钮上方 */
  status?: string
}

interface Props extends AnimeSourceBrowserProps {
  kind: 'kazumi' | 'anich' | 'anisubs' | 'cms' | 'hghub'
  title: string
  getSources: () => Promise<AniSubsSource[]>
  search: (source: string, keyword: string) => Promise<AniSubsSearchResult[]>
  getEpisodes: (source: string, identifier: string) => Promise<AniSubsEpisode[]>
}

/** Same cards, navigation and confirmation footer as Emby/Jellyfin. */
export function AnimeSourceBrowser({
  open,
  onOpenChange,
  onSelectEpisodes,
  disabled,
  status,
  kind,
  title,
  getSources,
  search,
  getEpisodes,
}: Props) {
  const [sources, setSources] = useState<AniSubsSource[]>([])
  const [sourceId, setSourceId] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [addingSeries, setAddingSeries] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const shows = useRef(new Map<string, AniSubsSearchResult>())
  const selections = useRef(new Map<string, AnimeEpisodeSelection>())
  const posters = useRef(new Map<string, { cover?: string; referer: string }>())
  const episodes = useRef(new Map<string, EmbyDirectoryEntry[]>())
  const sourceGeneration = useRef(0)
  const failedSeries = useRef(new Map<string, string[]>())
  const selectedSource = useRef(sourceId)
  selectedSource.current = sourceId

  const roomRevision = useRoomStore(state => state.roomSessionRevision)
  const server = getApiUrl()
  useEffect(() => () => { ++sourceGeneration.current; selections.current.clear(); episodes.current.clear(); shows.current = new Map(); failedSeries.current.clear(); posters.current.clear() }, [open, roomRevision, server])
  useEffect(() => {
    setAddingSeries(false)
    if (!open) return
    let cancelled = false
    setSourceError('')
    void getSources()
      .then((items) => {
        if (cancelled) return
        setSources(items)
        const current = selectedSource.current
        const available = items.some((item) => item.id === current)
        setSourceId(available ? current : items[0]?.id || '')
        if (current && !available && items.length) message.info(`此前来源已不可用，已切换为 ${items[0].name}`)
        setSourceError(
          items.length ? '' : '未找到可用数据源，请在管理面板检查订阅配置'
        )
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setSourceError(err instanceof Error ? err.message : '加载数据源失败')
      })
    return () => {
      cancelled = true
    }
  }, [getSources, open, roomRevision, server, attempt])

  const mapShows = useCallback(
    (items: AniSubsSearchResult[]): EmbyDirectoryEntry[] =>
      items.map((show) => {
        const path = getAniSubsSearchResultKey(show, sourceId)
        posters.current.set(path, { cover: show.cover, referer: show.id })
        shows.current.set(path, show)
        const name = show.sourceName
          ? `${show.title}（${show.sourceName}）`
          : show.title
        return {
          name,
          path,
          type: 'directory',
          embyType: 'Series',
        }
      }),
    [sourceId]
  )

  const doSearch = useCallback(
    async (_mountId: number, keyword: string) => {
      const generation = ++sourceGeneration.current
      const items = await search(sourceId, keyword)
      if (generation !== sourceGeneration.current) return []
      shows.current = new Map()
      selections.current.clear()
      episodes.current.clear()
      failedSeries.current.clear()
      posters.current.clear()
      return mapShows(items)
    },
    [mapShows, search, sourceId]
  )

  const browse = useCallback(
    async (_mountId: number, path?: string): Promise<EmbyDirectoryEntry[]> => {
      if (!path) return mapShows([...shows.current.values()])
      const cached = episodes.current.get(path)
      if (cached) return cached
      const show = shows.current.get(path)
      if (!show) return []
      const generation = sourceGeneration.current
      const items = await getEpisodes(show.source || sourceId, show.id)
      if (generation !== sourceGeneration.current) return []
      const entries = items.map((episode): EmbyDirectoryEntry => {
        const key = JSON.stringify([path, episode.id])
        selections.current.set(key, {
          sourceId: show.source || sourceId,
          episode,
          title: `${show.title} - ${episode.title}`,
        })
        posters.current.set(key, { cover: show.cover, referer: show.id })
        return {
          name: /^\d+(?:\.\d+)?$/.test(episode.title)
            ? `第${episode.title}集`
            : episode.title,
          path: key,
          type: 'file',
          embyType: 'Episode',
        }
      })
      episodes.current.set(path, entries)
      return entries
    },
    [getEpisodes, mapShows, sourceId]
  )

  const addFiles = useCallback(
    async (paths: string[]) => {
      const items = paths.flatMap((path) => {
        const item = selections.current.get(path)
        return item ? [item] : []
      })
      const generation = sourceGeneration.current
      try {
        const added = await onSelectEpisodes(items)
        if (generation !== sourceGeneration.current) return []
        return paths.filter((path) => {
          const item = selections.current.get(path)
          return item && added.includes(item.episode.id)
        })
      } catch (err) {
        message.error(err instanceof Error ? err.message : '添加失败，请重试')
        return []
      }
    },
    [onSelectEpisodes]
  )

  const addSeries = useCallback(
    async (entry: EmbyDirectoryEntry) => {
      if (disabled || addingSeries) return
      const generation = sourceGeneration.current
      setAddingSeries(true)
      try {
        const entries = await browse(1, entry.path)
        if (generation !== sourceGeneration.current) return
        if (!entries.length) {
          message.info('暂无集数信息')
          return
        }
        const paths =
          failedSeries.current.get(entry.path) ??
          entries.map((item) => item.path)
        const added = await addFiles(paths)
        if (generation !== sourceGeneration.current) return
        const failed = paths.filter((path) => !added.includes(path))
        if (failed.length) failedSeries.current.set(entry.path, failed)
        else failedSeries.current.delete(entry.path)
      } catch (err) {
        message.error(err instanceof Error ? err.message : '获取集数失败')
      } finally {
        if (generation === sourceGeneration.current) setAddingSeries(false)
      }
    },
    [addFiles, addingSeries, browse, disabled]
  )

  return (
    <EmbyBrowser
      mountId={
        sourceId
          ? sources.findIndex((source) => source.id === sourceId) + 1
          : null
      }
      open={open}
      onClose={() => onOpenChange(false)}
      title={title}
      rootLabel="搜索结果"
      searchPlaceholder={kind === 'cms' ? '影片名称' : '番剧名称'}
      emptyText={kind === 'cms' ? '输入片名开始搜索' : '输入番剧名称开始搜索'}
      sourceError={sourceError}
      onRetrySource={() => setAttempt((value) => value + 1)}
      status={status}
      episodeGrid
      preserveSearchTerm
      searchOnSourceChange
      browse={browse}
      search={doSearch}
      onSelectFiles={addFiles}
      onQuickAddSeries={(entry) => {
        void addSeries(entry)
      }}
      disabled={disabled || addingSeries}
      searchPrefix={sources.length > 0 && (
        <Card>
          <PickRow
            title="数据源"
            value={sourceId}
            options={sources.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            disabled={disabled || addingSeries}
            onPick={(value) => {
              if (value === sourceId) return
              sourceGeneration.current++
              shows.current = new Map()
              selections.current.clear()
              episodes.current.clear()
              posters.current.clear()
              failedSeries.current.clear()
              setSourceId(value)
            }}
          />
        </Card>
      )}
      getEpisodeCover={(entry) => posters.current.get(entry.path)?.cover}
      renderPoster={(entry, imageProps) => {
        const poster = posters.current.get(entry.path)
        return (
          <AnimePoster
            key={`${entry.path}:${poster?.cover}`}
            cover={poster?.cover}
            title={entry.name}
            referer={poster?.referer || entry.path}
            kind={kind}
            {...imageProps}
          />
        )
      }}
    />
  )
}
