import MountBrowserBase from '@/modules/mounts/MountBrowserBase'
import { browseOpenListMount } from './openlistApi'
import type { OpenListDirectoryEntry } from './types'

interface OpenListBrowserProps {
  mountId: number | null
  open: boolean
  onClose: () => void
  onSelectFiles?: (paths: string[]) => void
  selectable?: boolean
}

export default function OpenListBrowser({
  mountId,
  open,
  onClose,
  onSelectFiles,
}: OpenListBrowserProps) {
  return (
    <MountBrowserBase<OpenListDirectoryEntry>
      title="OpenList 文件"
      mountId={mountId}
      open={open}
      onClose={onClose}
      onConfirm={onSelectFiles}
      browse={browseOpenListMount}
    />
  )
}
