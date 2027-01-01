import { formatFileSize } from '@/lib/utils'
import { mediaNameClass, useFullMediaNames } from '@/hooks/useFullMediaNames'
import { Sheet } from '../layers'
import { Btn, Card, Icon } from '../ui'
import { Crumbs, type Crumb } from './Crumbs'
import { NameMenu } from './DisplayMenu'
import { SheetFoot } from './SheetFoot'
import { Empty, Failed, Loading } from './States'
import type { FileItem } from './selection'
import type { ReactNode } from 'react'

/** 文件目录浏览：WebDAV、OpenList、FTP 和服务器文件共用。不传 onConfirm 时只能看，不能选。 */
export function FileSheet({ open, title, head, crumbs, entries, selected, loading, error, onCrumb, onOpen, onToggle, onToggleAll, onRetry, onConfirm, onClose }: {
  open: boolean
  title: string
  /** 列表上方的附加行，如切换根目录 */
  head?: ReactNode
  crumbs: Crumb[]
  entries: FileItem[]
  selected: ReadonlyMap<string, FileItem>
  loading: boolean
  error: string
  onCrumb: (index: number) => void
  onOpen: (path: string) => void
  onToggle: (entry: FileItem) => void
  onToggleAll: (files: FileItem[]) => void
  onRetry: () => void
  onConfirm?: (paths: string[]) => void
  onClose: () => void
}) {
  const { showFullNames } = useFullMediaNames()
  const files = entries.filter(entry => entry.type === 'file')
  const all = files.length > 0 && files.every(entry => selected.has(entry.path))
  return <Sheet open={open} title={title} page={crumbs[crumbs.length - 1]?.path ?? ''} height="88%" onClose={onClose}
    onBack={crumbs.length > 1 ? () => onCrumb(crumbs.length - 2) : undefined}
    top={<>{head}<Crumbs items={crumbs} onPick={onCrumb}><NameMenu /></Crumbs></>}
    foot={onConfirm && <SheetFoot status={selected.size > 0 ? `已选 ${selected.size} 个文件` : undefined}>
      <Btn disabled={!files.length || loading} onClick={() => onToggleAll(files)}>{all ? '取消全选' : '全选'}</Btn>
      <Btn primary disabled={!selected.size} onClick={() => { onConfirm([...selected.keys()]); onClose() }}>{selected.size > 1 ? `添加 ${selected.size} 个` : '添加'}</Btn>
    </SheetFoot>}>
    {error ? <Failed onRetry={onRetry}>{error}</Failed> : loading ? <Loading /> : entries.length === 0 ? <Empty icon="folder_f">这个目录是空的</Empty> : <Card>
      {entries.map(entry => {
        const directory = entry.type === 'directory', on = selected.has(entry.path)
        const content = <>
          <Icon name={directory ? 'folder_f' : 'movie_f'} className={directory ? 'md-dir' : undefined} />
          <span className="mx-row-main"><span className={`mx-row-t ${mediaNameClass(showFullNames)}`}>{entry.name}</span>{!directory && entry.size !== undefined && <span className="mx-row-s">{formatFileSize(entry.size)}</span>}</span>
          {directory ? <Icon name="chevron_right" /> : onConfirm && <i className="md-check" data-on={on ? '' : undefined} aria-hidden="true">{on && <Icon name="check" />}</i>}
        </>
        return directory || onConfirm
          ? <button key={entry.path} type="button" className="mx-row md-file" aria-pressed={directory ? undefined : on} onClick={() => directory ? onOpen(entry.path) : onToggle(entry)}>{content}</button>
          : <div key={entry.path} className="mx-row md-file">{content}</div>
      })}
    </Card>}
  </Sheet>
}
