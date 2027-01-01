/**
 * 播放器图标集。播放控制、喜欢、播放模式、弹幕开关用 Miuix 界面同款 Material Symbols
 * （src/mobile/miuix/icons.ts）；歌词类型切换（罗马音 A / 翻译 译字 / 原词 方框T）保留
 * Hydrogen Player.vue 的原始 path。颜色统一 currentColor，由父级文字色控制。
 */
import { cn } from '@/lib/utils'
import { Icon } from '../../../../mobile/miuix/ui'
import type { PlayMode } from '../types'

/** 上一首：实心三角与起点竖条。 */
export function ControlPrevIcon({ className }: { className?: string }) {
  return <Icon name="skip_previous_f" className={className} />
}

/** 下一首：实心三角与终点竖条。 */
export function ControlNextIcon({ className }: { className?: string }) {
  return <Icon name="skip_next_f" className={className} />
}

/** 播放：实心三角。 */
export function ControlPlayIcon({ className }: { className?: string }) {
  return <Icon name="play_arrow_f" className={className} />
}

/** 暂停：两条圆角实心竖条。 */
export function ControlPauseIcon({ className }: { className?: string }) {
  return <Icon name="pause_f" className={className} />
}

/** 罗马音切换图标（Hydrogen t=1673182533775 / p-id 47744 原版 path） */
export function RomanLyricIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M927.1 270.6c-19.9 0-36.1-16.2-36.1-36.1V83.7c0-6.2-5.2-11.5-11.5-11.5H144.6c-6.2 0-11.5 5.2-11.5 11.5v150.8c0 20-16.2 36.1-36.1 36.1s-36.1-16.2-36.1-36.1V83.7C60.9 37.5 98.5 0 144.6 0h734.9c46.1 0 83.7 37.5 83.7 83.7v150.8c0.1 20-16.1 36.1-36.1 36.1zM879.6 1024h-735c-46.1 0-83.7-37.5-83.7-83.7V732.7c0-20 16.2-36.1 36.1-36.1s36.1 16.2 36.1 36.1v207.6c0 6.2 5.2 11.5 11.5 11.5h734.9c6.2 0 11.5-5.2 11.5-11.5V732.7c0-20 16.2-36.1 36.1-36.1s36.1 16.2 36.1 36.1v207.6c0.1 46.2-37.5 83.7-83.6 83.7zM302.7 662.9c-7.7 0-14.6-2.4-20.8-7.1-6.2-4.8-10.3-10.8-12.4-18.3L254 579.6c-0.6-2.4-2-3.6-4.4-3.6H147.5c-2.1 0-3.4 1.2-4 3.6l-15.9 57.9c-2.1 7.4-6.1 13.5-12.2 18.3-6 4.8-12.9 7.1-20.6 7.1H79c-6.5 0-11.6-2.7-15.5-8-2.4-3.3-3.5-6.8-3.5-10.7 0-2.1 0.3-4.2 0.9-6.2l91.5-287.8c2.4-7.4 6.6-13.4 12.8-18s13.3-6.9 21.2-6.9H213c7.7 0 14.7 2.3 21 6.9s10.7 10.6 13.1 18L339 638c0.6 2.1 0.9 4.2 0.9 6.2 0 3.9-1.3 7.4-4 10.7-3.8 5.4-8.8 8-15 8h-18.2zM159.9 520.3c-0.3 0.9-0.2 1.7 0.2 2.5 0.4 0.7 1.1 1.1 2 1.1h73c0.9 0 1.6-0.4 2.2-1.1 0.6-0.7 0.7-1.6 0.4-2.5l-9.3-33.4c-3.8-13.4-9.1-33.2-15.9-59.5s-11.2-43-13.3-50.1c0-0.6-0.3-0.9-0.9-0.9-0.6 0-1 0.3-1.3 0.9-8.5 36.2-18 72.8-28.3 109.6l-8.8 33.4zM411.9 662.9c-7.1 0-13.2-2.6-18.3-7.8-5.2-5.2-7.7-11.4-7.7-18.5V351.5c0-7.1 2.6-13.3 7.7-18.5 5.2-5.2 11.3-7.8 18.3-7.8h84.9c80.8 0 121.2 27.8 121.2 83.3 0 15.7-4.1 30.4-12.2 44.1-8.1 13.7-18.8 23.2-32.1 28.5-0.9 0-1.3 0.4-1.3 1.3s0.3 1.3 0.9 1.3c18.9 4.8 33.9 13.8 45.1 27.2 11.2 13.4 16.8 30.9 16.8 52.6 0 32.7-11.9 57.4-35.8 74.2-23.9 16.8-55.1 25.2-93.7 25.2h-93.8z m41.2-203.6c0 2.1 1 3.1 3.1 3.1H492c20.6 0 36-3.9 46-11.6s15-18.6 15-32.5c0-14.5-4.9-25.1-14.8-31.6s-25-9.8-45.3-9.8h-36.7c-2 0-3.1 1-3.1 3.1v79.3z m0 148.4c0 2.1 1 3.1 3.1 3.1h43.3c47.2 0 70.7-17.1 70.7-51.2 0-16.3-5.9-28.2-17.7-35.6-11.8-7.4-29.5-11.1-53.1-11.1h-43.3c-2 0-3.1 1.2-3.1 3.6v91.2h0.1zM830.7 669.1c-21.2 0-41-3.8-59.5-11.4-18.4-7.6-34.6-18.6-48.6-33s-25.1-32.7-33.2-54.8c-8.1-22.1-12.2-47-12.2-74.6 0-27 4.1-51.8 12.4-74.2 8.3-22.4 19.5-41.1 33.8-55.9 14.3-14.9 30.9-26.3 49.7-34.3 18.9-8 38.9-12 60.1-12 28.3 0 54.4 8.8 78.3 26.3 6.5 4.5 9.7 11 9.7 19.6 0 6.5-2.2 12.5-6.6 17.8l-1.8 2.2c-4.4 5.3-10.3 8.3-17.7 8.9h-2.7c-6.2 0-11.8-1.6-16.8-4.9-13-8-26.7-12-41.1-12-25.9 0-47.2 10.5-63.9 31.4s-25 49.2-25 84.9c0 36.5 7.9 65.3 23.7 86.2s37 31.4 63.9 31.4c17.7 0 34.2-5.3 49.5-16 5-3.6 10.7-5.3 17.2-5.3h1.8c7.1 0.3 12.8 3.1 17.2 8.5l1.8 1.8c4.7 5.4 7.1 11.6 7.1 18.7 0 8.3-2.9 14.9-8.8 19.6-24.7 20.8-54.1 31.1-88.3 31.1z" />
    </svg>
  )
}

