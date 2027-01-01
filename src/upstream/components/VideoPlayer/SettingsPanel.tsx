import { useRef, useState } from 'react'
import { Card, Icon, IconBtn, Note, Row, Seg, SliderRow, SmallTitle, Spinner, SwitchRow } from '../../../mobile/miuix/ui'
import { FontPickerPanel } from '@/components/ui/FontPicker'
import { BUNDLED_FONT_OPTIONS, resolveFontChoice } from '@/lib/app-fonts'
import type { SubtitleTrack, EmbeddedTrackInfo } from '@/hooks/useSubtitles'
import type { SubtitleRendererPreference } from '@/lib/subtitle-renderer-support'
import { subtitleFontCandidates } from '@/modules/subtitles/ass-font-override'
import { MAOKEN_ZHUYUAN, isMaokenZhuyuan } from '@/modules/subtitles/bundled-subtitle-fonts'
import {
  SUBTITLE_FONT_SCALE_DEFAULT,
  SUBTITLE_FONT_SCALE_MAX,
  SUBTITLE_FONT_SCALE_MIN,
} from '@/modules/subtitles/render-metrics'
import { SettingsDialog } from './SettingsDialog'
import { MobileDanmakuSettings } from './MobileDanmakuSettings'
import { SubtitleBrowser } from './SubtitleBrowser'
import { DEFAULT_DANMAKU_STYLE } from '@/store/danmakuStore'
import type {
  DanmakuStyleState,
  DanmakuTypeFilters,
  DanmakuAdvancedStyle,
} from '@/store/danmakuStore'

/** 弹幕默认字体栈（FontPickerPanel 的「默认」项映射值） */
const DANMAKU_DEFAULT_FONT = DEFAULT_DANMAKU_STYLE.advanced.fontFamily

interface SettingsPanelProps {
  isHost: boolean
  /** 打开时先显示哪一页 */
  initialTab?: 'subtitle' | 'danmaku'
  onClose: () => void
  danmakuStyle?: DanmakuStyleState
  subtitleEnabled?: boolean
  subtitleTracks?: SubtitleTrack[]
  activeTrackIndex?: number
  /** 字幕渲染器偏好：libass（默认）/ 兼容模式（HTML） */
  subtitleRendererPreference?: SubtitleRendererPreference
  /** 当前环境是否支持 libass（false 时提示已回退） */
  subtitleLibassSupported?: boolean
  subtitleLibassFont?: string | null
  /** 字幕字号：画面高度百分比（2~12） */
  subtitleFontScale?: number
  subtitleOffset?: number
  subtitleShiftX?: number
  subtitleShiftY?: number
  subtitleStrokeWidth?: number
  subtitleShadowBlur?: number
  subtitleFontFamily?: string
  browseMovieId?: number
  onToggleSubtitles?: (enabled: boolean) => void
  onSelectSubtitleTrack?: (index: number) => void
  onAddSubtitleUrl?: (url: string, label?: string) => void
  onAddSubtitleFile?: (file: File) => void
  onAddSubtitleContent?: (
    content: string,
    filename: string,
    format: string
  ) => void
  onChangeSubtitleRendererPreference?: (
    next: SubtitleRendererPreference
  ) => void
  onChangeSubtitleFontScale?: (scale: number) => void
  onChangeSubtitleOffset?: (offset: number) => void
  onChangeSubtitleShiftX?: (shiftX: number) => void
  onChangeSubtitleShiftY?: (shiftY: number) => void
  onChangeSubtitleStrokeWidth?: (strokeWidth: number) => void
  onChangeSubtitleShadowBlur?: (shadowBlur: number) => void
  onChangeSubtitleFontFamily?: (fontFamily: string) => void
  onAutoSearchSubtitles?: () => Promise<number>
  canAutoSearchSubtitles?: boolean
  canLoadEmbeddedSubtitles?: boolean
  /** 列出视频文件的内嵌字幕轨道（仅探测，不提取）。 */
  onListEmbeddedTracks?: () => Promise<EmbeddedTrackInfo[]>
  /** 提取指定一条内嵌字幕轨道并加入播放。 */
  onExtractEmbeddedTrack?: (track: EmbeddedTrackInfo) => Promise<number>
  onDanmakuStyleChange?: (updates: Partial<DanmakuStyleState>) => void
  onDanmakuFilterChange?: (updates: Partial<DanmakuTypeFilters>) => void
  onDanmakuAdvancedChange?: (updates: Partial<DanmakuAdvancedStyle>) => void
  onResetDanmakuStyle?: () => void
}

