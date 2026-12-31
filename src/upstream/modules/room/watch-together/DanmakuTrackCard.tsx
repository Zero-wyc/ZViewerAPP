import { useState, useRef } from 'react'
import { Switch } from '@/components/ui/Switch'
import { message } from '@/components/ui/message'
import { Sheet } from '../../../../mobile/miuix/layers'
import { Card, IconBtn, InputRow, Note, Row, RowMain, SliderRow, SmallTitle, Spinner } from '../../../../mobile/miuix/ui'
import { DanmakuSearchModal } from './DanmakuSearchModal'
import { useDanmakuStore } from '@/store/danmakuStore'
import { useRoomStore } from '@/store/roomStore'
import { extractMediaTitle } from '@/lib/mediaTitleParser'
import { getDanmakuEpisodes, fetchDanmaku } from '@/modules/danmaku/api'
import { MAX_LOCAL_DANMAKU_BYTES, parseLocalDanmaku } from '@/modules/danmaku/localImport'
import type { DanmakuSource } from '@/modules/danmaku/types'

const BV_REGEX = /^BV[0-9A-Za-z]{10}$/

const MAX_OFFSET_SECONDS = 60 // Slider 范围为 ±60s

function formatOffset(offset: number): string {
  const sign = offset > 0 ? '+' : offset < 0 ? '-' : ''
  const abs = Math.round(Math.abs(offset))
  const minutes = Math.floor(abs / 60)
  const seconds = abs - minutes * 60
  const secStr = String(seconds).padStart(2, '0')
  if (minutes === 0) {
    return `${sign}${seconds}s`
  }
  return `${sign}${minutes}m${secStr}s`
}

const SOURCE_LABELS: Record<DanmakuSource, string> = {
  'bilibili-video': 'B站视频',
  'bilibili-bangumi': 'B站番剧',
  bahamut: '巴哈',
  dandanplay: '弹弹',
  local: '本地',
}

