import MountBrowserBase from '@/modules/mounts/MountBrowserBase'
import { browseFTPMount } from './ftpApi'
import type { FTPDirectoryEntry } from './types'

interface FTPBrowserProps {
  mountId: number | null
  open: boolean
  onClose: () => void
  onSelectFiles?: (paths: string[]) => void
  selectable?: boolean
}

export default function FTPBrowser({
  mountId,
  open,
  onClose,
  onSelectFiles,
}: FTPBrowserProps) {
  return (
    <MountBrowserBase<FTPDirectoryEntry>
      title="FTP 文件"
      mountId={mountId}
      open={open}
      onClose={onClose}
      onConfirm={onSelectFiles}
      browse={browseFTPMount}
    />
  )
}
