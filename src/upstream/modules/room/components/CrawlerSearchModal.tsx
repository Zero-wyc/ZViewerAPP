/**
 * 爬虫引擎「全网搜片」弹窗。
 *
 * 入口：添加影片 → 搜索 → 全网搜片。
 * 站点规则由桌面端爬虫引擎维护，后端只代理 search/sites；前端不做页面解析。
 * 支持一次搜索多个站点（并发 3 个），结果按站点分组，可切换站点只看某一个。
 * 规则返回可播放直链（play_url/m3u8 等）的结果可以直接加入一起看。
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { logicalConnectionUrl } from '../../../../platform/connectionTransport'
import { Sheet } from '../../../../mobile/miuix/layers'
import { SearchBar } from '../../../../mobile/miuix/media/SearchBar'
import { SheetFoot } from '../../../../mobile/miuix/media/SheetFoot'
import { Empty, Failed, Loading } from '../../../../mobile/miuix/media/States'
import { Btn, Card, Icon, IconBtn, Note, PillBtn, SmallTitle, Spinner } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { useRoomStore, type CrawlerSourceMeta } from '@/store/roomStore'
import { detectMediaFormat } from '@/lib/mediaFormat'
import { buildAntileechProxyUrl } from '@/lib/antileech-proxy-url'
import {
  CrawlerChallengeError,
  fetchCrawlerSites,
  pickPlayableUrl,
  resolveCrawlerPlay,
  searchCrawlerSite,
  verifyCrawlerChallenge,
  type CrawlerChallenge,
  type CrawlerSearchItem,
  type CrawlerSearchResult,
  type CrawlerSite,
} from '@/modules/crawler/api'

interface CrawlerSearchModalProps {
  open: boolean
  onClose: () => void
}

const SEARCH_CONCURRENCY = 3

interface ActiveChallenge {
  siteId: string
  keyword: string
  seq: number
  name: string
  info: CrawlerChallenge
}

function siteLabel(site: CrawlerSite): string {
  return site.name || site.site || site.id
}

function itemKey(siteId: string, item: CrawlerSearchItem): string {
  return `${siteId}:${item.url}`
}

export function CrawlerSearchModal({ open, onClose }: CrawlerSearchModalProps) {
  const roomId = useRoomStore((state) => state.roomId)
  const addMovie = useRoomStore((state) => state.addMovie)

  const [sites, setSites] = useState<CrawlerSite[]>([])
  const [sitesLoading, setSitesLoading] = useState(false)
  const [sitesError, setSitesError] = useState('')
  const [activeSite, setActiveSite] = useState('all')
  const [keyword, setKeyword] = useState('')
  const [results, setResults] = useState<Record<string, CrawlerSearchResult>>(
    {}
  )
  const [siteErrors, setSiteErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<string[]>([])
  // 分组剧集：展开哪一张结果卡、当前选中哪条线路。都是本地 UI 状态。
  const [pickerKey, setPickerKey] = useState('')
  const [groupChoice, setGroupChoice] = useState<Record<string, number>>({})
  const [searched, setSearched] = useState(false)
  const [adding, setAdding] = useState('')
  const [challengeQueue, setChallengeQueue] = useState<ActiveChallenge[]>([])
  const challenge = challengeQueue[0]
  const logicalProxyUrl = challenge ? logicalConnectionUrl(challenge.info.proxyUrl) : ''
  const isBridged = !!challenge && logicalProxyUrl !== challenge.info.proxyUrl
  const [challengeError, setChallengeError] = useState('')
  const [verifying, setVerifying] = useState(false)
  const requestSeqRef = useRef(0)
  const verificationRef = useRef<AbortController | null>(null)
  const challengeId = challenge?.info.id
  const activeChallengeId = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    activeChallengeId.current = challengeId
  }, [challengeId])
  const abortVerification = useCallback(() => {
    verificationRef.current?.abort()
    verificationRef.current = null
  }, [])

  const dismissChallenge = () => {
    abortVerification()
    setVerifying(false)
    setChallengeError('')
    setChallengeQueue((queue) => queue.slice(1))
  }

  const closeSearch = () => {
    requestSeqRef.current += 1
    abortVerification()
    onClose()
  }
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const resultScrollRef = useRef<HTMLDivElement | null>(null)
  const scrollTopRef = useRef(0)
  const loadedRoomRef = useRef(roomId)
  const siteRequestRef = useRef(0)
  // 二级页重新挂载结果容器时恢复位置。
  const bindResultScroll = useCallback((node: HTMLDivElement | null) => {
    resultScrollRef.current = node
    if (node) node.scrollTop = scrollTopRef.current
  }, [])

  const loadSites = useCallback(async () => {
    if (!roomId) return
    const request = ++siteRequestRef.current
    setSitesLoading(true)
    setSitesError('')
    try {
      const list = await fetchCrawlerSites(roomId)
      if (siteRequestRef.current !== request) return
      setSites(list)
      setActiveSite((current) =>
        current === 'all' || list.some((site) => site.id === current) ? current : 'all'
      )
    } catch (err) {
      if (siteRequestRef.current !== request) return
      setSitesError(err instanceof Error ? err.message : '获取站点失败')
      setSites([])
    } finally {
      if (siteRequestRef.current === request) setSitesLoading(false)
    }
  }, [roomId])

  useLayoutEffect(() => {
    setChallengeQueue([])
    setChallengeError('')
    setVerifying(false)
    // 关闭结果页时取消在途搜索，保留已经收到的结果。
    setPending([])
    if (loadedRoomRef.current !== roomId) {
      loadedRoomRef.current = roomId
      siteRequestRef.current += 1
      setSites([])
      setSitesLoading(false)
      setSitesError('')
      setKeyword('')
      setActiveSite('all')
      setResults({})
      setSiteErrors({})
      setSearched(false)
      setPickerKey('')
      setGroupChoice({})
      scrollTopRef.current = 0
      if (resultScrollRef.current) resultScrollRef.current.scrollTop = 0
    }
    if (!open) return
    void loadSites()
    return () => {
      requestSeqRef.current += 1
      abortVerification()
    }
  }, [open, roomId, loadSites, abortVerification])

  const siteNameMap = useMemo(() => {
    const map: Record<string, string> = {}
    for (const site of sites) map[site.id] = siteLabel(site)
    return map
  }, [sites])

  const runSearch = useCallback(async () => {
    const query = keyword.trim()
    if (!query || !roomId) return
    if (sites.length === 0) {
      message.info(
        '还没有可用的站点规则，请联系管理员在管理页导入规则包。'
      )
      return
    }
    const targets =
      activeSite === 'all'
        ? sites.map((site) => site.id)
        : sites.filter((site) => site.id === activeSite).map((site) => site.id)
    if (targets.length === 0) return

    const seq = ++requestSeqRef.current
    abortVerification()
    setVerifying(false)
    setChallengeQueue([])
    setChallengeError('')
    setSearched(true)
    setPending(targets)
    scrollTopRef.current = 0
    if (resultScrollRef.current) resultScrollRef.current.scrollTop = 0
    setResults((prev) => {
      const next = { ...prev }
      for (const id of targets) delete next[id]
      return next
    })
    setSiteErrors((prev) => {
      const next = { ...prev }
      for (const id of targets) delete next[id]
      return next
    })

    let cursor = 0
    const worker = async () => {
      while (cursor < targets.length) {
        const index = cursor
        cursor += 1
        const siteId = targets[index]
        try {
          const result = await searchCrawlerSite(roomId, siteId, query, 30)
          if (requestSeqRef.current !== seq) return
          setResults((prev) => ({ ...prev, [siteId]: result }))
        } catch (err) {
          if (requestSeqRef.current !== seq) return
          if (err instanceof CrawlerChallengeError) {
            const site = sites.find((item) => item.id === siteId)
            const nextChallenge = {
              siteId,
              keyword: query,
              seq,
              name:
                site?.name ||
                err.challenge.name ||
                err.challenge.site ||
                siteId,
              info: err.challenge,
            }
            setChallengeQueue((queue) => [...queue, nextChallenge])
            setSiteErrors((prev) => ({
              ...prev,
              [siteId]: '需要人工验证后才能搜索',
            }))
            continue
          }
          setSiteErrors((prev) => ({
            ...prev,
            [siteId]: err instanceof Error ? err.message : '搜索失败',
          }))
        } finally {
          if (requestSeqRef.current === seq) {
            setPending((prev) => prev.filter((id) => id !== siteId))
          }
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(SEARCH_CONCURRENCY, targets.length) }, () =>
        worker()
      )
    )
  }, [abortVerification, activeSite, keyword, roomId, sites])

  const applyChallengeResult = useCallback(
    (siteId: string, result: CrawlerSearchResult) => {
      setResults((prev) => ({ ...prev, [siteId]: result }))
      setSiteErrors((prev) => {
        const next = { ...prev }
        delete next[siteId]
        return next
      })
      setChallengeQueue((queue) => queue.slice(1))
      setChallengeError('')
      message.success('验证完成，已获取搜索结果')
    },
    []
  )

  const handleVerify = async () => {
    if (!roomId || !challenge || verifying || verificationRef.current) return
    const { seq, siteId, keyword, info: { id: targetChallengeId } } = challenge
    if (requestSeqRef.current !== seq) return
    const controller = new AbortController()
    verificationRef.current = controller
    // Only the active request for the queue head may update this search.
    const isCurrent = () => requestSeqRef.current === seq &&
      activeChallengeId.current === targetChallengeId && verificationRef.current === controller
    setVerifying(true)
    setChallengeError('')
    try {
      const verification = await verifyCrawlerChallenge(targetChallengeId, controller.signal)
      if (!isCurrent()) return
      const result = verification.result ?? await searchCrawlerSite(roomId, siteId, keyword, 30, controller.signal)
      if (isCurrent()) applyChallengeResult(siteId, result)
    } catch (err) {
      if (!isCurrent()) return
      if (err instanceof CrawlerChallengeError) {
        const replacement = { ...challenge, info: err.challenge }
        setChallengeQueue((queue) => [replacement, ...queue.slice(1)])
      }
      setChallengeError(err instanceof Error ? err.message : '验证还没有完成，请继续')
    } finally {
      if (isCurrent()) {
        verificationRef.current = null
        setVerifying(false)
      }
    }
  }

  const handleAdd = useCallback(
    async (
      siteId: string,
      item: CrawlerSearchItem,
      episode?: { name: string; url: string }
    ) => {
      if (!roomId) return
      // 选集时用「集地址」作为忙碌键，避免同一影片的不同集互相覆盖状态。
      const busyKey = episode
        ? `${itemKey(siteId, item)}#${episode.url}`
        : itemKey(siteId, item)
      setAdding(busyKey)
      try {
        // 规则给了分组剧集时，目标地址就是这一集的地址（可能是直链也可能是播放页）。
        const target = episode ? episode.url : item.url
        let playUrl = episode
          ? detectMediaFormat(target) !== 'unknown'
            ? target
            : ''
          : pickPlayableUrl(item)
        let title = episode?.name
          ? `${item.title} · ${episode.name}`
          : item.title || ''
        let headers: Record<string, string> | undefined
        let sourceMeta: CrawlerSourceMeta | undefined
        if (!playUrl) {
          // 详情页/播放页：交给引擎按规则解析成直链（解析逻辑全部在后端）。
          const resolved = await resolveCrawlerPlay(roomId, target)
          if (resolved.format === 'iframe') {
            message.info(
              resolved.note ||
                '该站点正片需要会员或不允许直接播放，请打开原站查看'
            )
            return
          }
          if (!resolved.url) {
            message.info('没有解析到可播放地址，请打开原站查看')
            return
          }
          playUrl = resolved.url
          headers = resolved.headers
          title = resolved.title || title
          // 站点规则给了多档清晰度时记下档位名，播放器据此出清晰度下拉；
          // 只有一档就不用记。
          const qualities = (resolved.qualities || []).filter(
            (quality) => quality && quality.url && quality.name
          )
          const qualityNames =
            qualities.length > 1 ? qualities.map((quality) => quality.name) : []
          sourceMeta = {
            kind: 'crawler',
            sourceId: target,
            pageUrl: target,
            site: resolved.site,
            ruleId: resolved.ruleId,
            title: resolved.title || item.title,
            headers,
            qualities: qualityNames.length > 0 ? qualityNames : undefined,
            quality:
              qualityNames.length > 0
                ? qualities.find((quality) => quality.url === resolved.url)
                    ?.name || qualityNames[0]
                : undefined,
          }
        }
        const format = detectMediaFormat(playUrl)
        const finalUrl = headers
          ? buildAntileechProxyUrl('cms', playUrl, headers, {
              force: true,
              relative: true,
            })
          : playUrl
        await addMovie(roomId, {
          url: finalUrl,
          title: title || playUrl,
          cover: item.cover || undefined,
          source: 'mp4',
          format: format !== 'unknown' ? format : undefined,
          directLink: true,
          // 落库的直链带时效签名，播放时要用详情页重新解析一遍规则。
          sourceMeta,
        })
        message.success('影片已添加')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '添加影片失败')
      } finally {
        setAdding('')
      }
    },
    [addMovie, roomId]
  )

  const orderedSites = useMemo(() => {
    const withResult: CrawlerSite[] = []
    const rest: CrawlerSite[] = []
    for (const site of sites) {
      if (
        results[site.id] ||
        siteErrors[site.id] ||
        pending.includes(site.id)
      ) {
        withResult.push(site)
      } else {
        rest.push(site)
      }
    }
    return [...withResult, ...rest]
  }, [pending, results, siteErrors, sites])

  const visibleSites = useMemo(() => {
    if (activeSite === 'all') return orderedSites
    const one = sites.find((site) => site.id === activeSite)
    return one ? [one] : []
  }, [activeSite, orderedSites, sites])

  const totalCount = useMemo(
    () =>
      Object.values(results).reduce(
        (sum, result) => sum + (result.items?.length || 0),
        0
      ),
    [results]
  )

  const resultCountFor = (siteId: string) => results[siteId]?.items?.length || 0
  const searching = pending.length > 0

  // 正在选集的那条结果。重新搜索后结果可能没了，这时自然回到列表。
  const picking = (() => {
    for (const site of sites) {
      const item = results[site.id]?.items?.find((entry) => itemKey(site.id, entry) === pickerKey)
      if (item?.groups?.length) return { siteId: site.id, item, groups: item.groups }
    }
    return null
  })()
  const groupIndex = picking ? Math.min(groupChoice[pickerKey] || 0, picking.groups.length - 1) : 0

  const renderItem = (siteId: string, item: CrawlerSearchItem) => {
    const key = itemKey(siteId, item)
    const groups = item.groups || []
    const hasGroups = groups.length > 0
    const busy = adding === key
    return (
      <div key={key} className="md-hit">
        <span className="md-hit-c" aria-hidden="true">
          {item.cover ? <img src={item.cover} alt="" referrerPolicy="no-referrer" loading="lazy" /> : <Icon name="movie_f" />}
        </span>
        <div className="md-hit-m">
          <b>{item.title}</b>
          <p>{[
            item.author,
            item.duration,
            hasGroups
              ? `${groups.length} 条线路，${groups.reduce((sum, group) => sum + group.episodes.length, 0)} 集`
              : pickPlayableUrl(item) ? '可播放直链' : '需解析',
          ].filter(Boolean).join('，')}</p>
          {item.description && <p data-clamp="">{item.description}</p>}
          <div className="md-hit-a">
            <PillBtn primary disabled={busy} aria-label={`${hasGroups ? '选集' : '加入片单'} ${item.title}`}
              onClick={() => { if (hasGroups) setPickerKey(key); else void handleAdd(siteId, item) }}>
              {busy ? '正在添加' : hasGroups ? '选集' : '加入'}
            </PillBtn>
            <IconBtn icon="language" label={`打开原站 ${item.title}`} onClick={() => window.open(item.url, '_blank', 'noopener')} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <Sheet
      open={open}
      title={challenge ? `${challenge.name} 人机验证` : picking ? picking.item.title : '全网搜片'}
      page={challenge ? `verify:${challenge.info.id}` : picking ? pickerKey : ''}
      height="88%"
      onClose={closeSearch}
      onBack={challenge ? dismissChallenge : picking ? () => setPickerKey('') : undefined}
      bodyRef={challenge || picking ? undefined : bindResultScroll}
      onBodyScroll={challenge || picking ? undefined : (top) => { scrollTopRef.current = top }}
      top={!picking && (
        <>
          <SearchBar
            value={keyword}
            placeholder="输入片名，在全部站点中搜索"
            busy={searching}
            disabled={!keyword.trim() || sites.length === 0}
            onChange={setKeyword}
            onSearch={() => void runSearch()}
          />
          {!challenge && sites.length > 0 && (
            <div className="md-chips" role="group" aria-label="站点">
              <button type="button" aria-pressed={activeSite === 'all'} onClick={() => setActiveSite('all')}>
                全部站点<small>{totalCount > 0 ? `${totalCount} 条` : sites.length}</small>
              </button>
              {orderedSites.map((site) => (
                <button key={site.id} type="button" aria-pressed={activeSite === site.id} title={site.description || site.site} onClick={() => setActiveSite(site.id)}>
                  {pending.includes(site.id) ? <Spinner /> : siteErrors[site.id] && <Icon name="error_f" />}
                  {siteLabel(site)}
                  {searched && !pending.includes(site.id) && !siteErrors[site.id] && <small>{resultCountFor(site.id)}</small>}
                </button>
              ))}
              <button type="button" disabled={sitesLoading} onClick={() => void loadSites()}>{sitesLoading ? <Spinner /> : <Icon name="refresh" />}刷新站点</button>
            </div>
          )}
        </>
      )}
      foot={challenge && (
        <SheetFoot status={challengeError ? <span className="mx-st-bad">{challengeError}</span> : '完成验证后点“我已完成”，会继续搜索'}>
          <Btn
            onClick={() => {
              const frame = iframeRef.current
              if (!frame) return
              const joiner = challenge.info.proxyUrl.includes('?')
                ? '&'
                : '?'
              frame.src = `${challenge.info.proxyUrl}${joiner}_r=${Date.now()}`
            }}
          >
            刷新
          </Btn>
          {isBridged && <Btn onClick={() => window.open(logicalProxyUrl, '_blank', 'noopener')}>外部打开</Btn>}
          <Btn primary busy={verifying} disabled={verifying} onClick={() => void handleVerify()}>{verifying ? '正在验证' : '我已完成'}</Btn>
        </SheetFoot>
      )}
    >
      {challenge ? (
        <div className="md-verify">
          <Note>
            {challenge.info.note || '请在下方页面完成验证（如拖动滑块、输入验证码）。'}
            {isBridged && '当前通过安全连接桥访问，若验证页无法加载请点击外部浏览器打开。'}
          </Note>
          <iframe
            ref={iframeRef}
            title="人机验证"
            src={challenge.info.proxyUrl}
            sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"
            className="md-frame"
          />
        </div>
      ) : picking ? (
        <>
          {picking.groups.length > 1 && (
            <div className="md-chips" role="group" aria-label="线路">
              {picking.groups.map((group, index) => (
                <button
                  key={`${group.name}-${index}`}
                  type="button"
                  aria-pressed={index === groupIndex}
                  onClick={() =>
                    setGroupChoice((prev) => ({
                      ...prev,
                      [pickerKey]: index,
                    }))
                  }
                >
                  {group.name}<small>{group.episodes.length}</small>
                </button>
              ))}
            </div>
          )}
          <div className="md-eps" data-tight="">
            {picking.groups[groupIndex].episodes.map((episode) => {
              const busy = adding === `${pickerKey}#${episode.url}`
              return (
                <button key={episode.url} type="button" className="md-ep" disabled={busy} title={episode.name} onClick={() => void handleAdd(picking.siteId, picking.item, episode)}>
                  {busy ? <Spinner /> : episode.name}
                </button>
              )
            })}
          </div>
        </>
      ) : sites.length === 0 ? (
        sitesLoading ? <Loading>正在读取站点规则</Loading>
          : sitesError ? <Failed onRetry={() => void loadSites()}>{sitesError}</Failed>
          : <Empty icon="language" sub="请联系管理员在管理页导入规则包" action="重新读取" onAction={() => void loadSites()}>还没有可用的站点规则</Empty>
      ) : !searched ? (
        <Empty sub="会同时在全部可用站点搜索">输入片名开始搜索</Empty>
      ) : searching && totalCount === 0 && Object.keys(siteErrors).length === 0 ? (
        <Loading>{`正在搜索 ${pending.length} 个站点`}</Loading>
      ) : totalCount === 0 && !searching ? (
        <>
          <Empty>没有搜到结果</Empty>
          {Object.entries(siteErrors).map(([siteId, error]) => (
            <Note key={siteId}>{`${siteNameMap[siteId] || siteId}：${error}`}</Note>
          ))}
        </>
      ) : (
        visibleSites.map((site) => {
          const result = results[site.id]
          const error = siteErrors[site.id]
          const loading = pending.includes(site.id)
          // 全部站点里只列有结果的、出错的和还在搜的；单看一个站点时总是显示
          if (activeSite === 'all' && !loading && !error && !result) return null
          return (
            <section key={site.id}>
              <SmallTitle>
                {siteLabel(site)}{' '}
                {loading ? '正在搜索' : error ? '' : `${result?.items?.length || 0} 条${
                  result?.tookMs ? `，${(result.tookMs / 1000).toFixed(1)} 秒` : ''
                }${result?.repaired ? '，规则已自动修复' : ''}`}
              </SmallTitle>
              {error && <Note role="alert"><span className="mx-st-bad">{error}</span></Note>}
              {result?.warnings?.map((warning) => <Note key={warning}>{warning}</Note>)}
              {(result?.items?.length ?? 0) > 0 && <Card>{result!.items!.map((item) => renderItem(site.id, item))}</Card>}
            </section>
          )
        })
      )}
    </Sheet>
  )
}
