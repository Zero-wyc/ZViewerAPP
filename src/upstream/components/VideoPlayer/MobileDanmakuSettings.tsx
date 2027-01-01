import { BUNDLED_FONT_OPTIONS, resolveFontChoice } from '@/lib/app-fonts'
import { Card, Row, SliderRow, SmallTitle, SwitchRow } from '../../../mobile/miuix/ui'
import { DEFAULT_DANMAKU_STYLE, type DanmakuAdvancedStyle, type DanmakuStyleState, type DanmakuTypeFilters } from '@/store/danmakuStore'

interface MobileDanmakuSettingsProps {
  style: DanmakuStyleState
  onStyleChange?: (updates: Partial<DanmakuStyleState>) => void
  onFilterChange?: (updates: Partial<DanmakuTypeFilters>) => void
  onAdvancedChange?: (updates: Partial<DanmakuAdvancedStyle>) => void
  onReset?: () => void
  onChooseFont: () => void
}

const types = [
  { key: 'scroll', label: '滚动' },
  { key: 'fixed', label: '固定' },
  { key: 'color', label: '彩色' },
  { key: 'advanced', label: '高级' },
] as const
const percent = (value: number) => `${Math.round(value * 100)}%`
const pixels = (value: number) => `${value}px`

export function MobileDanmakuSettings({ style, onStyleChange, onFilterChange, onAdvancedChange, onReset, onChooseFont }: MobileDanmakuSettingsProps) {
  const font = resolveFontChoice(style.advanced.fontFamily)
  const fontName = BUNDLED_FONT_OPTIONS.find(option => option.value === font)?.label
    ?? (font === DEFAULT_DANMAKU_STYLE.advanced.fontFamily ? '默认' : font.replace(/["']/g, '').split(',')[0])

  return (
    <>
      <Card>
        <SliderRow title="显示区域" value={style.displayArea} min={0.25} max={1} step={0.05} format={percent} onChange={value => onStyleChange?.({ displayArea: value })} />
        <SliderRow title="不透明度" value={style.opacity} min={0.1} max={1} step={0.05} format={percent} onChange={value => onStyleChange?.({ opacity: value })} />
        <SliderRow title="字号" value={style.fontSize} min={12} max={36} step={1} format={pixels} onChange={value => onStyleChange?.({ fontSize: value })} />
        <SliderRow title="速度" value={style.speed} min={0.5} max={2} step={0.1} format={value => `${value.toFixed(1)}x`} onChange={value => onStyleChange?.({ speed: value })} />
        <SwitchRow title="随屏幕缩放" checked={style.scaleWithScreen} onChange={event => onStyleChange?.({ scaleWithScreen: event.target.checked })} />
      </Card>
      <SmallTitle>显示的类型</SmallTitle>
      <Card>
        {types.map(({ key, label }) => (
          <SwitchRow key={key} title={label} checked={style.filters[key]} onChange={event => onFilterChange?.({ [key]: event.target.checked })} />
        ))}
      </Card>
      <SmallTitle>样式</SmallTitle>
      <Card>
        <Row title="字体" value={fontName} arrow onClick={onChooseFont} />
        <SliderRow title="描边" value={style.advanced.strokeWidth} min={0} max={3} step={0.5} format={pixels} onChange={value => onAdvancedChange?.({ strokeWidth: value })} />
        <SliderRow title="阴影" value={style.advanced.shadowBlur} min={0} max={8} step={0.5} format={pixels} onChange={value => onAdvancedChange?.({ shadowBlur: value })} />
      </Card>
      <Card>
        <Row title="恢复默认设置" primary onClick={onReset} />
      </Card>
    </>
  )
}
