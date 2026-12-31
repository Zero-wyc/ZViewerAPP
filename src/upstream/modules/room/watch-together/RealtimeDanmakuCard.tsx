import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FC } from 'react'
import { message } from '@/components/ui/message'
import { Popup, Sheet } from '../../../../mobile/miuix/layers'
import { openPlayerSettings } from '../../../../mobile/miuix/room/playerSettings'
import { useMenu } from '../../../../mobile/miuix/room/useMenu'
import { Card, Icon, PillBtn, Row, RowMain, Seg, SmallTitle } from '../../../../mobile/miuix/ui'
import { useDanmakuStore } from '@/store/danmakuStore'
import type { DanmakuItem } from '@/modules/danmaku/types'
import { useRoomStore } from '@/store/roomStore'
import { formatDuration } from '@/lib/utils'

const WINDOW_SIZE = 5 // 秒，用于当前时间高亮范围
const AUTO_SCROLL_RESUME_MS = 2000

// 每行固定 44：整行可点，虚拟滚动也按它计算
const ITEM_HEIGHT = 44
// 上下缓冲行数，避免快速滚动时出现白边
const OVERSCAN = 8

interface RealtimeDanmakuItem {
  id: string
  trackId: string
  itemId: string
  content: string
  time: number
  actualTime: number
  trackLabel: string
  mode: number
  color: number
}

function getDanmakuTypeLabel(mode: number, color: number): string {
  if (mode === 5) return '顶部'
  if (mode === 4) return '底部'
  if (color !== 16777215) return '彩色'
  return '滚动'
}

/** 一条弹幕。点开后可看全文、来源，屏蔽或删除。 */
const DanmakuListItem: FC<{
  item: RealtimeDanmakuItem
  isHighlighted: boolean
  isBlocked: boolean
  onOpen: (item: RealtimeDanmakuItem, event: { currentTarget: HTMLElement }) => void
}> = memo(function DanmakuListItem({ item, isHighlighted, isBlocked, onOpen }) {
  return (
    <button
      type="button"
      className="rm-dm"
      data-now={isHighlighted ? '' : undefined}
      data-blocked={isBlocked ? '' : undefined}
      onClick={(event) => onOpen(item, event)}
    >
      <time className="mx-tnum">{formatDuration(item.actualTime)}</time>
      <span className="mx-ell">{item.content}</span>
      {isBlocked && <small>已屏蔽</small>}
    </button>
  )
})

interface VirtualRange {
  start: number
  end: number
  totalHeight: number
  topPadding: number
  bottomPadding: number
}

/**
 * 固定高度虚拟滚动核心逻辑。
 *
 * 只渲染视口内 + 上下缓冲区的节点，将 5000+ 条弹幕的 DOM 节点数量
 * 控制在固定几十条，避免大量 DOM 导致的渲染与滚动卡顿。
 */
function useVirtualList(
  itemCount: number,
  itemHeight: number,
  listRef: React.RefObject<HTMLDivElement>,
  overscan = OVERSCAN
) {
  const [listHeight, setListHeight] = useState(320)
  const [scrollTop, setScrollTop] = useState(0)

  useEffect(() => {
    const el = listRef.current
    if (!el) return

    const updateHeight = () => {
      const height = el.clientHeight
      if (height > 0) setListHeight(height)
    }
    updateHeight()

    const observer = new ResizeObserver(updateHeight)
    observer.observe(el)
    return () => observer.disconnect()
  }, [listRef])

  const range: VirtualRange = useMemo(() => {
    const totalHeight = itemCount * itemHeight
    const start = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan)
    const visibleCount = Math.ceil(listHeight / itemHeight)
    const end = Math.min(itemCount, start + visibleCount + overscan * 2)
    return {
      start,
      end,
      totalHeight,
      topPadding: start * itemHeight,
      bottomPadding: Math.max(0, (itemCount - end) * itemHeight),
    }
  }, [itemCount, itemHeight, listHeight, scrollTop, overscan])

  const onScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop)
  }, [])

  return { ...range, scrollTop, onScroll, listHeight }
}

