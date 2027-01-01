import { useState, useEffect, useCallback, useRef } from 'react'
import { Sheet } from '../../../../mobile/miuix/layers'
import { SearchBar } from '../../../../mobile/miuix/media/SearchBar'
import { Empty, Failed, Loading } from '../../../../mobile/miuix/media/States'
import { Card, Icon, PickRow, PillBtn, Row, Spinner } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { useDanmakuStore } from '@/store/danmakuStore'
import {
  searchDanmaku,
  getDanmakuEpisodes,
  fetchDanmaku,
} from '@/modules/danmaku/api'
import { buildBilibiliImageProxyUrl, isBilibiliImageUrl } from './resolveSource'
import {
  DANMAKU_SOURCE_OPTIONS,
  type DanmakuSource,
  type DanmakuSearchResult,
  type DanmakuEpisode,
} from '@/modules/danmaku/types'

/** 格式化数字：万 / 亿 */
function formatCount(n: number | undefined): string {
  if (n == null) return '-'
  if (n >= 1_0000_0000) return `${(n / 1_0000_0000).toFixed(1)}亿`
  if (n >= 1_0000) return `${(n / 1_0000).toFixed(1)}万`
  return String(n)
}

interface DanmakuSearchModalProps {
  open: boolean
  onClose: () => void
  defaultSource?: DanmakuSource
  onSourceChange?: (source: DanmakuSource) => void
  /** 打开弹窗时预填的关键词，传入后会自动触发搜索 */
  initialKeyword?: string
}

type Step = 'search' | 'episodes'

