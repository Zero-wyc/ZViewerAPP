/**
 * B站解析设置（按影片独立配置）。
 *
 * 每个哔哩哔哩影片独享一份解析偏好（preferMp4 / bufferMode / cliEnabled），
 * 配置存储在 localStorage 中，以 movieId 为 key，仅对该影片生效。
 * 编码格式由后端自动适配，无需用户手动选择。
 *
 * 折叠展开式，默认收起。修改后立即写入 localStorage 持久化，
 * 若该影片正在播放（即 currentMovieId === movieId）则触发重新解析以即时生效。
 *
 * 房主可操作全部选项；观众端仅可查看房主选择的播放模式 / 缓冲模式，
 * 并独立开启自己的 CLI 高画质代理以降低服务器带宽和提升画质。
 */
import { useCallback, useEffect, useState } from 'react'
import { Card, PickRow, Row, SmallTitle, SwitchRow } from '../../../../mobile/miuix/ui'
import { useRoomStore } from '@/store/roomStore'
import { message } from '@/components/ui/message'
import {
  useBilibiliParsePreferences,
  setBilibiliParseOptions,
  getBilibiliParseOptions,
} from '@/modules/bilibili/parseOptions'
import {
  getEffectivePreferMp4,
  isBilibiliPgcMovie,
} from '@/modules/room/watch-together/movie-source-resolver'
import { useCliAgent } from '@/hooks/useCliAgent'
import { useAuthStore } from '@/store/authStore'
import { getApiUrl } from '@/lib/api'
import { useSystemSettingsStore } from '@/store/systemSettingsStore'
import { isEmbeddedBilibiliHost } from '../../../../platform/bilibiliProxy'

export interface BilibiliParseSettingsProps {
  /** 影片 ID，配置按此 key 独立存储 */
  movieId: number
  /** 当前用户是否为房主（决定选项是否可操作） */
  isHost: boolean
}