/** 翻译切换图标（Hydrogen t=1673182625534 / p-id 49286 原版 path：译字方框） */
export function TransLyricIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M128 64c-35.345655 0-64 28.654345-64 64v768c0 35.345655 28.654345 64 64 64h768c35.345655 0 64-28.654345 64-64v-768c0-35.345655-28.654345-64-64-64h-768z m0-64h768C966.692487 0 1024 57.307513 1024 128v768C1024 966.692487 966.692487 1024 896 1024h-768C57.307513 1024 0 966.692487 0 896v-768C0 57.307513 57.307513 0 128 0z m329.143025 251.428487h301.715127v68.571513c-18.020046 27.895172-58.368 67.967706-96.000589 96.000589 24.064 8.704 69.777949 13.274336 137.143026 13.71336l-13.714538 68.57269c-63.360883-7.297471-123.483807-31.818152-164.572102-54.858152-43.775411 21.120294-101.211218 41.41668-164.570924 54.856975l-27.429076-68.571513c56.378851-8.492138 100.279025-12.452782 137.143026-27.427898-28.031706-24.960883-54.747513-45.038345-68.571513-82.286051h-41.142437v-68.571513z m114.85749 68.571513c12.288 25.728294 22.271411 41.183632 47.998529 60.000515 31.873471-19.969177 45.072478-35.424515 60.048772-60.000515h-108.047301zM512 512h68.571513v-41.142437h68.556211V512h68.586814v68.571513h-68.586814v41.142436h109.729251v68.57269h-109.729251v109.712772H580.57269v-109.713949h-109.71395v-68.571513h109.71395V580.57269H512V512zM306.285462 223.999411c34.286345 22.113692 81.117278 54.858152 109.713949 82.286051l-54.856974 68.57269c-21.504-26.113177-54.527411-65.665471-95.999412-96.000589l41.142437-54.856974z m137.157149 397.714538v54.856975c-56.437701 53.431614-97.586023 90.002538-123.442611 109.715127l-36.000074-58.28561c10.752-9.600883 22.285536-25.042097 22.285536-37.714979V470.857563h-82.284873v-68.572689h150.857563V662.857563c28.631982-9.103007 51.494253-22.817545 68.584459-41.143614z" />
    </svg>
  )
}