export function DanmakuTrackCard() {
  const tracks = useDanmakuStore((state) => state.tracks)
  const addTrack = useDanmakuStore((state) => state.addTrack)
  const removeTrack = useDanmakuStore((state) => state.removeTrack)
  const updateTrackOffset = useDanmakuStore((state) => state.updateTrackOffset)
  const toggleTrackHidden = useDanmakuStore((state) => state.toggleTrackHidden)

  const [searchOpen, setSearchOpen] = useState(false)
  const [danmakuSource, setDanmakuSource] =
    useState<DanmakuSource>('bilibili-video')
  const [bvInput, setBvInput] = useState('')
  const [bvLoading, setBvLoading] = useState(false)
  const [modalInitialKeyword, setModalInitialKeyword] = useState<
    string | undefined
  >(undefined)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const editing = tracks.find((track) => track.trackId === editingId)

  /** 导入本地弹幕文件（B站 XML / B站 JSON / dandanplay JSON） */
  const handleImportFile = async (file: File) => {
    setImporting(true)
    try {
      if (file.size > MAX_LOCAL_DANMAKU_BYTES) throw new Error('弹幕文件不能超过 5 MB')
      const currentRoomId = useDanmakuStore.getState().roomId
      const text = await file.text()
      if (useDanmakuStore.getState().roomId !== currentRoomId) return
      const { items, truncated } = parseLocalDanmaku(text, file.name)
      // trackId 用时间戳保证唯一：同一文件可多次导入不同副本
      const trackId = `local:${crypto.randomUUID()}`
      await addTrack(trackId, file.name, 'local', items, 0)
      if (useDanmakuStore.getState().roomId !== currentRoomId) return
      setAdding(false)
      message.success(
        `${useDanmakuStore.getState().roomId ? '已保存到房间' : '已导入本机'}「${file.name}」弹幕轨道（共 ${items.length} 条${
          truncated > 0 ? `，超出上限截断 ${truncated} 条` : ''
        }）`
      )
    } catch (err) {
      console.error('[DanmakuTrackCard] local import error:', err)
      message.error(err instanceof Error ? err.message : '导入本地弹幕失败')
    } finally {
      setImporting(false)
    }
  }

  const handleQuickAddBv = async () => {
    const bvid = bvInput.trim()
    if (!BV_REGEX.test(bvid)) {
      message.warning('请输入正确的 BV 号（如 BV1xx411c7mD）')
      return
    }

    setBvLoading(true)
    try {
      const episodes = await getDanmakuEpisodes('bilibili-video', bvid)
      if (episodes.length === 0) {
        message.info('未找到可用集数')
        return
      }
      if (episodes.length === 1) {
        // 单集：直接获取弹幕并添加
        const episode = episodes[0]
        const trackId = `bilibili-video:${episode.id}`
        if (tracks.some((t) => t.trackId === trackId)) {
          message.warning('该弹幕轨道已存在')
          return
        }
        const items = await fetchDanmaku('bilibili-video', episode)
        await addTrack(trackId, episode.title, 'bilibili-video', items, 0)
        message.success(
          `已添加 ${episode.title} 弹幕轨道（共 ${items.length} 条）`
        )
        setBvInput('')
        setAdding(false)
      } else {
        // 多集：打开搜索弹窗预填 BV 号并自动搜索
        setModalInitialKeyword(bvid)
        setDanmakuSource('bilibili-video')
        setAdding(false)
        setSearchOpen(true)
        setBvInput('')
      }
    } catch (err) {
      console.error('[DanmakuTrackCard] BV add error:', err)
      message.error(err instanceof Error ? err.message : '添加弹幕轨道失败')
    } finally {
      setBvLoading(false)
    }
  }

  /**
   * 从当前播放影片的文件名解析影视名，作为搜索弹窗的默认关键词。
   *
   * 挂载源（server-files/webdav/emby 等）的 movie.title 通常就是原始
   * 文件名（含发布组/分辨率/编码噪声），直接搜索命中率极低；经
   * extractMediaTitle 提炼后得到「影视名」，弹幕站点命中率显著更高。
   * B站 源的 title 是官方标题，同样适用（解析器对正常标题是幂等的）。
   *
   * @returns 解析结果；无当前影片或解析为空时返回 undefined（不预填）
   */
  const resolveDefaultKeyword = (): string | undefined => {
    const { currentMovieId, movies } = useRoomStore.getState()
    if (currentMovieId == null) return undefined
    const movie = movies.find((m) => m.id === currentMovieId)
    if (!movie) return undefined
    // 优先用 title（添加时已从文件名提炼），fallback 到 path/url 的文件名
    const source = movie.title || movie.path || movie.url || ''
    if (!source) return undefined
    const parsed = extractMediaTitle(source).trim()
    return parsed || undefined
  }

  const handleOpenSearch = () => {
    setModalInitialKeyword(resolveDefaultKeyword())
    setAdding(false)
    setSearchOpen(true)
  }

  const handleCloseSearch = () => {
    setSearchOpen(false)
    setModalInitialKeyword(undefined)
  }

  return (
    <section aria-label="弹幕轨道" className="mx-root">
      <SmallTitle>弹幕轨道{tracks.length > 0 && ` ${tracks.length}`}</SmallTitle>
      <Card>
        {tracks.map((track) => (
          <div className="mx-split" key={track.trackId}>
            <button type="button" className="mx-row" onClick={() => setEditingId(track.trackId)}>
              <RowMain
                title={track.label}
                sub={[
                  SOURCE_LABELS[track.source],
                  `${track.items.length} 条`,
                  track.offset !== 0 && `偏移 ${formatOffset(track.offset)}`,
                ].filter(Boolean).join('，')}
              />
            </button>
            <Switch
              aria-label={`显示 ${track.label}`}
              checked={!track.hidden}
              onChange={() => void toggleTrackHidden(track.trackId)}
            />
          </div>
        ))}
        <Row title="添加弹幕轨道" primary onClick={() => setAdding(true)} />
      </Card>

      {/* 选文件期间弹层可能收起，输入框放在外面，不随它卸载 */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".xml,.json,application/xml,text/xml,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void handleImportFile(file)
          // 允许连续选择同一文件（不触发 onChange 的浏览器默认去重）
          e.target.value = ''
        }}
      />

      <Sheet open={adding} title="添加弹幕轨道" onClose={() => setAdding(false)}>
        <form
          className="rm-toolbar"
          onSubmit={(e) => {
            e.preventDefault()
            if (bvInput.trim() && !bvLoading) void handleQuickAddBv()
          }}
        >
          <label className="mx-field">
            <input
              value={bvInput}
              aria-label="BV 号"
              placeholder="输入 BV 号快速添加"
              autoCapitalize="none"
              spellCheck={false}
              disabled={bvLoading}
              onChange={(e) => setBvInput(e.target.value)}
            />
          </label>
          <IconBtn type="submit" icon="add" label="添加这个 BV 号" spinning={bvLoading} disabled={!bvInput.trim() || bvLoading} />
        </form>
        <Card>
          <Row title="搜索弹幕" sub="B站视频和番剧、巴哈、弹弹" arrow onClick={handleOpenSearch} />
          <Row
            title={importing ? '正在导入' : '导入本地文件'}
            sub="B站 XML 或 JSON、弹弹 JSON，不超过 5 MB"
            value={importing ? <Spinner /> : undefined}
            arrow
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
          />
        </Card>
      </Sheet>

      <Sheet open={Boolean(editing)} title="弹幕轨道" onClose={() => setEditingId(null)}>
        {editing && (
          <>
            <Card>
              <Row title={editing.label} sub={`${SOURCE_LABELS[editing.source]}，共 ${editing.items.length} 条弹幕`} />
            </Card>
            <SmallTitle>时间偏移</SmallTitle>
            <Card>
              <SliderRow
                title="偏移"
                value={editing.offset}
                min={-MAX_OFFSET_SECONDS}
                max={MAX_OFFSET_SECONDS}
                format={formatOffset}
                onChange={(v) => void updateTrackOffset(editing.trackId, v)}
              />
              <InputRow
                title="分钟"
                type="number"
                inputMode="numeric"
                step={1}
                min={-999}
                max={999}
                value={String(Math.trunc(editing.offset / 60))}
                onChange={(e) => {
                  const value = e.target.value
                  if (value === '' || value === '-') return
                  const minutes = Number(value)
                  if (Number.isNaN(minutes)) return
                  const seconds = Math.round(
                    editing.offset - Math.trunc(editing.offset / 60) * 60
                  )
                  const clampedMinutes = Math.min(
                    999,
                    Math.max(-999, minutes)
                  )
                  void updateTrackOffset(
                    editing.trackId,
                    clampedMinutes * 60 + seconds
                  )
                }}
                onBlur={(e) => {
                  const value = e.target.value
                  if (value === '' || value === '-') {
                    const seconds = Math.round(
                      editing.offset - Math.trunc(editing.offset / 60) * 60
                    )
                    void updateTrackOffset(editing.trackId, seconds)
                  }
                }}
              />
              <InputRow
                title="秒"
                type="number"
                inputMode="numeric"
                step={1}
                min={-60}
                max={60}
                value={String(Math.round(editing.offset - Math.trunc(editing.offset / 60) * 60))}
                onChange={(e) => {
                  const value = e.target.value
                  if (value === '' || value === '-') return
                  const seconds = Number(value)
                  if (Number.isNaN(seconds)) return
                  const minutes = Math.trunc(editing.offset / 60)
                  void updateTrackOffset(
                    editing.trackId,
                    minutes * 60 + seconds
                  )
                }}
                onBlur={(e) => {
                  const value = e.target.value
                  const minutes = Math.trunc(editing.offset / 60)
                  if (value === '' || value === '-') {
                    void updateTrackOffset(editing.trackId, minutes * 60)
                    return
                  }
                  let seconds = Number(value)
                  if (Number.isNaN(seconds)) return
                  // 将秒数规范化到 [-59, 59]，并向分钟进位
                  let normalizedMinutes = minutes
                  if (seconds >= 60) {
                    normalizedMinutes += Math.floor(seconds / 60)
                    seconds = seconds % 60
                  } else if (seconds <= -60) {
                    normalizedMinutes += Math.ceil(seconds / 60)
                    seconds = seconds % 60
                  }
                  normalizedMinutes = Math.min(
                    999,
                    Math.max(-999, normalizedMinutes)
                  )
                  void updateTrackOffset(
                    editing.trackId,
                    normalizedMinutes * 60 + seconds
                  )
                }}
              />
            </Card>
            <Note>正数让弹幕晚出现，负数让弹幕早出现。</Note>
            {editing.trackId !== 'default' && (
              <Card>
                <Row title="删除这条轨道" danger onClick={() => { setEditingId(null); void removeTrack(editing.trackId) }} />
              </Card>
            )}
          </>
        )}
      </Sheet>

      <DanmakuSearchModal
        open={searchOpen}
        onClose={handleCloseSearch}
        defaultSource={danmakuSource}
        onSourceChange={setDanmakuSource}
        initialKeyword={modalInitialKeyword}
      />
    </section>
  )
}