export function RealtimeDanmakuCard() {
  const tracks = useDanmakuStore((state) => state.tracks)
  const blockKeywords = useDanmakuStore((state) => state.blockKeywords)
  const addBlockKeyword = useDanmakuStore((state) => state.addBlockKeyword)
  const removeBlockKeyword = useDanmakuStore(
    (state) => state.removeBlockKeyword
  )
  const removeTrackItem = useDanmakuStore((state) => state.removeTrackItem)
  const restoreTrackItem = useDanmakuStore((state) => state.restoreTrackItem)
  const addDeletedLog = useDanmakuStore((state) => state.addDeletedLog)
  const removeDeletedLog = useDanmakuStore((state) => state.removeDeletedLog)
  const clearDeletedLog = useDanmakuStore((state) => state.clearDeletedLog)
  const deletedLog = useDanmakuStore((state) => state.deletedLog)
  const triggerDanmakuRefresh = useDanmakuStore(
    (state) => state.triggerDanmakuRefresh
  )
  // currentTime 降为整数秒，避免房主广播频率（0.5-1s）中浮点变化每秒触发重渲染。
  const rawCurrentTime = useRoomStore(
    (state) => state.watchTogether.currentTime
  )
  const currentTime = Math.floor(rawCurrentTime)

  const listRef = useRef<HTMLDivElement>(null)
  const [isUserScrolling, setIsUserScrolling] = useState(false)
  const [manageModalOpen, setManageModalOpen] = useState(false)
  const [manageTab, setManageTab] = useState<'blocked' | 'deleted'>('blocked')
  const [searchQuery, setSearchQuery] = useState('')
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const programmaticScrollRef = useRef(false)
  const menu = useMenu()
  const [picked, setPicked] = useState<RealtimeDanmakuItem | null>(null)

  // allDanmaku 只依赖 tracks（低频变化），不依赖 currentTime
  const allDanmaku = useMemo<RealtimeDanmakuItem[]>(() => {
    const list: RealtimeDanmakuItem[] = []
    tracks.forEach((track) => {
      if (track.hidden) return
      track.items.forEach((item) => {
        list.push({
          id: `${track.trackId}-${item.id}`,
          trackId: track.trackId,
          itemId: item.id,
          content: item.content,
          time: item.time,
          actualTime: item.time + track.offset,
          trackLabel: track.label,
          mode: item.mode ?? 1,
          color: item.color ?? 16777215,
        })
      })
    })
    return list.sort((a, b) => a.actualTime - b.actualTime)
  }, [tracks])

  const filteredDanmaku = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return allDanmaku
    return allDanmaku.filter((item) => {
      if (item.content.toLowerCase().includes(query)) return true
      if (item.trackLabel.toLowerCase().includes(query)) return true
      if (formatDuration(item.actualTime).includes(query)) return true
      return false
    })
  }, [allDanmaku, searchQuery])

  const searching = searchQuery.trim() !== ''
  const shown = searching ? filteredDanmaku : allDanmaku
  const activeIndex = useMemo(() => {
    if (allDanmaku.length === 0) return -1
    let best = 0
    let bestDiff = Math.abs(allDanmaku[0].actualTime - currentTime)
    for (let i = 1; i < allDanmaku.length; i++) {
      const diff = Math.abs(allDanmaku[i].actualTime - currentTime)
      if (diff < bestDiff) {
        best = i
        bestDiff = diff
      }
    }
    return best
  }, [allDanmaku, currentTime])

  const {
    start: visibleStart,
    end: visibleEnd,
    totalHeight,
    topPadding,
    bottomPadding,
    onScroll: handleVirtualScroll,
    listHeight,
  } = useVirtualList(shown.length, ITEM_HEIGHT, listRef)

  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      handleVirtualScroll(e)
      if (programmaticScrollRef.current) return
      setIsUserScrolling(true)
      if (resumeTimerRef.current) {
        clearTimeout(resumeTimerRef.current)
      }
      resumeTimerRef.current = setTimeout(() => {
        setIsUserScrolling(false)
      }, AUTO_SCROLL_RESUME_MS)
    },
    [handleVirtualScroll]
  )

  useEffect(() => {
    return () => {
      if (resumeTimerRef.current) {
        clearTimeout(resumeTimerRef.current)
      }
    }
  }, [])

  // 自动滚动：将当前高亮项保持在列表可视区域中央。
  // 使用虚拟滚动后不再依赖 itemRefs，直接按索引计算 scrollTop。
  useEffect(() => {
    if (searching || activeIndex < 0 || isUserScrolling || !listRef.current) return
    const list = listRef.current
    const targetScrollTop =
      activeIndex * ITEM_HEIGHT -
      listHeight / 2 +
      ITEM_HEIGHT / 2
    const clamped = Math.max(
      0,
      Math.min(targetScrollTop, totalHeight - listHeight)
    )
    if (Math.abs(list.scrollTop - clamped) <= 2) return

    programmaticScrollRef.current = true
    list.scrollTop = clamped
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false
    })
  }, [searching, activeIndex, isUserScrolling, listHeight, totalHeight])

  const visibleDanmaku = useMemo(
    () => shown.slice(visibleStart, visibleEnd),
    [shown, visibleStart, visibleEnd]
  )
  const openItem = useCallback(
    (item: RealtimeDanmakuItem, event: { currentTarget: HTMLElement }) => {
      setPicked(item)
      menu.show(event)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show 只写 ref 和 state
    []
  )

  const handleBlock = useCallback(
    (content: string) => {
      if (blockKeywords.includes(content)) {
        void removeBlockKeyword(content)
        message.info('已取消屏蔽该内容')
      } else {
        void addBlockKeyword(content)
        message.success('已屏蔽该内容关键词')
      }
      triggerDanmakuRefresh()
    },
    [blockKeywords, addBlockKeyword, removeBlockKeyword, triggerDanmakuRefresh]
  )

  const handleDelete = useCallback(
    (trackId: string, itemId: string) => {
      const track = tracks.find((t) => t.trackId === trackId)
      const item = track?.items.find((i) => i.id === itemId)
      if (track && item) {
        void addDeletedLog({ trackId, trackLabel: track.label, item })
      }
      // removeTrackItem 内部会自动触发 refreshSignal，播放器弹幕层会立即清屏重载
      removeTrackItem(trackId, itemId)
      message.success('已删除该弹幕（本地生效）')
    },
    [tracks, addDeletedLog, removeTrackItem]
  )

  const handleRestore = useCallback(
    (trackId: string, item: DanmakuItem) => {
      // restoreTrackItem 内部会自动触发 refreshSignal
      restoreTrackItem(trackId, item)
      void removeDeletedLog(trackId, item.id)
      message.success('已恢复该弹幕')
    },
    [restoreTrackItem, removeDeletedLog]
  )

  const pickedBlocked = picked !== null && blockKeywords.includes(picked.content)
  const managed = blockKeywords.length + deletedLog.length
  const openManage = () => {
    setManageTab(blockKeywords.length > 0 || deletedLog.length === 0 ? 'blocked' : 'deleted')
    setManageModalOpen(true)
  }

  return (
    <section aria-label="实时弹幕" className="mx-root">
      <Card>
        <Row title="弹幕显示设置" arrow onClick={() => openPlayerSettings('danmaku')} />
        <Row title="已屏蔽和已删除的弹幕" value={managed > 0 ? `${managed} 条` : '没有'} arrow onClick={openManage} />
      </Card>
      <SmallTitle>实时弹幕{allDanmaku.length > 0 && ` ${allDanmaku.length}`}</SmallTitle>
      <div className="rm-toolbar">
        <label className="mx-field mx-search">
          <Icon name="search" />
          <input
            type="search"
            value={searchQuery}
            aria-label="搜索弹幕"
            placeholder="搜内容、轨道或时间，如 01:23"
            onChange={(e) => {
              setSearchQuery(e.target.value)
              if (listRef.current) listRef.current.scrollTop = 0
            }}
          />
        </label>
      </div>
      <Card>
        <div ref={listRef} onScroll={handleScroll} className="rm-dm-list" data-empty={shown.length === 0 ? '' : undefined}>
          {shown.length === 0 ? (
            <div className="mx-empty">{searching ? '没有匹配的弹幕' : '还没有弹幕'}</div>
          ) : (
            <div style={{ paddingTop: topPadding, paddingBottom: bottomPadding, height: totalHeight, boxSizing: 'border-box' }}>
              {visibleDanmaku.map((item) => (
                <DanmakuListItem
                  key={item.id}
                  item={item}
                  isHighlighted={Math.abs(item.actualTime - currentTime) <= WINDOW_SIZE}
                  isBlocked={blockKeywords.includes(item.content)}
                  onOpen={openItem}
                />
              ))}
            </div>
          )}
        </div>
      </Card>

      <Popup
        open={menu.open}
        anchor={menu.anchor}
        fit="content"
        onClose={menu.hide}
        items={picked ? [
          { key: 'info', title: picked.content, sub: `${formatDuration(picked.actualTime)}，${picked.trackLabel}，${getDanmakuTypeLabel(picked.mode, picked.color)}`, disabled: true, onSelect: () => {} },
          { key: 'block', title: pickedBlocked ? '取消屏蔽' : '屏蔽这条内容', onSelect: () => handleBlock(picked.content) },
          { key: 'delete', title: '删除', sub: '只在本机生效', danger: true, onSelect: () => handleDelete(picked.trackId, picked.itemId) },
        ] : []}
      />

      <Sheet open={manageModalOpen} title="弹幕管理" onClose={() => setManageModalOpen(false)}>
        <div className="mx-inset">
          <Seg<'blocked' | 'deleted'>
            label="弹幕管理"
            value={manageTab}
            onChange={setManageTab}
            options={[
              { value: 'blocked', label: `已屏蔽 ${blockKeywords.length}` },
              { value: 'deleted', label: `已删除 ${deletedLog.length}` },
            ]}
          />
        </div>
        {manageTab === 'blocked' ? (
          blockKeywords.length === 0 ? <div className="mx-empty">没有屏蔽的内容</div> : (
            <Card>
              {blockKeywords.map((kw) => (
                <Row
                  key={kw}
                  title={kw}
                  end={<PillBtn aria-label={`取消屏蔽 ${kw}`} onClick={() => { void removeBlockKeyword(kw); triggerDanmakuRefresh() }}>取消屏蔽</PillBtn>}
                />
              ))}
            </Card>
          )
        ) : deletedLog.length === 0 ? <div className="mx-empty">没有删除的弹幕</div> : (
          <>
            <Card>
              {deletedLog.map((entry) => (
                <div className="mx-row" key={`${entry.trackId}-${entry.item.id}`}>
                  <RowMain title={entry.item.content} sub={`${formatDuration(entry.item.time)}，${entry.trackLabel}`} />
                  <PillBtn aria-label={`恢复 ${entry.item.content}`} onClick={() => handleRestore(entry.trackId, entry.item)}>恢复</PillBtn>
                </div>
              ))}
            </Card>
            <Card>
              <Row title="清空删除记录" danger onClick={() => { void clearDeletedLog(); message.success('已清空删除记录') }} />
            </Card>
          </>
        )}
      </Sheet>
    </section>
  )
}
