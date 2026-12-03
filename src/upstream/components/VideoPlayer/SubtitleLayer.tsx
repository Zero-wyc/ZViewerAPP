/**
 * 字幕渲染层分派器。
 *
 * 根据「本机偏好 + 环境能力 + 轨道形态」选择渲染器：
 *  - libass（JASSUB/wasm）：ASS/SSA 且脚本已定型
 *  - 兼容层（原 HTML 实现）：其它所有情况，以及 libass 初始化失败时
 *
 * 设计原则：libass 就绪前先由兼容层顶着，就绪后无缝切走；任一步失败都退回
 * 兼容层——绝不出现「字幕整个消失」。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ParsedCue } from '@/lib/subtitleParser'
import {
  detectLibassSupport,
  resolveSubtitleRenderer,
  type LibassSupportResult,
  type SubtitleRendererPreference,
} from '@/lib/subtitle-renderer-support'
import type { SubtitleTrack } from '@/hooks/useSubtitles'
import { SubtitleOverlay } from './SubtitleOverlay'
import { LibassSubtitleLayer } from './LibassSubtitleLayer'

interface SubtitleLayerProps {
  video: HTMLVideoElement | null
  cues: ParsedCue[]
  enabled: boolean
  fontScale: number
  offset: number
  shiftX?: number
  shiftY?: number
  strokeWidth?: number
  shadowBlur?: number
  fontFamily?: string
  /** 当前字幕轨（libass 需要 source.text / bitmap / sourceComplete） */
  track?: SubtitleTrack | null
  /** 轨道标识：变化时重建 libass 实例并重置就绪/失败状态（字体变化同理） */
  trackKey: string
  rendererPreference: SubtitleRendererPreference
  /** undefined: libass inactive; null: no override; string: applied family. */
  onLibassFontChange?: (family: string | null | undefined) => void
}

export function SubtitleLayer({
  video,
  cues,
  enabled,
  fontScale,
  offset,
  shiftX = 0,
  shiftY = 0,
  strokeWidth = 0,
  shadowBlur = 4,
  fontFamily = '',
  track,
  trackKey,
  rendererPreference,
  onLibassFontChange,
}: SubtitleLayerProps) {
  // 能力探测只做一次：运行期不会突然多出 OffscreenCanvas
  const [support] = useState<LibassSupportResult>(() => detectLibassSupport())
  const source = track?.source?.text

  const renderer = resolveSubtitleRenderer({
    preference: rendererPreference,
    supported: support.supported,
    bitmap: Boolean(track?.bitmap),
    hasSource: Boolean(source),
    sourceComplete: track?.sourceComplete !== false,
  })

  const useLibass = enabled && renderer === 'libass' && Boolean(video)
  const session = useMemo(
    () => (useLibass ? { video, source, trackKey, fontFamily } : null),
    [useLibass, video, source, trackKey, fontFamily]
  )
  const [status, setStatus] = useState<{
    session: typeof session
    family: string | null | undefined
  } | null>(null)
  const family = status?.session === session ? status.family : undefined
  const wantLibass = session !== null && (status?.session !== session || family !== undefined)
  const libassReady = wantLibass && family !== undefined

  const handleReady = useCallback(
    (family: string | null) => setStatus({ session, family }),
    [session]
  )
  const handleUnavailable = useCallback(
    (reason: string) => {
      console.warn(
        `[subtitle] libass 不可用，回退兼容模式（${reason}）：${trackKey}`
      )
      setStatus({ session, family: undefined })
    },
    [session, trackKey]
  )

  useEffect(() => {
    onLibassFontChange?.(libassReady ? family : undefined)
  }, [family, libassReady, onLibassFontChange])
  useEffect(() => () => onLibassFontChange?.(undefined), [onLibassFontChange])

  return (
    <>
      {wantLibass && source ? (
        <LibassSubtitleLayer
          key={JSON.stringify([trackKey, fontFamily])}
          video={video}
          source={source}
          fontFamily={fontFamily}
          offset={offset}
          onReady={handleReady}
          onUnavailable={handleUnavailable}
        />
      ) : null}
      {/* libass 就绪前由兼容层顶着；就绪后不再渲染，避免双层字幕重影 */}
      {!libassReady ? (
        <SubtitleOverlay
          video={video}
          cues={cues}
          enabled={enabled}
          fontScale={fontScale}
          offset={offset}
          shiftX={shiftX}
          shiftY={shiftY}
          strokeWidth={strokeWidth}
          shadowBlur={shadowBlur}
          fontFamily={fontFamily}
        />
      ) : null}
    </>
  )
}
