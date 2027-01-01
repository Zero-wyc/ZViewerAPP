/**
 * Twitch 频道搜索弹窗：搜频道/主播，选中后回填链接。
 *
 * 两条路径：
 * - 直播中 → 直接回填频道链接（https://www.twitch.tv/<login>）；
 * - 未开播 / 想看历史 → 二级页列出往期直播，选一条回填录播链接
 *   （https://www.twitch.tv/videos/<id>）。
 *
 * 与 BiliSearchModal 同一套交互（搜索区 + 二级选择页 + 返回）。
 * 移植自服务端 v5.4.3；移动端改为单列，往期直播请求加代际防串。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Sheet } from '../../../../mobile/miuix/layers'
import { SearchBar } from '../../../../mobile/miuix/media/SearchBar'
import { Empty, Failed, Loading } from '../../../../mobile/miuix/media/States'
import { Card, Icon, PillBtn } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { listTwitchVODs, searchTwitchChannels } from '@/modules/twitch/api'
import { twitchVodUrl } from '@/modules/twitch/live'
import type { TwitchChannelSummary, TwitchVOD } from '@/modules/twitch/types'
import { formatDuration } from '@/lib/utils'
import { t } from '@/i18n'

interface TwitchSearchModalProps {
  open: boolean
  onClose: () => void
  /** 选中频道或往期直播（参数为回填到添加面板的链接） */
  onSelect: (url: string) => void
}