export function DanmakuSearchModal({
  open,
  onClose,
  defaultSource,
  onSourceChange,
  initialKeyword,
}: DanmakuSearchModalProps) {
  const addTrack = useDanmakuStore((state) => state.addTrack)
  const tracks = useDanmakuStore(state => state.tracks)
  const roomId = useDanmakuStore(state => state.roomId)
  const requestSeq = useRef(0)
  const addBusy = useRef(false)

  const [source, setSource] = useState<DanmakuSource>(
    defaultSource ?? 'bilibili-video'
  )

  useEffect(() => {
    if (defaultSource && defaultSource !== source) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 同步 defaultSource 到内部状态
      setSource(defaultSource)
    }
  }, [defaultSource])
  const [keyword, setKeyword] = useState('')
  const [results, setResults] = useState<DanmakuSearchResult[]>([])
  const [selectedResult, setSelectedResult] =
    useState<DanmakuSearchResult | null>(null)
  const [episodes, setEpisodes] = useState<DanmakuEpisode[]>([])
  const [step, setStep] = useState<Step>('search')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [searchedKeyword, setSearchedKeyword] = useState('')
  const [addingEpisodeId, setAddingEpisodeId] = useState<string | null>(null)
  const addedIds = new Set(tracks.filter(track => track.trackId !== addingEpisodeId).map(track => track.trackId))
  useEffect(() => { ++requestSeq.current; setResults([]); setSelectedResult(null); setEpisodes([]); setStep('search'); setLoading(false); setError(''); setSearchedKeyword('') }, [roomId, open])

  const performSearch = useCallback(
    async (searchSource: DanmakuSource, searchKeyword: string) => {
      const seq = ++requestSeq.current
      setLoading(true)
      setError('')
      setSearchedKeyword(searchKeyword)
      setResults([])
      setSelectedResult(null)
      setEpisodes([])
      setStep('search')
      try {
        const list = await searchDanmaku(searchSource, searchKeyword)
        if (seq !== requestSeq.current) return
        setResults(list)
      } catch (err) {
        if (seq !== requestSeq.current) return
        console.error('[DanmakuSearchModal] search error:', err)
        setError(err instanceof Error ? err.message : '搜索失败')
      } finally {
        if (seq === requestSeq.current) setLoading(false)
      }
    },
    []
  )

  const handleSearch = () => {
    const trimmed = keyword.trim()
    if (!trimmed) {
      message.warning('请输入搜索关键词')
      return
    }
    void performSearch(source, trimmed)
  }

  // 弹窗打开时若有 initialKeyword，自动填入并触发搜索
  const lastAutoSearchRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      open &&
      initialKeyword &&
      lastAutoSearchRef.current !== initialKeyword
    ) {
      lastAutoSearchRef.current = initialKeyword
      setKeyword(initialKeyword)
      const searchSource = defaultSource ?? 'bilibili-video'
      void performSearch(searchSource, initialKeyword)
    }
    if (!open) {
      lastAutoSearchRef.current = null
    }
  }, [open, initialKeyword, defaultSource, performSearch])

  const handleSelectResult = async (result: DanmakuSearchResult) => {
    const seq = ++requestSeq.current
    setSelectedResult(result)
    setStep('episodes')
    setError('')
    setLoading(true)
    setEpisodes([])
    try {
      const list = await getDanmakuEpisodes(source, result.identifier)
      if (seq !== requestSeq.current) return
      setEpisodes(list)
    } catch (err) {
      if (seq !== requestSeq.current) return
      console.error('[DanmakuSearchModal] episodes error:', err)
      setError(err instanceof Error ? err.message : '获取集数失败')
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }

  const handleAddEpisode = async (episode: DanmakuEpisode) => {
    if (!selectedResult || addBusy.current || !roomId) return
    const trackId = `${source}:${episode.id}`

    if (useDanmakuStore.getState().tracks.some(track => track.trackId === trackId)) return
    addBusy.current = true
    const sourceRoom = roomId
    setAddingEpisodeId(trackId)
    try {
      const items = await fetchDanmaku(source, episode)
      if (useDanmakuStore.getState().roomId !== sourceRoom) return
      const label = `${selectedResult.title} · ${episode.title}`
      await addTrack(trackId, label, source, items, 0)
      if (useDanmakuStore.getState().roomId !== sourceRoom) return
      message.success(`已添加 ${label} 弹幕轨道（共 ${items.length} 条）`)
      // Keep the panel open; authoritative tracks provide the added markers.
    } catch (err) {
      if (useDanmakuStore.getState().roomId !== sourceRoom) return
      console.error('[DanmakuSearchModal] fetch error:', err)
      message.error(err instanceof Error ? err.message : '添加弹幕轨道失败')
    } finally {
      addBusy.current = false
      setAddingEpisodeId(null)
    }
  }

  const handleBack = () => {
    ++requestSeq.current
    setLoading(false)
    setError('')
    setStep('search')
    setSelectedResult(null)
    setEpisodes([])
  }

  const handleClose = () => {
    if (addingEpisodeId) return
    onClose()
  }

  const describe = ({ description, stats }: DanmakuSearchResult) => [
    description,
    stats?.play != null && `${formatCount(stats.play)}播放`,
    stats?.danmaku != null && `${formatCount(stats.danmaku)}弹幕`,
    stats?.like != null && `${formatCount(stats.like)}点赞`,
    stats?.coin != null && `${formatCount(stats.coin)}投币`,
  ].filter(Boolean).join('，')
  const picked = step === 'episodes' ? selectedResult : null

  return (
    <Sheet
      open={open}
      title={picked ? '选择集数' : '搜索弹幕'}
      page={picked?.identifier ?? searchedKeyword}
      height="88%"
      onClose={handleClose}
      onBack={picked ? handleBack : undefined}
      top={!picked && <SearchBar value={keyword} placeholder="番剧、视频名称或 BV 号" busy={loading} disabled={!keyword.trim()} onChange={setKeyword} onSearch={handleSearch} />}
    >
      {picked ? (
        <>
          <Card><Row title={picked.title} sub={picked.description} /></Card>
          {loading ? <Loading>正在读取集数</Loading>
            : error ? <Failed onRetry={() => void handleSelectResult(picked)}>{error}</Failed>
            : episodes.length === 0 ? <Empty icon="comment_f">暂无可用集数</Empty>
            : (
              <Card>
                {episodes.map((episode) => {
                  const trackId = `${source}:${episode.id}`
                  const added = addedIds.has(trackId)
                  return (
                    <Row
                      key={episode.id}
                      title={episode.title}
                      end={addingEpisodeId === trackId ? <Spinner />
                        : <PillBtn primary={!added} aria-label={`${added ? '已添加' : '添加'} ${episode.title}`} disabled={!!addingEpisodeId || added} onClick={() => void handleAddEpisode(episode)}>{added ? '已添加' : '添加'}</PillBtn>}
                    />
                  )
                })}
              </Card>
            )}
        </>
      ) : (
        <>
          <Card>
            <PickRow<DanmakuSource>
              title="数据源"
              value={source}
              options={DANMAKU_SOURCE_OPTIONS}
              onPick={(newSource) => {
                ++requestSeq.current
                setResults([]); setSelectedResult(null); setEpisodes([]); setStep('search'); setLoading(false); setError(''); setSearchedKeyword('')
                setSource(newSource)
                onSourceChange?.(newSource)
              }}
            />
          </Card>
          {loading ? <Loading>正在搜索</Loading>
            : error ? <Failed onRetry={() => void performSearch(source, searchedKeyword)}>{error}</Failed>
            : results.length === 0 ? <Empty>{searchedKeyword ? `没有找到“${searchedKeyword}”` : '输入名称，查找可以套用的弹幕'}</Empty>
            : (
              <Card>
                {results.map((result) => {
                  // B站 CDN 封面有防盗链 + ORB 限制，按 URL 域名判断是否走代理
                  // （巴哈姆特等源也可能热链 B站 CDN 图片）
                  const coverUrl = result.cover
                    ? isBilibiliImageUrl(result.cover)
                      ? buildBilibiliImageProxyUrl(result.cover)
                      : result.cover
                    : ''
                  return (
                    <button key={result.identifier} type="button" className="mx-row md-file" onClick={() => void handleSelectResult(result)}>
                      <span className="md-row-c" aria-hidden="true">{coverUrl ? <img src={coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} /> : <Icon name="movie_f" />}</span>
                      <span className="mx-row-main">
                        <span className="mx-row-t">{result.title}</span>
                        <span className="mx-row-s">{describe(result)}</span>
                      </span>
                      <Icon name="chevron_right" />
                    </button>
                  )
                })}
              </Card>
            )}
        </>
      )}
    </Sheet>
  )
}
