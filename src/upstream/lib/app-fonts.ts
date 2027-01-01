import { isNativeRuntime } from '../../platform/runtime'
import { subtitleFontCandidates } from '@/modules/subtitles/ass-font-override'
import { MAOKEN_ZHUYUAN, isMaokenZhuyuan } from '@/modules/subtitles/bundled-subtitle-fonts'

/** 界面、弹幕、字幕的默认字体，随安装包提供（public/fonts） */
export const APP_FONT_FAMILY = '"HarmonyOS Sans SC"'
const NOTO_VALUE = `"Noto Sans SC", ${APP_FONT_FAMILY}`
const MAOKEN_VALUE = `"${MAOKEN_ZHUYUAN.family}", ${APP_FONT_FAMILY}`

/** 客户端字体列表只列随包字体：手机上没有的字体会悄悄换成手机自带字体 */
export const BUNDLED_FONT_OPTIONS = [
  { label: '默认', value: '' },
  { label: '思源黑体', value: NOTO_VALUE },
  { label: MAOKEN_ZHUYUAN.label, value: MAOKEN_VALUE },
]

/**
 * 把保存的或房主同步来的字体换成客户端能保证显示的字体，空串表示默认。
 * 桌面网页可以用本机字体，原样返回。
 */
export function resolveFontChoice(value: string | undefined, native = isNativeRuntime()): string {
  if (!native || !value) return value ?? ''
  for (const family of subtitleFontCandidates(value)) {
    if (isMaokenZhuyuan(family)) return MAOKEN_VALUE
    if (/^(noto sans (sc|cjk sc)|source han sans (sc|cn)|思源黑体)$/i.test(family)) return NOTO_VALUE
  }
  return ''
}
