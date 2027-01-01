import { connectionUrl } from '../../../../platform/connectionTransport'
/**
 * B站 视频搜索弹窗（添加影片辅助）。
 *
 * 入口：添加影片面板 B站 来源 URL 输入框旁的「搜索」按钮。
 * 复用音乐模块 B站 页同款后端搜索（/api/stream/bilibili/search，
 * 关键词搜索 + 结果缓存），选中后把 BV 链接回填到添加面板并自动解析。
 *
 * 结果区采用自适应网格，按行保持搜索结果顺序；多 P 视频进入下一级选择分 P。
 *
 * - 标题清洗：B站 搜索接口的 title 含 <em class="keyword"> 高亮标记，展示前剥离
 * - 封面经 buildBilibiliImageProxyUrl 代理（hdslb.com 防盗链）
 * - 分页：加载更多（pn 递增追加；total 为 null 时以本页非空继续提供）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { EpisodeCard } from '@/components/EpisodeCard'
import { mediaNameClass, useFullMediaNames } from '@/hooks/useFullMediaNames'
import { episodeGridColumns, useEpisodeViewMode } from '@/hooks/useEpisodeViewMode'
import { Sheet } from '../../../../mobile/miuix/layers'
import { EpisodeViewButton, NameMenu } from '../../../../mobile/miuix/media/DisplayMenu'
import { SearchBar } from '../../../../mobile/miuix/media/SearchBar'
import { Empty, Failed, Loading } from '../../../../mobile/miuix/media/States'
import { Btn, Icon, Spinner } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import {
  searchBilibiliVideos,
  getBilibiliVideoView,
  type BilibiliVideoItem,
  type BilibiliVideoViewInfo,
} from '@/modules/bilibili/bilibiliApi'
import { buildBilibiliImageProxyUrl } from '@/modules/room/watch-together/resolveSource'

interface BiliSearchModalProps {
  open: boolean
  onClose: () => void
  /** 选中某条结果（参数为该视频的 B站 链接，回填到添加面板） */
  onSelect: (url: string) => void
}

/** 剥离 B站 搜索标题里的 <em class="keyword"> 高亮标记 */
function stripEm(title: string): string {
  return title.replace(/<\/?em[^>]*>/g, '')
}