/**
 * 播放设置：字幕（启用 / 轨道 / 加载 / 渲染 / 样式）与弹幕显示两个页签。
 * 加载字幕只有房主可见，观众的字幕来自房主广播。字体、目录浏览是下一级页面。
 */
export function SettingsPanel(props: SettingsPanelProps) {
  const {
    isHost,
    initialTab = 'danmaku',
    onClose,
    danmakuStyle,
    subtitleEnabled,
    subtitleTracks,
    activeTrackIndex,
    subtitleRendererPreference,
    subtitleLibassSupported,
    subtitleLibassFont,
    subtitleFontScale,
    subtitleOffset,
    subtitleShiftX,
    subtitleShiftY,
    subtitleStrokeWidth,
    subtitleShadowBlur,
    subtitleFontFamily,
    browseMovieId,
    onToggleSubtitles,
    onSelectSubtitleTrack,
    onAddSubtitleUrl,
    onAddSubtitleFile,
    onAddSubtitleContent,
    onChangeSubtitleRendererPreference,
    onChangeSubtitleFontScale,
    onChangeSubtitleOffset,
    onChangeSubtitleShiftX,
    onChangeSubtitleShiftY,
    onChangeSubtitleStrokeWidth,
    onChangeSubtitleShadowBlur,
    onChangeSubtitleFontFamily,
    onAutoSearchSubtitles,
    canAutoSearchSubtitles,
    canLoadEmbeddedSubtitles,
    onListEmbeddedTracks,
    onExtractEmbeddedTrack,
    onDanmakuStyleChange,
    onDanmakuFilterChange,
    onDanmakuAdvancedChange,
    onResetDanmakuStyle,
  } = props

  /** 是否勾选兼容模式（用内置 HTML 渲染） */
  const compatMode = subtitleRendererPreference === 'compat'
  const [settingsTab, setSettingsTab] = useState(initialTab)
  const [fontPanelOpen, setFontPanelOpen] = useState(false)
  const [subtitleUrlInput, setSubtitleUrlInput] = useState('')
  const [autoSearching, setAutoSearching] = useState(false)
  const [autoSearchMsg, setAutoSearchMsg] = useState('')
  const [embeddedLoading, setEmbeddedLoading] = useState(false)
  const [embeddedMsg, setEmbeddedMsg] = useState('')
  const [embeddedTracks, setEmbeddedTracks] = useState<EmbeddedTrackInfo[]>([])
  const [embeddedListLoading, setEmbeddedListLoading] = useState(false)
  const [extractingIndex, setExtractingIndex] = useState<number | null>(null)
  const [browserOpen, setBrowserOpen] = useState(false)
  const subtitleFileInputRef = useRef<HTMLInputElement>(null)

  // 弹幕/字幕视图由 Tab 决定（观众同样拥有字幕设置 Tab，仅少加载类功能）
  const isDanmakuView = !!danmakuStyle && settingsTab === 'danmaku'
  const isSubtitleView = settingsTab === 'subtitle' || !danmakuStyle
  const showFontPanel = fontPanelOpen
  const showBrowserPanel =
    browserOpen && isSubtitleView && browseMovieId != null
  const subtitleLibassActive = subtitleLibassFont !== undefined
  const fontChoice = resolveFontChoice(subtitleFontFamily)
  const requestedFont = subtitleFontCandidates(fontChoice)[0]
  const requestedFontLabel = isMaokenZhuyuan(requestedFont)
    ? MAOKEN_ZHUYUAN.label
    : BUNDLED_FONT_OPTIONS.find(option => option.value && option.value === fontChoice)?.label ?? requestedFont
  const subtitleFontFallback = requestedFont && subtitleLibassActive &&
    requestedFont.toLowerCase() !== subtitleLibassFont?.toLowerCase() &&
    !(isMaokenZhuyuan(requestedFont) && isMaokenZhuyuan(subtitleLibassFont)) &&
    !(requestedFont.toLowerCase() === 'source han sans sc' && subtitleLibassFont === 'Source Han Sans CN')

  const handleAddSubtitleUrl = () => {
    const url = subtitleUrlInput.trim()
    if (!url) return
    onAddSubtitleUrl?.(url)
    setSubtitleUrlInput('')
  }

  const handleSubtitleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    onAddSubtitleFile?.(file)
    e.target.value = ''
  }

  const handleAutoSearch = async () => {
    if (autoSearching || !onAutoSearchSubtitles) return
    setAutoSearching(true)
    setAutoSearchMsg('')
    try {
      const count = await onAutoSearchSubtitles()
      setAutoSearchMsg(count > 0 ? `找到 ${count} 条字幕` : '未找到字幕')
    } catch {
      setAutoSearchMsg('搜索失败')
    } finally {
      setAutoSearching(false)
      setTimeout(() => setAutoSearchMsg(''), 3000)
    }
  }

  const handleListEmbedded = async () => {
    if (embeddedListLoading || !onListEmbeddedTracks) return
    setEmbeddedListLoading(true)
    setEmbeddedMsg('')
    try {
      const tracks = await onListEmbeddedTracks()
      setEmbeddedTracks(tracks)
      if (tracks.length === 0) setEmbeddedMsg('未检测到内嵌字幕')
    } catch {
      setEmbeddedMsg('检测失败')
    } finally {
      setEmbeddedListLoading(false)
    }
  }

  const handleExtractEmbedded = async (track: EmbeddedTrackInfo) => {
    if (embeddedLoading || !onExtractEmbeddedTrack) return
    setEmbeddedLoading(true)
    setEmbeddedMsg('')
    setExtractingIndex(track.index)
    try {
      const count = await onExtractEmbeddedTrack(track)
      setEmbeddedMsg(count > 0 ? `已提取「${track.label}」` : '提取失败')
    } catch {
      setEmbeddedMsg('提取失败')
    } finally {
      setEmbeddedLoading(false)
      setExtractingIndex(null)
      setTimeout(() => setEmbeddedMsg(''), 3000)
    }
  }

  const title = showFontPanel
    ? `${isDanmakuView ? '弹幕' : '字幕'}字体`
    : showBrowserPanel ? '浏览字幕目录' : '播放设置'
  const backToSettings = () => {
    setFontPanelOpen(false)
    setBrowserOpen(false)
  }
  const signed = (value: number, unit: string) => `${value > 0 ? '+' : ''}${value.toFixed(1)}${unit}`
  const pixels = (value: number) => (value > 0 ? `${value}px` : '无')
  const failed = (text: string) => <span className={text.endsWith('失败') ? 'mx-st-bad' : undefined}>{text}</span>

  const subtitleView = (
    <>
      <Card>
        <SwitchRow title="启用字幕" checked={!!subtitleEnabled} onChange={(e) => onToggleSubtitles?.(e.target.checked)} />
      </Card>
      {subtitleEnabled && (
        <>
          {subtitleTracks && subtitleTracks.length > 0 && (
            <>
              <SmallTitle>字幕轨道</SmallTitle>
              <Card>
                {subtitleTracks.map((track, i) => (
                  <Row
                    key={i}
                    title={track.label}
                    end={i === (activeTrackIndex ?? -1) ? <Icon name="check" className="mx-st-ok" /> : undefined}
                    onClick={() => onSelectSubtitleTrack?.(i)}
                  />
                ))}
              </Card>
            </>
          )}
          {isHost && (
            <>
              <SmallTitle>加载字幕</SmallTitle>
              <form className="rm-toolbar" onSubmit={(e) => { e.preventDefault(); handleAddSubtitleUrl() }}>
                <label className="mx-field">
                  <input
                    type="url"
                    value={subtitleUrlInput}
                    aria-label="字幕链接"
                    placeholder="字幕链接，https://…"
                    autoCapitalize="none"
                    onChange={(e) => setSubtitleUrlInput(e.target.value)}
                  />
                </label>
                <IconBtn type="submit" icon="add" label="加载这个链接" disabled={!subtitleUrlInput.trim()} />
              </form>
              <Card>
                <Row title="上传本地字幕" sub="vtt、srt、ass、ssa、smi、sub" arrow onClick={() => subtitleFileInputRef.current?.click()} />
                {canAutoSearchSubtitles && onAutoSearchSubtitles && (
                  <Row
                    title="自动识别字幕"
                    sub={autoSearching ? '正在搜索' : autoSearchMsg ? failed(autoSearchMsg) : '查找和影片同名的字幕文件'}
                    end={autoSearching ? <Spinner /> : undefined}
                    disabled={autoSearching}
                    onClick={() => void handleAutoSearch()}
                  />
                )}
                {canLoadEmbeddedSubtitles && onListEmbeddedTracks && onExtractEmbeddedTrack && (
                  <Row
                    title="内嵌字幕轨道"
                    sub={embeddedListLoading ? '正在检测' : embeddedMsg ? failed(embeddedMsg) : '检测影片文件里自带的字幕'}
                    end={embeddedListLoading ? <Spinner /> : undefined}
                    disabled={embeddedListLoading || embeddedLoading}
                    onClick={() => void handleListEmbedded()}
                  />
                )}
                {canAutoSearchSubtitles && browseMovieId != null && onAddSubtitleContent && (
                  <Row title="浏览字幕目录" arrow onClick={() => setBrowserOpen(true)} />
                )}
              </Card>
              {embeddedTracks.length > 0 && (
                <>
                  <SmallTitle>可提取的内嵌轨道</SmallTitle>
                  <Card>
                    {embeddedTracks.map((t) => (
                      <Row
                        key={t.index}
                        title={t.label}
                        sub={t.codecName}
                        end={extractingIndex === t.index ? <Spinner /> : undefined}
                        disabled={embeddedLoading}
                        onClick={() => void handleExtractEmbedded(t)}
                      />
                    ))}
                  </Card>
                </>
              )}
            </>
          )}
          <SmallTitle>渲染</SmallTitle>
          <Card>
            {/* 默认 libass，打开即回退到原来的 HTML 实现；环境不支持时锁定为开 */}
            <SwitchRow
              title="兼容模式（HTML 渲染）"
              sub={subtitleLibassSupported === false
                ? <span className="mx-st-bad">当前环境不支持 libass，已回退到兼容模式</span>
                : '字幕显示异常时打开'}
              checked={compatMode || subtitleLibassSupported === false}
              disabled={subtitleLibassSupported === false}
              onChange={(e) =>
                onChangeSubtitleRendererPreference?.(
                  e.target.checked ? 'compat' : 'libass'
                )
              }
            />
          </Card>
          <SmallTitle>样式</SmallTitle>
          <Card>
            <SliderRow
              title="字号"
              disabled={subtitleLibassActive}
              value={subtitleFontScale ?? SUBTITLE_FONT_SCALE_DEFAULT}
              min={SUBTITLE_FONT_SCALE_MIN}
              max={SUBTITLE_FONT_SCALE_MAX}
              step={0.5}
              unit="%"
              onChange={(v) => onChangeSubtitleFontScale?.(v)}
            />
            <SliderRow
              title="描边"
              disabled={subtitleLibassActive}
              value={subtitleStrokeWidth ?? 0}
              min={0}
              max={4}
              step={0.5}
              format={pixels}
              onChange={(v) => onChangeSubtitleStrokeWidth?.(v)}
            />
            <SliderRow
              title="阴影"
              disabled={subtitleLibassActive}
              value={subtitleShadowBlur ?? 4}
              min={0}
              max={12}
              step={1}
              format={pixels}
              onChange={(v) => onChangeSubtitleShadowBlur?.(v)}
            />
            <SliderRow
              title="时间偏移"
              value={subtitleOffset ?? 0}
              min={-5}
              max={5}
              step={0.1}
              format={(v) => signed(v, 's')}
              onChange={(v) => onChangeSubtitleOffset?.(v)}
            />
            <SliderRow
              title="水平位移"
              value={subtitleShiftX ?? 0}
              min={-50}
              max={50}
              step={1}
              format={(v) => (v > 0 ? `右移 ${v}%` : v < 0 ? `左移 ${-v}%` : '居中')}
              onChange={(v) => onChangeSubtitleShiftX?.(v)}
            />
            <SliderRow
              title="垂直位移"
              value={subtitleShiftY ?? 0}
              min={-50}
              max={50}
              step={1}
              format={(v) => (v > 0 ? `下移 ${v}%` : v < 0 ? `上移 ${-v}%` : '原始')}
              onChange={(v) => onChangeSubtitleShiftY?.(v)}
            />
            <Row
              title="字体"
              sub={subtitleFontFallback
                ? subtitleLibassFont
                  ? `所选字体不可用，当前使用 ${subtitleLibassFont}`
                  : '所选字体不可用，已恢复轨道字体设置'
                : undefined}
              value={requestedFontLabel ?? '默认'}
              arrow
              onClick={() => setFontPanelOpen(true)}
            />
          </Card>
          {subtitleLibassActive && <Note>字号、描边、阴影由 ASS/SSA 字幕自带的样式决定。</Note>}
        </>
      )}
    </>
  )

  return (
    <SettingsDialog title={title} page={title + settingsTab} onBack={showFontPanel || showBrowserPanel ? backToSettings : undefined} onClose={onClose}>
      {showFontPanel ? (
        isDanmakuView ? (
          <FontPickerPanel
            value={
              danmakuStyle?.advanced.fontFamily === DANMAKU_DEFAULT_FONT
                ? ''
                : (danmakuStyle?.advanced.fontFamily ?? '')
            }
            onChange={(v) =>
              onDanmakuAdvancedChange?.({
                fontFamily: v || DANMAKU_DEFAULT_FONT,
              })
            }
          />
        ) : (
          <FontPickerPanel
            value={subtitleFontFamily ?? ''}
            subtitle
            onChange={(v) => onChangeSubtitleFontFamily?.(v)}
          />
        )
      ) : showBrowserPanel && browseMovieId != null && onAddSubtitleContent ? (
        <SubtitleBrowser movieId={browseMovieId} onSelect={onAddSubtitleContent} />
      ) : (
        <>
          {danmakuStyle && (
            <div className="mx-inset">
              <Seg<'subtitle' | 'danmaku'>
                label="设置内容"
                value={settingsTab}
                onChange={setSettingsTab}
                options={[{ value: 'subtitle', label: '字幕' }, { value: 'danmaku', label: '弹幕' }]}
              />
            </div>
          )}
          {isDanmakuView ? (
            <MobileDanmakuSettings
              style={danmakuStyle!}
              onStyleChange={onDanmakuStyleChange}
              onFilterChange={onDanmakuFilterChange}
              onAdvancedChange={onDanmakuAdvancedChange}
              onReset={onResetDanmakuStyle}
              onChooseFont={() => setFontPanelOpen(true)}
            />
          ) : subtitleView}
        </>
      )}
      <input
        ref={subtitleFileInputRef}
        type="file"
        accept=".vtt,.srt,.ass,.ssa,.smi,.sami,.sub"
        hidden
        onChange={handleSubtitleFileChange}
      />
    </SettingsDialog>
  )
}