/** 观看数缩写（与 BiliSearchModal 同口径） */
function formatCountShort(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`
  return String(n)
}

/** 头像兜底：取名字首字母，避免空图占位 */
function initials(name: string): string {
  return (name || '?').trim().slice(0, 1).toUpperCase()
}

export function TwitchSearchModal({
  open,
  onClose,
  onSelect,
}: TwitchSearchModalProps) {
  const [keyword, setKeyword] = useState('')
  const [channels, setChannels] = useState<TwitchChannelSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState('')
  const [searchedKeyword, setSearchedKeyword] = useState('')
  /** 防止快速重搜时旧响应覆盖新结果 */
  const requestSeqRef = useRef(0)

  // 二级页：某频道的往期直播
  const [vodChannel, setVodChannel] = useState<TwitchChannelSummary | null>(
    null
  )
  const [vods, setVods] = useState<TwitchVOD[]>([])
  const [vodsLoading, setVodsLoading] = useState(false)
  const [vodsError, setVodsError] = useState('')
  /** 往期直播请求代际：返回或换频道后丢弃旧响应 */
  const vodSeqRef = useRef(0)

  useEffect(() => {
    if (!open) {
      ++vodSeqRef.current
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 关闭时清理二级页
      setVodChannel(null)
    }
  }, [open])

  const doSearch = useCallback(async (kw: string) => {
    const trimmed = kw.trim()
    if (!trimmed) {
      message.warning(t('请输入搜索关键词'))
      return
    }
    const seq = ++requestSeqRef.current
    setLoading(true)
    setError('')
    setSearchedKeyword(trimmed)
    try {
      const list = await searchTwitchChannels(trimmed)
      if (seq !== requestSeqRef.current) return
      setChannels(list)
      setSearched(true)
    } catch (err) {
      if (seq !== requestSeqRef.current) return
      setError(err instanceof Error ? err.message : t('搜索失败'))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [])

  /** 打开某频道的往期直播列表 */
  const openVods = useCallback(async (channel: TwitchChannelSummary) => {
    const seq = ++vodSeqRef.current
    setVodChannel(channel)
    setVods([])
    setVodsError('')
    setVodsLoading(true)
    try {
      const list = await listTwitchVODs(channel.login)
      if (seq === vodSeqRef.current) setVods(list)
    } catch (err) {
      if (seq !== vodSeqRef.current) return
      setVodsError(
        err instanceof Error ? err.message : t('获取 Twitch 往期直播失败')
      )
    } finally {
      if (seq === vodSeqRef.current) setVodsLoading(false)
    }
  }, [])

  const pickChannel = useCallback(
    (channel: TwitchChannelSummary) => {
      // 直播中直接添加；离线则进入往期直播，让用户挑一场
      if (channel.live) {
        onSelect(channel.url)
        onClose()
        return
      }
      void openVods(channel)
    },
    [onSelect, onClose, openVods]
  )

  const pickVod = useCallback(
    (vod: TwitchVOD) => {
      onSelect(vod.url || twitchVodUrl(vod.id))
      onClose()
    },
    [onSelect, onClose]
  )

  const leaveVods = () => {
    ++vodSeqRef.current
    setVodsLoading(false)
    setVodChannel(null)
  }

  return (
    <Sheet
      open={open}
      title={vodChannel ? `${vodChannel.displayName} · ${t('往期直播')}` : t('搜索 Twitch 频道')}
      page={vodChannel?.login ?? ''}
      height="88%"
      onClose={onClose}
      onBack={vodChannel ? leaveVods : undefined}
      top={!vodChannel && <SearchBar value={keyword} placeholder={t('搜索频道或主播')} action={t('搜索')} busy={loading} disabled={!keyword.trim()} onChange={setKeyword} onSearch={() => void doSearch(keyword)} />}
    >
      {vodChannel ? (
        vodsLoading ? <Loading />
          : vodsError ? <Failed onRetry={() => void openVods(vodChannel)}>{vodsError}</Failed>
          : vods.length === 0 ? <Empty icon="movie_f">{t('暂无往期直播')}</Empty>
          : (
            <Card>
              {vods.map((vod) => (
                <button key={vod.id} type="button" className="mx-row md-file" onClick={() => pickVod(vod)}>
                  <span className="md-row-c">
                    {vod.thumbnail ? <img src={vod.thumbnail} alt="" loading="lazy" /> : <Icon name="movie_f" />}
                    <em>{formatDuration(vod.lengthSeconds)}</em>
                  </span>
                  <span className="mx-row-main">
                    <span className="mx-row-t">{vod.title || `VOD ${vod.id}`}</span>
                    <span className="mx-row-s">
                      {[
                        vod.game,
                        vod.views != null
                          ? t('{{count}} 次观看', {
                              count: formatCountShort(vod.views),
                            })
                          : null,
                        vod.createdAt ? vod.createdAt.slice(0, 10) : null,
                      ]
                        .filter(Boolean)
                        .join('，')}
                    </span>
                  </span>
                </button>
              ))}
            </Card>
          )
      ) : loading ? <Loading>正在搜索</Loading>
        : error ? <Failed onRetry={() => void doSearch(searchedKeyword)}>{error}</Failed>
        : channels.length === 0 ? <Empty sub={searched ? undefined : '直播中的频道点了直接添加，离线的可以选往期直播'}>{searched ? t('没有找到相关频道') : t('搜索频道或主播')}</Empty>
        : (
          <Card>
            {channels.map((ch) => (
              <div key={ch.login} className="md-split">
                <button type="button" className="mx-row md-file" onClick={() => pickChannel(ch)}>
                  <span className="mx-av" aria-hidden="true">{ch.avatar ? <img src={ch.avatar} alt="" loading="lazy" /> : initials(ch.displayName)}</span>
                  <span className="mx-row-main">
                    <span className="mx-row-t">{ch.displayName}</span>
                    <span className="mx-row-s">
                      {ch.live ? <><b className="md-live">{t('直播中')}</b>{[
                        ch.game,
                        ch.viewers != null
                          ? t('{{count}} 人观看', {
                              count: formatCountShort(ch.viewers),
                            })
                          : null,
                      ].filter(Boolean).map((text) => `，${text}`).join('')}</> : t('离线')}
                    </span>
                  </span>
                </button>
                <PillBtn onClick={() => void openVods(ch)}>{t('往期直播')}</PillBtn>
              </div>
            ))}
          </Card>
        )}
    </Sheet>
  )
}