/** 秒 → mm:ss / h:mm:ss */
function formatDuration(sec: number): string {
  const s = Math.max(Math.round(sec), 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`
}

/** 播放/弹幕数万位缩写 */
function formatCount(n?: number): string {
  if (n == null) return ''
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`
  return String(n)
}

export function BiliSearchModal({
  open,
  onClose,
  onSelect,
}: BiliSearchModalProps) {
  const { showFullNames } = useFullMediaNames()
  const { episodeViewMode } = useEpisodeViewMode()
  const [keyword, setKeyword] = useState('')
  const [items, setItems] = useState<BilibiliVideoItem[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState('')
  /** 结果对应的关键词：加载更多按它翻页，不受输入框里新改的字影响 */
  const [searchedKeyword, setSearchedKeyword] = useState('')
  /** 防止快速切页时旧响应覆盖新结果 */
  const requestSeqRef = useRef(0)

  // 分 P 选择页：点击卡片后经 view 接口取分 P 列表；
  // 单 P 直接回填链接（保持旧行为），多 P 进入面板内二级选择页
  const [detailItem, setDetailItem] = useState<BilibiliVideoItem | null>(null)
  const [detailTitle, setDetailTitle] = useState('')
  const [detailPages, setDetailPages] = useState<
    BilibiliVideoViewInfo['pages']
  >([])
  const [detailLoading, setDetailLoading] = useState(false)

  const detailRequest = useRef(0)
  useEffect(() => {
    if (!open) { ++requestSeqRef.current; ++detailRequest.current; setLoading(false); setLoadingMore(false); setDetailLoading(false) }
    return () => { ++requestSeqRef.current; ++detailRequest.current }
  }, [open])

  // 关闭时退出分 P 页，重新打开回到结果列表
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 关闭时清理二级页
      setDetailItem(null)
    }
  }, [open])

  const handleCardClick = useCallback(
    async (v: BilibiliVideoItem) => {
      const request = ++detailRequest.current
      setDetailItem(v)
      setDetailTitle(stripEm(v.title))
      setDetailPages([])
      setDetailLoading(true)
      try {
        const info = await getBilibiliVideoView(v.bvid)
        if (request !== detailRequest.current) return
        if (info.pages.length > 1) {
          setDetailTitle(stripEm(info.title) || stripEm(v.title))
          setDetailPages(info.pages)
        } else {
          // 单 P：直接选中（无 ?p 参数，与旧行为一致）
          onSelect(`https://www.bilibili.com/video/${v.bvid}`)
          onClose()
          setDetailItem(null)
        }
      } catch (err) {
        if (request !== detailRequest.current) return
        // view 拉取失败时回退为直接选中根链接，不阻断添加流程
        console.error('[BiliSearchModal] load video pages error:', err)
        message.warning(
          err instanceof Error
            ? `${err.message}，已按单 P 添加`
            : '获取分 P 失败，已按单 P 添加'
        )
        onSelect(`https://www.bilibili.com/video/${v.bvid}`)
        onClose()
        setDetailItem(null)
      } finally {
        if (request === detailRequest.current) setDetailLoading(false)
      }
    },
    [onSelect, onClose]
  )

  const doSearch = useCallback(
    async (kw: string, targetPage: number, append: boolean) => {
      const trimmed = kw.trim()
      if (!trimmed) {
        message.warning('请输入搜索关键词')
        return
      }
      const seq = ++requestSeqRef.current
      if (append) {
        setLoadingMore(true)
      } else {
        setLoading(true)
        setSearchedKeyword(trimmed)
        setItems([])
        setError('')
      }
      try {
        const { items: newItems, total: newTotal } = await searchBilibiliVideos(
          trimmed,
          targetPage
        )
        if (seq !== requestSeqRef.current) return
        setItems((prev) => (append ? [...prev, ...newItems] : newItems))
        setTotal(newTotal)
        setPage(targetPage)
        setSearched(true)
      } catch (err) {
        if (seq !== requestSeqRef.current) return
        const reason = err instanceof Error ? err.message : '搜索失败'
        // 翻页失败时已有的结果还在，只提示；第一页失败则整块显示原因
        if (append) message.error(reason)
        else setError(reason)
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    []
  )

  // 不在打开时重置状态：重新打开保留上次搜索结果（误关可找回），
  // 关键词保留可直接微调重搜；首次打开为干净的空态。

  const hasMore =
    searched && items.length > 0 && (total == null || items.length < total)

  const leaveDetail = () => { ++detailRequest.current; setDetailLoading(false); setDetailItem(null) }
  const meta = (v: BilibiliVideoItem) => [
    v.upName,
    v.view != null && `${formatCount(v.view)}播放`,
    v.danmaku != null && `${formatCount(v.danmaku)}弹幕`,
  ].filter(Boolean).join('，')

  return (
    <Sheet
      open={open}
      title={detailItem ? '选择分P' : '搜索哔哩哔哩'}
      page={detailItem?.bvid ?? searchedKeyword}
      height="88%"
      onClose={onClose}
      onBack={detailItem ? leaveDetail : undefined}
      top={detailItem ? (
        <div className="md-crumbs">
          <p>{detailTitle}</p>
          <EpisodeViewButton />
          <NameMenu />
        </div>
      ) : (
        <>
          <SearchBar value={keyword} placeholder="搜索视频" busy={loading} disabled={!keyword.trim()} onChange={setKeyword} onSearch={() => void doSearch(keyword, 1, false)} />
          {items.length > 0 && <div className="md-crumbs"><p>{`共 ${total ?? items.length} 条结果`}</p><NameMenu /></div>}
        </>
      )}
    >
      {detailItem ? (
        detailLoading ? <Loading>正在读取分P</Loading> : (
          <div className="md-eps" style={{ gridTemplateColumns: episodeGridColumns(episodeViewMode) }} data-episode-view={episodeViewMode}>
            {detailPages.map((p) => (
              <EpisodeCard
                key={p.page}
                title={p.part ? `P${p.page} · ${p.part}` : `P${p.page}`}
                mode={episodeViewMode}
                showFullName={showFullNames}
                onClick={() => {
                  onSelect(
                    `https://www.bilibili.com/video/${detailItem.bvid}?p=${p.page}`
                  )
                  onClose()
                }}
              >
                {!!p.duration && p.duration > 0 && formatDuration(p.duration)}
              </EpisodeCard>
            ))}
          </div>
        )
      ) : loading ? <Loading>正在搜索</Loading>
        : error ? <Failed onRetry={() => void doSearch(searchedKeyword, 1, false)}>{error}</Failed>
        : items.length === 0 ? (searched ? <Empty>没有找到“{searchedKeyword}”</Empty> : <Empty>输入关键词开始搜索</Empty>)
        : (
          <>
            <div className="md-vids" data-bili-search-grid>
              {items.map((v) => (
                <button key={v.bvid} type="button" className="md-vid" onClick={() => void handleCardClick(v)}>
                  <span className="md-cover">
                    <Icon name="movie_f" />
                    <img
                      src={connectionUrl(buildBilibiliImageProxyUrl(v.pic))}
                      alt=""
                      loading="lazy"
                      onError={(e) => {
                        ;(e.target as HTMLImageElement).style.visibility =
                          'hidden'
                      }}
                    />
                    <em>{formatDuration(v.duration)}</em>
                  </span>
                  <span className={`md-name ${mediaNameClass(showFullNames, 'card')}`}>{stripEm(v.title)}</span>
                  <span className="md-sub">{meta(v)}</span>
                </button>
              ))}
            </div>
            {hasMore && (
              <div className="mx-actions">
                <Btn disabled={loadingMore} onClick={() => void doSearch(searchedKeyword, page + 1, true)}>{loadingMore ? <Spinner /> : '加载更多'}</Btn>
              </div>
            )}
          </>
        )}
    </Sheet>
  )
}