/** 原词切换图标（Hydrogen t=1673182198291 / p-id 11459 原版 path：方框 + T） */
export function OriginalLyricIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M934.4 1024h-844.8c-49.152 0-89.6-40.448-89.6-89.6v-844.8c0-49.152 40.448-89.6 89.6-89.6h844.8c49.152 0 89.6 40.448 89.6 89.6v844.8c0 49.152-40.448 89.6-89.6 89.6z m-844.8-957.44c-12.8 0-23.04 10.24-23.04 23.04v844.8c0 12.8 10.24 23.04 23.04 23.04h844.8c12.8 0 23.04-10.24 23.04-23.04v-844.8c0-12.8-10.24-23.04-23.04-23.04h-844.8z" />
      <path d="M803.84 283.648h-583.68c-18.432 0-33.28-14.848-33.28-33.28s14.848-33.28 33.28-33.28h583.68c18.432 0 33.28 14.848 33.28 33.28s-14.848 33.28-33.28 33.28z" />
      <path d="M478.72 835.072v-583.68c0-18.432 14.848-33.28 33.28-33.28s33.28 14.848 33.28 33.28v583.68c0 18.432-14.848 33.28-33.28 33.28s-33.28-14.848-33.28-33.28z" />
    </svg>
  )
}

/** 歌词模糊切换图标，随开关着色 */
export function LyricBlurIcon({ className }: { className?: string }) {
  return <Icon name="blur_on" className={className} />
}

/** 喜欢描边心 */
export function LikeOutlineIcon({ className }: { className?: string }) {
  return <Icon name="favorite" className={className} />
}

/** 喜欢红心实心 */
export function LikeFilledIcon({ className }: { className?: string }) {
  return <Icon name="favorite_f" className={cn('text-[#E5404F]', className)} />
}

/** 播放模式：按顺序播放（不循环——列表行 + 箭头指向末尾竖线；
 *  B站 推荐连播仅在此模式启用） */
export function ModeOrderIcon({ className }: { className?: string }) {
  return <Icon name="playlist_play" className={className} />
}

/** 播放模式：顺序循环 */
export function ModeSequenceIcon({ className }: { className?: string }) {
  return <Icon name="repeat" className={className} />
}

/** 播放模式：随机播放 */
export function ModeShuffleIcon({ className }: { className?: string }) {
  return <Icon name="shuffle" className={className} />
}

/** 播放模式：单曲循环 */
export function ModeRepeatOneIcon({ className }: { className?: string }) {
  return <Icon name="repeat_one" className={className} />
}

/** 弹幕开关图标：与「一起看」播放器控制栏的弹幕开关同款（PlayerControlBar
 *  DanmakuIcon）——圆角框内带「弹」字，关闭时叠加斜线区分状态；
 *  checked = 弹幕开启（无斜线）；描边/文字走 currentColor 适配工具栏黑白切换 */
export function DanmakuTvIcon({ checked, className }: { checked: boolean; className?: string }) {
  return <Icon name={checked ? 'danmaku_f' : 'danmaku_off_f'} className={className} />
}

/** 播放模式图标（四态自动切换；song-control / 手机工具行按钮共用。
 *  直接三元返回已知图标组件而非「选择器函数 + 变量」——render 期调用
 *  「返回组件的函数」会被 react-hooks/static-components 判为渲染期
 *  创建组件（state 每次重置），规则对组件内部同样生效 */
export function PlayModeIcon({
  mode,
  className,
}: {
  mode: PlayMode
  className?: string
}) {
  return mode === 'repeat-one' ? (
    <ModeRepeatOneIcon className={className} />
  ) : mode === 'shuffle' ? (
    <ModeShuffleIcon className={className} />
  ) : mode === 'order' ? (
    <ModeOrderIcon className={className} />
  ) : (
    <ModeSequenceIcon className={className} />
  )
}
