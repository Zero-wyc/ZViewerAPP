// 统一挂载管理：列出 WebDAV / OpenList / FTP / Emby / Jellyfin 挂载，
// 添加、编辑、浏览分别委托给各模块独立组件。由“添加影片 → 管理挂载”打开。
import { useCallback, useEffect, useState } from 'react'
import { Dialog, Popup, Sheet } from '../../../mobile/miuix/layers'
import { Empty, Failed, Loading } from '../../../mobile/miuix/media/States'
import { SheetFoot } from '../../../mobile/miuix/media/SheetFoot'
import { useMenu } from '../../../mobile/miuix/room/useMenu'
import { Btn, Card, Icon, IconBtn, Row } from '../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { deleteWebDAVMount } from '@/modules/webdav/webdavApi'
import { deleteOpenListMount } from '@/modules/openlist/openlistApi'
import { deleteFTPMount } from '@/modules/ftp/ftpApi'
import { deleteEmbyMount } from '@/modules/emby/embyApi'
import { deleteJellyfinMount } from '@/modules/jellyfin/jellyfinApi'
import { fetchAllMounts } from './mountsApi'
import MountFormModal from './MountFormModal'
import MountBrowser from './MountBrowser'
import type { UnionMount, MountType } from './types'

const TYPE_LABELS: Record<MountType, string> = {
  webdav: 'WebDAV',
  ftp: 'FTP',
  openlist: 'OpenList',
  emby: 'Emby',
  jellyfin: 'Jellyfin',
}

const keyOf = (mount: UnionMount) => `${mount.type}-${mount.id}`

const describe = (mount: UnionMount) => [
  TYPE_LABELS[mount.type],
  mount.type !== 'ftp' && (mount.directLink ? '直链' : '服务器转发'),
  mount.username && `用户 ${mount.username}`,
].filter(Boolean).join('，')

const address = (mount: UnionMount) =>
  `${mount.serverUrl ?? ''}${'port' in mount && mount.port ? `:${mount.port}` : ''}${'path' in mount && mount.path && mount.path !== '/' ? ` ${mount.path}` : ''}`

interface MountManagerProps {
  open: boolean
  onClose: () => void
  /** 增、改、删之后通知外面重新读取 */
  onChange?: () => void
}

export default function MountManager({ open, onClose, onChange }: MountManagerProps) {
  const [mounts, setMounts] = useState<UnionMount[]>([])
  const [loading, setLoading] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editingMount, setEditingMount] = useState<UnionMount | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UnionMount | null>(null)
  const [browsingMount, setBrowsingMount] = useState<UnionMount | null>(null)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<UnionMount | null>(null)
  const menu = useMenu()

  const loadMounts = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchAllMounts()
      setMounts(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取挂载列表失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 打开时加载挂载列表
    if (open) void loadMounts()
  }, [open, loadMounts])

  const openForm = (mount: UnionMount | null) => {
    setEditingMount(mount)
    setFormOpen(true)
  }
  const changed = () => {
    void loadMounts()
    onChange?.()
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setBusyId(keyOf(deleteTarget))
    try {
      if (deleteTarget.type === 'webdav') {
        await deleteWebDAVMount(deleteTarget.id)
      } else if (deleteTarget.type === 'openlist') {
        await deleteOpenListMount(deleteTarget.id)
      } else if (deleteTarget.type === 'emby') {
        await deleteEmbyMount(deleteTarget.id)
      } else if (deleteTarget.type === 'jellyfin') {
        await deleteJellyfinMount(deleteTarget.id)
      } else {
        await deleteFTPMount(deleteTarget.id)
      }
      message.success('挂载已删除')
      changed()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除挂载失败')
    } finally {
      setBusyId('')
    }
  }

  return (
    <>
      <Sheet
        open={open}
        title="管理挂载"
        height="88%"
        onClose={onClose}
        foot={<SheetFoot><Btn primary onClick={() => openForm(null)}>添加挂载</Btn></SheetFoot>}
      >
        {error ? (
          <Failed onRetry={() => void loadMounts()}>{error}</Failed>
        ) : loading && mounts.length === 0 ? (
          <Loading>正在读取挂载</Loading>
        ) : mounts.length === 0 ? (
          <Empty icon="dns_f" sub="添加后可以从里面挑选影片">还没有挂载</Empty>
        ) : (
          <Card>
            {mounts.map((mount) => (
              <Row
                key={keyOf(mount)}
                pre={<Icon name={mount.type === 'emby' || mount.type === 'jellyfin' ? 'movie_f' : 'dns_f'} className="md-dir" />}
                title={mount.name}
                sub={<>{describe(mount)}<br />{address(mount)}</>}
                onClick={() => openForm(mount)}
                end={
                  <IconBtn
                    icon="more_vert"
                    label={`${mount.name} 的操作`}
                    spinning={busyId === keyOf(mount)}
                    disabled={busyId !== ''}
                    aria-haspopup="menu"
                    onClick={(event) => { setPicked(mount); menu.show(event) }}
                  />
                }
              />
            ))}
          </Card>
        )}
      </Sheet>

      <Popup
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.hide}
        items={picked ? [
          { key: 'browse', title: '浏览', onSelect: () => setBrowsingMount(picked) },
          { key: 'edit', title: '编辑', onSelect: () => openForm(picked) },
          { key: 'delete', title: '删除', danger: true, onSelect: () => setDeleteTarget(picked) },
        ] : []}
      />

      <MountFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onSuccess={changed}
        editingMount={editingMount}
      />

      <Dialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title={`删除挂载“${deleteTarget?.name ?? ''}”？`}
        text="无法恢复。片单里来自这个挂载的影片可能无法再播放"
        ok="删除"
        danger
        onOk={() => { void handleDelete() }}
      />

      <MountBrowser
        mount={browsingMount}
        open={!!browsingMount}
        onClose={() => setBrowsingMount(null)}
      />
    </>
  )
}
