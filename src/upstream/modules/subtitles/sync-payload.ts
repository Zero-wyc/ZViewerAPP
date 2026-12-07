/**
 * 字幕同步载荷的构造与合并发送（纯函数 + 一个定时器封装，无 React/socket 依赖）。
 *
 * 背景：原来房主每次改设置都发一整包 `subtitle-update`，里面同时带
 * `cues` 与 ASS 源文本——一份 24 分钟番剧实测约 200KB。而字号/描边/位移是
 * 滑杆连续触发的，拖一次（20 档）等于给每个观众发 4MB。
 *
 * 拆成两包后：
 *  - settings：只有标量，几百字节，允许高频 → 用 `createSettingsDebouncer` 合并
 *  - tracks：cues + 源文本，只在加轨/删轨/提取完成时发一次（不走这里）
 *
 * 两个包的字段全部可选，接收端「缺哪个键就沿用本地」，所以旧版整份
 * `subtitle-update` 与新拆分的两包能用同一套合并逻辑处理。
 */

/** 设置包的防抖窗口（毫秒）。180ms 用户感知不到，但足以把一拖 20 档压成 1~2 包 */
export const SUBTITLE_SETTINGS_DEBOUNCE_MS = 180

/** 字幕设置里需要同步给其它端的标量字段（**不含**轨道内容） */
export interface SubtitleSettingsPayload {
  enabled: boolean
  activeIndex: number
  fontScale: number
  offset: number
  shiftX: number
  shiftY: number
  strokeWidth: number
  shadowBlur: number
  fontFamily: string
}

/**
 * 构造设置包。
 *
 * 显式逐字段挑选而不是 `{...state}` 展开：展开会把 `subtitleTracks` 一起带进
 * 来，等于拆分白做（一包又是 200KB）。
 */
export function buildSettingsPayload(
  fields: SubtitleSettingsPayload
): SubtitleSettingsPayload {
  return {
    enabled: fields.enabled,
    activeIndex: fields.activeIndex,
    fontScale: fields.fontScale,
    offset: fields.offset,
    shiftX: fields.shiftX,
    shiftY: fields.shiftY,
    strokeWidth: fields.strokeWidth,
    shadowBlur: fields.shadowBlur,
    fontFamily: fields.fontFamily,
  }
}

interface DebouncedSender<T> {
  /** 记录最新一份，到点后只发它（尾部触发） */
  push: (payload: T) => void
  /** 立即发出待发包（轨道变化时用，保证设置与轨道同批到达） */
  flush: () => void
  /** 丢弃待发包（离开房间/卸载时用） */
  cancel: () => void
  /** 是否有待发包 */
  pending: () => boolean
}

/**
 * 尾部触发的防抖器。
 *
 * 只保留最后一次状态：滑杆从 6% 拖到 12% 的过程里中间值对观众没有意义，
 * 最终值才是。`flush()` 用于轨道变化——那种场景不能等 180ms。
 */
export function createSettingsDebouncer<T>(
  send: (payload: T) => void,
  delayMs: number = SUBTITLE_SETTINGS_DEBOUNCE_MS
): DebouncedSender<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let latest: T | null = null

  const clear = () => {
    if (timer != null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const fire = () => {
    clear()
    const payload = latest
    latest = null
    if (payload != null) send(payload)
  }

  return {
    push: (payload: T) => {
      latest = payload
      if (timer != null) return
      timer = setTimeout(() => {
        timer = null
        const pending = latest
        latest = null
        if (pending != null) send(pending)
      }, delayMs)
    },
    flush: fire,
    cancel: () => {
      clear()
      latest = null
    },
    pending: () => latest != null,
  }
}

/** 流式提取期间首个进度快照的延迟：等首批 cues 提交到 React 状态后再发 */
export const PROGRESS_BROADCAST_FIRST_MS = 500
/** 进度快照的最小 / 最大间隔 */
export const PROGRESS_BROADCAST_MIN_MS = 15_000
export const PROGRESS_BROADCAST_MAX_MS = 60_000
/** 每条 cue 给间隔增加的毫秒数：轨道越大，单包越重，发得越稀 */
const PROGRESS_BROADCAST_MS_PER_CUE = 50

/**
 * 进度快照间隔：随已提取 cue 数线性增长，夹在 15s~60s。
 *
 * 每个快照都是全量轨道，间隔固定会让总流量随提取时长二次增长；
 * 按 cue 数放宽后，一集番剧（几百到上千条）整个提取期总共几十包。
 */
export function progressBroadcastInterval(cueCount: number): number {
  const scaled = Math.max(0, cueCount) * PROGRESS_BROADCAST_MS_PER_CUE
  return Math.min(
    PROGRESS_BROADCAST_MAX_MS,
    Math.max(PROGRESS_BROADCAST_MIN_MS, scaled)
  )
}

export interface ProgressBroadcaster {
  /** 有新 cues 进轨时调用；首次约 0.5s 后发，之后按间隔尾部触发 */
  notify: (cueCount: number) => void
  /** 提取结束 / 取消时调用：丢弃待发快照（定稿由调用方单独全量广播） */
  cancel: () => void
}

/**
 * 流式提取期间的进度快照调度器。
 *
 * 背景：MKV 内嵌字幕走前端稀疏提取时，GB 级片源经网盘 302 跳转，
 * 完整扫完一条轨可能要 1~2 小时。原来只在提取结束时广播一次，
 * 房主本地秒级出字幕，观众却要等到提取完成才看得到。
 *
 * 这里保证：首批 cues 到达后尽快同步一次，之后按间隔补发，
 * 窗口内有新 cues 就在窗口末尾补一包（不会丢最后一批）。
 */
export function createProgressBroadcaster(
  send: () => void,
  opts: {
    firstDelayMs?: number
    intervalFor?: (cueCount: number) => number
    now?: () => number
  } = {}
): ProgressBroadcaster {
  const firstDelayMs = opts.firstDelayMs ?? PROGRESS_BROADCAST_FIRST_MS
  const intervalFor = opts.intervalFor ?? progressBroadcastInterval
  const now = opts.now ?? (() => Date.now())
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastSentAt: number | null = null
  let cancelled = false

  const fire = () => {
    timer = null
    if (cancelled) return
    lastSentAt = now()
    send()
  }

  return {
    notify: (cueCount: number) => {
      if (cancelled || timer != null) return
      const delay =
        lastSentAt == null
          ? firstDelayMs
          : Math.max(0, lastSentAt + intervalFor(cueCount) - now())
      timer = setTimeout(fire, delay)
    },
    cancel: () => {
      cancelled = true
      if (timer != null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}
