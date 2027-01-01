import { useEpisodeViewMode } from '@/hooks/useEpisodeViewMode'
import { useFullMediaNames } from '@/hooks/useFullMediaNames'
import { Popup } from '../layers'
import { useMenu } from '../room/useMenu'
import { IconBtn } from '../ui'

/** 列表和网格之间切换的按钮，图标是点了以后会变成的样子。 */
export function ViewButton({ grid, gridName = '网格', onChange }: { grid: boolean; gridName?: string; onChange: (grid: boolean) => void }) {
  return <IconBtn icon={grid ? 'format_list_bulleted' : 'grid_view_f'} label={grid ? '切换为列表' : `切换为${gridName}`} onClick={() => onChange(!grid)} />
}

export function EpisodeViewButton() {
  const { episodeViewMode, setEpisodeViewMode } = useEpisodeViewMode()
  return <ViewButton grid={episodeViewMode === 'grid'} onChange={grid => setEpisodeViewMode(grid ? 'grid' : 'list')} />
}

/** 名称显示方式。设备本地的偏好，各片源共用。 */
export function NameMenu() {
  const menu = useMenu()
  const { showFullNames, setShowFullNames } = useFullMediaNames()
  return <>
    <IconBtn icon="more_horiz" label="显示选项" aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.show} />
    <Popup open={menu.open} anchor={menu.anchor} onClose={menu.hide} items={[
      { key: 'full', title: '完整显示名称', checked: showFullNames, onSelect: () => setShowFullNames(true) },
      { key: 'short', title: '长名称省略', checked: !showFullNames, onSelect: () => setShowFullNames(false) },
    ]} />
  </>
}