export function BilibiliParseSettings({
  movieId,
  isHost,
}: BilibiliParseSettingsProps) {
  const [pendingCliReload, setPendingCliReload] = useState(false)
  const [cliOnlySaving, setCliOnlySaving] = useState(false)
  const { bufferMode, cliEnabled } = useBilibiliParsePreferences(movieId)
  // 「仅允许CLI模式」是影片级服务端属性（全房间生效），与本地解析偏好分离
  const movies = useRoomStore((state) => state.movies)
  const roomId = useRoomStore((state) => state.roomId)
  const updateMovie = useRoomStore((state) => state.updateMovie)
  const movie = movies.find((m) => m.id === movieId)
  // 仅 B站 番剧/影视（PGC）显示：UGC MP4 直链免防盗链可直连，无此强制需求
  const isPgc = isBilibiliPgcMovie(movie)
  const cliOnly = movie?.cliOnly === true
  // CLI 代理在服务器全局注册（不绑定房间）：配置页只需填服务器地址，
  // 房间内「CLI 高画质代理」开启时自动使用已注册的代理
  const cliAgent = useCliAgent()
  const triggerReloadBilibili = useRoomStore(
    (state) => state.triggerReloadBilibili
  )
  const triggerViewerSourceReload = useRoomStore(
    (state) => state.triggerViewerSourceReload
  )
  const currentMovieId = useRoomStore((state) => state.currentMovieId)
  const watchTogetherBufferMode = useRoomStore(
    (state) => state.watchTogether.bufferMode
  )
  const cliUnavailable = cliEnabled && !cliAgent.available
  const dashDisabled = useSystemSettingsStore((s) => s.dashDisabled)
  // 服务器端 DASH 禁用时，CLI 未启用的影片强制 MP4 且不可切换
  const dashLocked = dashDisabled && !cliEnabled
  const effectivePreferMp4 = dashLocked || getEffectivePreferMp4(movieId)
  const displayPreferMp4 = effectivePreferMp4

  const viewerDisplayBufferMode =
    movieId === currentMovieId ? watchTogetherBufferMode : false
  const displayBufferMode = isHost ? bufferMode : viewerDisplayBufferMode

  const displayCliEnabled = cliEnabled

  const isCurrentMovie = movieId === currentMovieId

  const handlePreferMp4Change = useCallback(
    (next: boolean) => {
      if (!isHost || dashLocked) return
      setBilibiliParseOptions(movieId, {
        preferMp4: next,
        bufferMode: next ? false : undefined,
      })
      if (isCurrentMovie) {
        triggerReloadBilibili()
      }
    },
    [movieId, isHost, isCurrentMovie, triggerReloadBilibili, dashLocked]
  )

  const handleBufferModeChange = useCallback(
    (next: boolean) => {
      if (!isHost) return
      setBilibiliParseOptions(movieId, {
        bufferMode: next,
      })
      if (isCurrentMovie) {
        triggerReloadBilibili()
      }
    },
    [movieId, isHost, isCurrentMovie, triggerReloadBilibili]
  )

  const handleCliChange = useCallback(
    (next: boolean) => {
      const current = getBilibiliParseOptions(movieId)
      if (next) {
        setBilibiliParseOptions(movieId, {
          cliEnabled: true,
          preferMp4: false,
          cliPrevPreferMp4: current.preferMp4,
        })
      } else {
        setBilibiliParseOptions(movieId, {
          cliEnabled: false,
          preferMp4: current.cliPrevPreferMp4 ?? true,
          cliPrevPreferMp4: undefined,
        })
      }
      if (!isCurrentMovie) return
      if (next && !cliAgent.available) {
        setPendingCliReload(true)
        return
      }
      if (isHost) {
        triggerReloadBilibili()
      } else {
        triggerViewerSourceReload()
      }
    },
    [
      movieId,
      isHost,
      isCurrentMovie,
      cliAgent.available,
      triggerReloadBilibili,
      triggerViewerSourceReload,
    ]
  )

  // React Compiler 严格规则误报：本 effect 根据外部 CLI 代理状态变化触发重载，
  // setPendingCliReload 用于清除一次性等待标记，不存在级联渲染问题。
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!pendingCliReload) return
    if (cliAgent.available) {
      setPendingCliReload(false)
      if (isHost) {
        triggerReloadBilibili()
      } else {
        triggerViewerSourceReload()
      }
      return
    }
    const timer = setTimeout(() => {
      setPendingCliReload(false)
    }, 10000)
    return () => clearTimeout(timer)
  }, [
    pendingCliReload,
    cliAgent.available,
    isHost,
    triggerReloadBilibili,
    triggerViewerSourceReload,
  ])
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleOpenCliSetup = useCallback(() => {
    if (isEmbeddedBilibiliHost()) return
    const url = new URL('http://127.0.0.1:9333/')
    url.searchParams.set('server', getApiUrl())
    const username = useAuthStore.getState().user?.username
    if (username) url.searchParams.set('user', username)
    window.open(url.toString(), '_blank', 'noopener,noreferrer')
  }, [])

  /** 「仅允许CLI模式」开关（仅房主可操作，随影片持久化、全房间同步生效） */
  const handleCliOnlyChange = useCallback(
    async (next: boolean) => {
      if (!isHost || cliOnlySaving) return
      setCliOnlySaving(true)
      try {
        await updateMovie(roomId, movieId, { cliOnly: next })
        if (next) {
          // 联动本机 CLI 偏好：cliOnly 模式下房主本机同样必须走 CLI
          setBilibiliParseOptions(movieId, { cliEnabled: true })
        }
        message.success(
          next
            ? '已开启「仅允许CLI模式」：全房间成员需各自连接 CLI 观看，服务器不再转发媒体流'
            : '已关闭「仅允许CLI模式」'
        )
        if (isCurrentMovie && isHost) {
          triggerReloadBilibili()
        }
      } catch (err) {
        message.error(
          err instanceof Error ? err.message : '设置「仅允许CLI模式」失败'
        )
      } finally {
        setCliOnlySaving(false)
      }
    },
    [
      isHost,
      cliOnlySaving,
      updateMovie,
      roomId,
      movieId,
      isCurrentMovie,
      triggerReloadBilibili,
    ]
  )

  const embedded = isEmbeddedBilibiliHost()
  const cliHint = displayCliEnabled
    ? cliAgent.available
      ? embedded ? '使用本机代理解析和播放 B 站影片' : `已连接本地代理 ${cliAgent.agentInfo?.version ?? ''}`
      : embedded ? '本机解析不可用或未登录，回退服务器 MP4；登录 B 站后可使用本机高画质' : 'CLI 未连接，回退服务器 MP4；请启动本地代理获取高画质'
    : embedded ? '使用服务器解析；登录 B 站并开启本机解析后可使用账号支持的画质' : '使用本地 zcontrol-cli 获取高画质'
  const modeHint = dashLocked
    ? '服务器已禁用 DASH 模式，当前强制 MP4 播放'
    : cliEnabled
      ? cliAgent.available
        ? embedded ? '使用本机 DASH 画质解析' : 'CLI 代理已启用，当前使用本地 DASH 高画质解析'
        : embedded ? '本机解析不可用或未登录，回退服务器 MP4' : 'CLI 未连接，回退服务器 MP4 直链'
      : displayPreferMp4
        ? 'MP4 直链，拖动流畅，默认请求 720P，实际画质以片源返回为准'
        : 'DASH 分离流，支持 1080P 和 4K，拖动后需要缓冲'

  return (
    <>
      <SmallTitle>B站解析设置</SmallTitle>
      <Card>
        {/* CLI 本地高画质代理：每个人各自设置 */}
        <SwitchRow
          title={embedded ? '本机 B 站解析' : 'CLI 高画质代理'}
          sub={<span className={cliUnavailable ? 'mx-st-bad' : undefined}>{cliHint}</span>}
          checked={displayCliEnabled}
          onChange={(event) => handleCliChange(event.target.checked)}
        />
        {!embedded && <Row title="打开 CLI 配置页" arrow onClick={handleOpenCliSetup} />}
        {/* 仅允许CLI模式（仅番剧/影视 PGC 显示） */}
        {isPgc && (
          <SwitchRow
            title="仅允许CLI模式"
            sub={isHost
              ? cliOnly
                ? '全房间成员（含房主）必须各自连接 ZViewer CLI 才能观看，媒体流不经服务器转发；未连接 CLI 的观众将看到安装引导'
                : '开启后全房间成员必须各自连接 ZViewer CLI 观看，服务器仅同步信令、零媒体流量（适合番剧/影视等高码率内容）'
              : cliOnly
                ? '房主已开启：本影片需自行安装并连接 ZViewer CLI 后才能观看'
                : undefined}
            checked={cliOnly}
            disabled={!isHost || cliOnlySaving}
            onChange={(event) => void handleCliOnlyChange(event.target.checked)}
          />
        )}
        <PickRow<'dash' | 'mp4'>
          title="播放模式"
          sub={modeHint}
          value={displayPreferMp4 ? 'mp4' : 'dash'}
          options={[{ value: 'dash', label: 'DASH 高清' }, { value: 'mp4', label: 'MP4 流畅' }]}
          disabled={!isHost || cliEnabled || dashLocked}
          onPick={(value) => handlePreferMp4Change(value === 'mp4')}
        />
        {/* 缓冲模式（仅服务器 DASH 可用时显示） */}
        {!dashDisabled && (
          <SwitchRow
            title="缓冲模式"
            sub={!isHost
              ? '缓冲模式由房主统一管理'
              : effectivePreferMp4
                ? 'MP4 模式不支持缓冲，请切换到 DASH'
                : displayBufferMode
                  ? '进入房间先缓存完整视频到本地，避免地址过期与卡顿'
                  : '直接流式播放，无需等待缓存'}
            checked={Boolean(displayBufferMode)}
            disabled={!isHost || effectivePreferMp4}
            onChange={(event) => handleBufferModeChange(event.target.checked)}
          />
        )}
      </Card>
    </>
  )
}
