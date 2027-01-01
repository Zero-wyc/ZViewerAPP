import { useCallback, useState } from 'react'
import { Card, Icon, Row, SmallTitle, Spinner } from '../../../mobile/miuix/ui'
import { canQueryLocalFonts, queryLocalFonts } from '@/lib/local-fonts'
import { BUNDLED_FONT_OPTIONS, resolveFontChoice } from '@/lib/app-fonts'
import { cn } from '@/lib/utils'
import { isNativeRuntime } from '../../../platform/runtime'
import { subtitleFontCandidates } from '@/modules/subtitles/ass-font-override'
import { MAOKEN_ZHUYUAN, isMaokenZhuyuan } from '@/modules/subtitles/bundled-subtitle-fonts'

/** 字体选项：value 为 CSS font-family 值（'' 表示默认） */
interface FontOption {
  label: string
  value: string
}

/** 内置常用字体（跨平台 web-safe + 中文常用） */
const BUILTIN_FONTS: FontOption[] = [
  { label: '默认', value: '' },
  { label: '微软雅黑', value: "'Microsoft YaHei', sans-serif" },
  { label: '黑体', value: "'SimHei', 'Heiti SC', sans-serif" },
  { label: '宋体', value: "'SimSun', 'Songti SC', serif" },
  { label: '楷体', value: "'KaiTi', 'Kaiti SC', serif" },
  { label: '仿宋', value: "'FangSong', 'Fangsong SC', serif" },
  { label: '苹方', value: "'PingFang SC', sans-serif" },
  {
    label: '思源黑体',
    value: "'Source Han Sans SC', 'Noto Sans SC', sans-serif",
  },
  { label: 'Noto Sans SC', value: "'Noto Sans SC', sans-serif" },
  { label: '思源宋体', value: "'Source Han Serif SC', 'Noto Serif SC', serif" },
  { label: 'Segoe UI', value: "'Segoe UI', sans-serif" },
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Times New Roman', value: "'Times New Roman', serif" },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Consolas', value: 'Consolas, monospace' },
  { label: '无衬线', value: 'sans-serif' },
  { label: '衬线', value: 'serif' },
  { label: '等宽', value: 'monospace' },
]

const STORAGE_SYSTEM_KEY = 'zviewer:system-fonts'
const MAOKEN_VALUE = `"${MAOKEN_ZHUYUAN.family}"`

function loadSystemFontsCache(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_SYSTEM_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as string[]
    return Array.isArray(parsed)
      ? parsed.filter((f) => typeof f === 'string')
      : []
  } catch {
    return []
  }
}

export interface FontPickerPanelProps {
  /** 当前 CSS font-family 值（'' 表示默认） */
  value: string
  onChange: (value: string) => void
  className?: string
  subtitle?: boolean
}

/**
 * 字体选择列表（播放设置和音乐播放器设置共用）。
 *
 * - 内置常用字体 + 浏览器枚举的系统字体（queryLocalFonts，结果持久化缓存）
 * - 每项用实际字体渲染预览
 */
export function FontPickerPanel({
  value,
  onChange,
  className,
  subtitle = false,
}: FontPickerPanelProps) {
  const [systemFonts, setSystemFonts] = useState<string[]>(loadSystemFontsCache)
  const [loadingSystem, setLoadingSystem] = useState(false)

  const canQuerySystemFonts = canQueryLocalFonts()
  const visibleSystemFonts = subtitle
    ? systemFonts.filter((family) => !isMaokenZhuyuan(family))
    : systemFonts

  const loadSystemFonts = useCallback(async () => {
    if (!canQueryLocalFonts() || loadingSystem) return
    setLoadingSystem(true)
    try {
      const fonts = await queryLocalFonts()
      const families = [
        ...new Set(fonts.map((f) => f.family).filter((f) => f && f.trim())),
      ].sort((a, b) => a.localeCompare(b))
      setSystemFonts(families)
      try {
        localStorage.setItem(STORAGE_SYSTEM_KEY, JSON.stringify(families))
      } catch {
        /* 缓存失败忽略 */
      }
    } catch (err) {
      // 权限拒绝或 API 异常：静默（按钮仍在，用户可重试）
      console.info('[FontPicker] 枚举系统字体失败：', err)
    } finally {
      setLoadingSystem(false)
    }
  }, [loadingSystem])

  const renderItem = (
    key: string,
    label: string,
    fontFamily: string,
    active: boolean
  ) => (
    <Row
      key={key}
      title={<span style={{ fontFamily: fontFamily || undefined }}>{label}</span>}
      end={active ? <Icon name="check" className="mx-st-ok" /> : undefined}
      onClick={() => onChange(fontFamily)}
    />
  )

  // 手机客户端只提供安装包自带的字体，避免换成手机自己的字体
  if (isNativeRuntime()) {
    const current = resolveFontChoice(value)
    return (
      <div className={cn('mx-root', className)}>
        <Card>{BUNDLED_FONT_OPTIONS.map((f) => renderItem(f.label, f.label, f.value, f.value === current))}</Card>
      </div>
    )
  }

  return (
    <div className={cn('mx-root', className)}>
      {/* 系统字体枚举入口 */}
      {canQuerySystemFonts && (
        <Card>
          <Row
            title={systemFonts.length > 0 ? `重新枚举系统字体（已缓存 ${systemFonts.length} 个）` : '枚举本机系统字体'}
            sub="需要授权"
            end={loadingSystem ? <Spinner /> : undefined}
            disabled={loadingSystem}
            onClick={() => void loadSystemFonts()}
          />
        </Card>
      )}
      <Card>
        {BUILTIN_FONTS.map((f) =>
          renderItem(f.value || 'default', f.label, f.value, f.value === value)
        )}
        {subtitle && renderItem(
          MAOKEN_VALUE,
          MAOKEN_ZHUYUAN.label,
          MAOKEN_VALUE,
          isMaokenZhuyuan(subtitleFontCandidates(value)[0])
        )}
      </Card>
      {visibleSystemFonts.length > 0 && (
        <>
          <SmallTitle>系统字体</SmallTitle>
          <Card>
            {visibleSystemFonts.map((family) =>
              renderItem(family, family, `"${family}"`, `"${family}"` === value)
            )}
          </Card>
        </>
      )}
    </div>
  )
}
