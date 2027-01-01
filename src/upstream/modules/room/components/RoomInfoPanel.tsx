import { useState, useEffect, type ReactNode } from 'react'
import { Dialog, Popup, Sheet, type PopupItem } from '../../../../mobile/miuix/layers'
import { useMenu } from '../../../../mobile/miuix/room/useMenu'
import { Card, IconBtn, Row, SmallTitle, SwitchRow } from '../../../../mobile/miuix/ui'
import { message } from '@/components/ui/message'
import { useRoomDisplayName } from '@/modules/room/hooks/useRoomDisplayName'
import { isValidDisplayName } from '@/modules/room/lib/displayName'
import { useSocket } from '@/hooks/useSocket'
import { useRoomStore } from '@/store/roomStore'
import {
  memberCanRequestMovie,
  updateMoviePermission,
} from '@/store/moviePermission'
import { useAuthStore } from '@/store/authStore'
import {
  useSystemSettingsStore,
  canRoomViewerPerform,
} from '@/store/systemSettingsStore'
import { getApiUrl, getLogicalApiUrl } from '@/lib/api'
import { getAddressScope } from '@/lib/netAddress'
import { buildRoomShareUrl } from '../roomShareLink'
import { canReorderPlaylist } from './playlistOrder'

interface RoomInfoPanelProps {
  roomId: string
  isHost: boolean
  /** “更多”分组里由房间页提供的行 */
  more?: ReactNode
}

// 后端 socket.data.role 取值
type UserRole = 'root' | 'admin' | 'user' | 'guest'

const ROLE_LABELS: Record<UserRole, string> = {
  root: '超级管理员',
  admin: '管理员',
  user: '普通用户',
  guest: '游客',
}

const PERMISSION_NOTES: [title: string, text: string][] = [
  ['房主（分享端）', '创建房间或被转交房主身份的用户。可踢出、禁言观众，任命房管，转交房主，修改房间设置与名称，控制播放。'],
  ['房管（协管员）', '由房主任命的登录用户，上限 10 名。可协助管理影片（切换、删除）、踢出与禁言观众、管理语音（语音禁言、移出语音）；不可操作房主、其他房管与管理员，不可转交房主或修改房间设置。'],
  ['观众', '加入房间的用户。可观看影片、发送评论与弹幕（未被禁言时）。无法管理房间或其他观众。'],
]
const ROLE_NOTES: [role: UserRole, text: string][] = [
  ['root', '拥有最高权限，可创建房间、接管任意房间'],
  ['admin', '可创建房间、管理自己创建的房间'],
  ['user', '普通注册用户，可加入房间观看'],
  ['guest', '游客，仅可观看，不能被转交为房主'],
]

type Member = { socketId: string; userId?: number; guestId?: string; username?: string; role?: string; muted?: boolean }
type Editing = 'name' | 'nickname' | 'password' | 'limit'

export function RoomInfoPanel({
  roomId,
  isHost: isHostProp,
  more,
}: RoomInfoPanelProps) {
  const { connected, socket } = useSocket()
  const viewers = useRoomStore((state) => state.viewers)
  const roomName = useRoomStore((state) => state.roomName)
  const roomSettings = useRoomStore((state) => state.roomSettings)
  const setRoomSettings = useRoomStore((state) => state.setRoomSettings)
  const moderators = useRoomStore((state) => state.moderators)
  const guestModerators = useRoomStore((state) => state.guestModerators)
  const autoApproveRequests = useRoomStore((state) => state.autoApproveRequests)
  const toggleAutoApproveRequests = useRoomStore(
    (state) => state.toggleAutoApproveRequests
  )
  const currentUserId = useAuthStore((state) => state.user?.id)
  const role = useAuthStore((state) => state.user?.role)
  const ownerUserId = useRoomStore(state => state.roomOwnerUserId)
  const canRename = canReorderPlaylist(role, currentUserId, ownerUserId)
  const matrix = useSystemSettingsStore((state) => state.roomPermissionMatrix)
  const moviePermission = useRoomStore((state) => state.moviePermission)
  const setMoviePermission = useRoomStore((state) => state.setMoviePermission)
  const [moviePermissionBusy, setMoviePermissionBusy] = useState(false)
  // 逐人开关按目标记忙碌态（u:<id> / g:<guestId>），避免连点同一行
  const [moviePermissionBusyKey, setMoviePermissionBusyKey] = useState<
    string | null
  >(null)

  // 同一时间只编辑一项；关闭后对话框收起途中仍显示原来的内容
  const [editing, setEditing] = useState<Editing | null>(null)
  const [permissionsOpen, setPermissionsOpen] = useState(false)
  const menu = useMenu()
  const [picked, setPicked] = useState<Member | null>(null)
  const [kickTarget, setKickTarget] = useState<Member | null>(null)
  const [pendingShareLink, setPendingShareLink] = useState<string | null>(null)

  // 我的房间昵称（房间内显示名，随时可改）
  const { name: roomDisplayName, rename: renameDisplayName } =
    useRoomDisplayName(roomId)
  const [nicknameError, setNicknameError] = useState('')

  // 房主转交确认
  const [transferTarget, setTransferTarget] = useState<{
    socketId: string
    username?: string
  } | null>(null)

  // 内部维护 isHost 状态：监听 host-transferred 事件后即时切换
  // 转交房主后，原房主按钮立即隐藏；新房主按钮立即显示
  const [isHost, setIsHost] = useState(isHostProp)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 同步 isHostProp 到内部状态
    setIsHost(isHostProp)
  }, [isHostProp])

  // 当前用户是否为房管（房主身份由 sessionStorage 标记判定，
  // 房管身份由服务器同步的 moderators / guestModerators 列表判定）
  const isModerator =
    (currentUserId != null && moderators.includes(Number(currentUserId))) ||
    (!!socket?.id && guestModerators.includes(socket.id))

  const shareUrl = buildRoomShareUrl(getLogicalApiUrl(), roomId)

  // 监听权限相关事件
  useEffect(() => {
    if (!socket) return

    const handleHostTransferred = (payload: {
      newHostSocketId: string
      oldHostSocketId: string
      newOwnerUserId: number | null
    }) => {
      if (!payload) return
      // 判断当前 socket 是否为新房主：通过比较 socket.id
      // socket.id 在 useSocket 内部维护，这里通过 socket?.id 获取
      const mySocketId = socket?.id
      if (payload.newHostSocketId === mySocketId) {
        setIsHost(true)
        message.success('您已成为新房主')
      } else if (payload.oldHostSocketId === mySocketId) {
        setIsHost(false)
        message.info('房主已转交，您已成为观众')
      } else {
        message.info('房主已变更')
      }
    }

    const handleRoomSettingsUpdated = (payload: {
      password: string | null
      maxViewers: number
      requireApproval: boolean
    }) => {
      if (!payload) return
      setRoomSettings({
        password: payload.password,
        maxViewers: payload.maxViewers,
        requireApproval: payload.requireApproval,
      })
    }

    const handleViewerKicked = (payload: { reason?: string }) => {
      message.error(payload?.reason || '您已被房主移出房间')
      // 退出房间由全局导航处理
    }

    socket.on('host-transferred', handleHostTransferred)
    socket.on('room-settings-updated', handleRoomSettingsUpdated)
    socket.on('viewer-kicked', handleViewerKicked)

    return () => {
      socket.off('host-transferred', handleHostTransferred)
      socket.off('room-settings-updated', handleRoomSettingsUpdated)
      socket.off('viewer-kicked', handleViewerKicked)
    }
  }, [
    socket,
    setRoomSettings,
    currentUserId,
  ])

  const handleCopyRoomId = async () => {
    try {
      await navigator.clipboard.writeText(roomId)
      message.success('房间 ID 已复制')
    } catch {
      message.error('复制失败')
    }
  }

  const copyShareLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      message.success('分享链接已复制')
    } catch {
      message.error('复制失败')
    }
  }

  const handleCopyLink = () => {
    if (getAddressScope(new URL(shareUrl).hostname) !== 'public') {
      setPendingShareLink(shareUrl)
      return
    }
    void copyShareLink(shareUrl)
  }

  // 各项的保存函数返回 false 时对话框不关闭
  const handleSaveName = (value: string) => {
    if (!canRename) return
    const trimmed = value.trim()
    if (!trimmed) {
      message.warning('房间名称不能为空')
      return false
    }
    if (trimmed === roomName) return
    if (!socket) {
      message.error('未连接到房间')
      return
    }
    socket.emit(
      'update-room-name',
      { roomId, name: trimmed },
      (response: { success: boolean; message?: string }) => {
        if (response.success) {
          message.success('房间名称已更新')
        } else {
          message.error(response.message || '更新失败')
        }
      }
    )
  }

  // --- 房主管理操作 ---
  const handleKick = (viewerSocketId: string) => {
    if (!socket) return
    socket.emit(
      'kick-viewer',
      { roomId, viewerSocketId },
      (response: { success: boolean; message?: string }) => {
        if (response.success) {
          message.success('已将该观众移出房间')
        } else {
          message.error(response.message || '踢人失败')
        }
      }
    )
  }

  const handleToggleMute = (userId?: number, muted?: boolean) => {
    if (!socket || userId == null) return
    const event = muted ? 'unmute-viewer' : 'mute-viewer'
    socket.emit(
      event,
      { roomId, userId },
      (response: { success: boolean; message?: string }) => {
        if (response.success) {
          message.success(muted ? '已解除禁言' : '已禁言该观众')
        } else {
          message.error(response.message || '操作失败')
        }
      }
    )
  }

  const handleTransferHost = () => {
    if (!socket || !transferTarget) return
    socket.emit(
      'transfer-host',
      { roomId, viewerSocketId: transferTarget.socketId },
      (response: { success: boolean; message?: string }) => {
        if (response.success) {
          message.success(`已将房主转交给 ${transferTarget.username || '观众'}`)
        } else {
          message.error(response.message || '转交失败')
        }
      }
    )
  }

  // 房主任命/撤销房管（仅房主可操作）。游客 userId 恒为 0，改按 socketId 任命。
  const handleToggleModerator = (
    userId: number,
    username?: string,
    targetSocketId?: string
  ) => {
    if (!socket?.connected) {
      message.error('未连接到房间')
      return
    }
    const socketId = socket.id
    const isModerator = (userId > 0 && moderators.includes(userId)) ||
      (!!targetSocketId && guestModerators.includes(targetSocketId))
    const event = isModerator ? 'dismiss-moderator' : 'appoint-moderator'
    socket.timeout(5000).emit(
      event,
      { roomId, userId, socketId: targetSocketId ?? '' },
      (error: Error | null, response?: { success: boolean; message?: string }) => {
        if (socket.id !== socketId || useRoomStore.getState().roomId !== roomId) return
        if (error || !response) {
          message.error('操作失败，请重试')
          return
        }
        if (response.success) {
          message.success(
            isModerator
              ? `已撤销 ${username || '该用户'} 的房管权限`
              : `已任命 ${username || '该用户'} 为房管`
          )
        } else {
          message.error(response.message || '操作失败')
        }
      }
    )
  }

  const handleSaveNickname = (value: string) => {
    const name = value.trim()
    if (!isValidDisplayName(name) || !renameDisplayName(name)) {
      setNicknameError('昵称需为 1~20 个字符')
      return false
    }
    message.success('昵称已更新')
  }

  // 只提交改动的那一项：客户端不知道现有密码，连着人数上限一起提交会把密码清空
  const saveSettings = (change: { password: string } | { maxViewers: number }) => {
    if (!socket) return
    socket.emit(
      'update-room-settings',
      { roomId, ...change },
      (response: { success: boolean; message?: string }) => {
        if (response.success) {
          message.success('房间设置已保存')
        } else {
          message.error(response.message || '保存失败')
        }
      }
    )
  }
  const handleSaveLimit = (value: string) => {
    const maxViewers = parseInt(value, 10)
    if (!(maxViewers >= 1 && maxViewers <= 100)) {
      message.warning('观众上限必须在 1-100 之间')
      return false
    }
    saveSettings({ maxViewers })
  }

  const captureMoviePermissionSession = (reqRoomId: string) => {
    const reqRevision = useRoomStore.getState().roomSessionRevision
    const reqServer = getLogicalApiUrl()
    return () => {
      const state = useRoomStore.getState()
      return state.roomId === reqRoomId && state.roomSessionRevision === reqRevision && getLogicalApiUrl() === reqServer
    }
  }

  /**
   * 添加影片权限（房间级点片开关）总开关。
   *
   * 只影响「成员能不能往影片列表里加片」，不影响已加入影片的切换播放；
   * 房主/root 与权限矩阵放行的人不受它约束。写库走 PUT movie-permission，
   * 成功后后端广播 movie:permission-changed，观众端据此显示/隐藏「添加影片」。
   */
  const handleToggleMoviePermission = async () => {
    if (!roomId || moviePermissionBusy || moviePermissionBusyKey !== null) return
    const next = !moviePermission.allowMembers
    setMoviePermissionBusy(true)
    const isCurrent = captureMoviePermissionSession(roomId)
    try {
      const updated = await updateMoviePermission(roomId, {
        allowMembers: next,
      })
      if (!isCurrent()) return
      setMoviePermission(updated)
      message.info(next ? '已允许成员添加影片' : '已关闭成员添加影片')
    } catch (err) {
      if (!isCurrent()) return
      console.error('[RoomInfoPanel] 更新添加影片权限失败:', err)
      message.error(err instanceof Error ? err.message : '更新点片权限失败')
    } finally {
      setMoviePermissionBusy(false)
    }
  }

  /**
   * 逐人点片权限：白名单（总开关关闭时单独放开）/ 黑名单（总开关开启时单独禁止）。
   *
   * 登录用户按 userId 记账；游客没有 userId，改按 guestId（浏览器侧稳定标识）
   * 记账，两种身份各有独立的名单，互不影响。
   */
  const handleToggleMemberMoviePermission = async (
    target: { userId?: number; guestId?: string },
    allowed: boolean
  ) => {
    const key =
      target.userId && target.userId > 0
        ? `u:${target.userId}`
        : `g:${target.guestId ?? ''}`
    if (!roomId || moviePermissionBusy || moviePermissionBusyKey !== null) return
    setMoviePermissionBusyKey(key)
    const isCurrent = captureMoviePermissionSession(roomId)
    try {
      const updated = await updateMoviePermission(roomId, {
        ...(target.userId && target.userId > 0
          ? { userId: target.userId }
          : { guestId: target.guestId }),
        allowed,
      })
      if (!isCurrent()) return
      setMoviePermission(updated)
    } catch (err) {
      if (!isCurrent()) return
      console.error('[RoomInfoPanel] 更新成员点片权限失败:', err)
      message.error(err instanceof Error ? err.message : '更新点片权限失败')
    } finally {
      setMoviePermissionBusyKey(null)
    }
  }

  const handleToggleRequireApproval = () => {
    if (!socket || !isHost) return
    const next = !roomSettings.requireApproval
    socket.emit(
      'update-room-settings',
      { roomId, requireApproval: next },
      (response: { success: boolean; message?: string }) => {
        if (response.success) {
          message.success(next ? '已开启房主审批' : '已关闭房主审批')
        } else {
          message.error(response.message || '操作失败')
        }
      }
    )
  }

  /** 成员菜单。没有可用操作时返回空数组，那一行不显示菜单按钮。 */
  const memberActions = (viewer: Member): PopupItem[] => {
    const userId = Number(viewer.userId) || 0
    // 不能操作自己
    if (viewer.socketId === socket?.id || (userId > 0 && userId === Number(currentUserId))) return []
    const viewerIsModerator = (userId > 0 && moderators.includes(userId)) || guestModerators.includes(viewer.socketId)
    const subject = { isHost, isModerator, role }
    const items: PopupItem[] = []
    if (isHost) {
      const movieTarget = userId > 0 ? { userId } : viewer.guestId ? { guestId: viewer.guestId } : null
      const movieAllowed = memberCanRequestMovie(moviePermission, userId, viewer.guestId)
      if (movieTarget) items.push({
        key: 'movie', title: movieAllowed ? '禁止添加影片' : '允许添加影片', disabled: moviePermissionBusyKey !== null || moviePermissionBusy,
        onSelect: () => void handleToggleMemberMoviePermission(movieTarget, !movieAllowed),
      })
      if (viewer.role !== 'root') items.push({
        key: 'moderator', title: viewerIsModerator ? '撤销房管' : '任命房管',
        onSelect: () => handleToggleModerator(userId, viewer.username, viewer.socketId),
      })
    }
    // 不能对 root 操作；禁言和踢出分别按权限矩阵判定（与后端 canViewerPerform 同语义）
    if (viewer.role === 'root') return items
    // 房管额外限制：不可操作房主或其他房管（与后端校验一致）
    const canActOnTarget = isHost || !viewerIsModerator
    // 禁言按 userId 存储，游客共享 userId=0 会误伤全体游客，所以游客没有这一项
    if ((isHost || canRoomViewerPerform(matrix, 'muteViewer', subject)) && userId > 0) items.push({
      key: 'mute', title: viewer.muted ? '解除禁言' : '禁言', disabled: !canActOnTarget,
      onSelect: () => handleToggleMute(viewer.userId, viewer.muted),
    })
    if (isHost) items.push({
      key: 'transfer', title: '转交房主',
      onSelect: () => setTransferTarget({ socketId: viewer.socketId, username: viewer.username }),
    })
    if (isHost || canRoomViewerPerform(matrix, 'kickViewer', subject)) items.push({
      key: 'kick', title: '移出房间', danger: true, disabled: !canActOnTarget,
      onSelect: () => setKickTarget(viewer),
    })
    return items
  }

  const isSelf = (viewer: Member) =>
    viewer.socketId === socket?.id || (Number(viewer.userId) > 0 && Number(viewer.userId) === Number(currentUserId))
  // 服务端的名单不含房主；自己是房主时把自己列在最前面
  const members: Member[] = isHost && !viewers.some(isSelf)
    ? [{ socketId: socket?.id ?? 'self', userId: Number(currentUserId) || undefined, username: roomDisplayName, role }, ...viewers]
    : viewers
  const describe = (viewer: Member) => {
    const userId = Number(viewer.userId) || 0
    const isMod = (userId > 0 && moderators.includes(userId)) || guestModerators.includes(viewer.socketId)
    return [
      isHost && isSelf(viewer) ? '房主' : isMod ? '房管' : '观众',
      isSelf(viewer) && '我',
      viewer.role && viewer.role !== 'user' && viewer.role in ROLE_LABELS && ROLE_LABELS[viewer.role as UserRole],
      viewer.muted && '已禁言',
      userId > 0 && `ID ${userId}`,
    ].filter(Boolean).join('，')
  }
  const nameOf = (viewer: Member | null) => viewer?.username || viewer?.socketId.slice(0, 8) || ''
  const close = () => setEditing(null)

  return (
    <>
      <Card>
        <Row title="名称" value={roomName || '未命名房间'} arrow={canRename} onClick={canRename ? () => setEditing('name') : undefined} />
        <Row title="房间号" value={roomId} end={<IconBtn icon="content_copy" label="复制房间号" onClick={() => void handleCopyRoomId()} />} />
        <Row title="分享链接" arrow onClick={handleCopyLink} />
        <Row title="我的昵称" value={roomDisplayName || '未设置'} arrow onClick={() => { setNicknameError(''); setEditing('nickname') }} />
        <Row title="连接状态" value={connected ? '已连接' : '未连接'} />
      </Card>

      <SmallTitle>成员 {members.length}</SmallTitle>
      <Card>
        {members.map((viewer) => (
          <Row
            key={viewer.socketId}
            pre={<span className="mx-av" aria-hidden="true">{[...nameOf(viewer)][0]?.toUpperCase()}</span>}
            title={nameOf(viewer)}
            sub={describe(viewer)}
            end={memberActions(viewer).length > 0
              ? <IconBtn icon="more_vert" label={`管理 ${nameOf(viewer)}`} aria-haspopup="menu" onClick={(event) => { setPicked(viewer); menu.show(event) }} />
              : undefined}
          />
        ))}
        {members.length === 0 && <div className="mx-empty">暂无其他在线用户</div>}
      </Card>

      {isHost && (
        <>
          <SmallTitle>加入</SmallTitle>
          <Card>
            <SwitchRow title="入房需要审批" sub="观众加入前需要房主同意" checked={roomSettings.requireApproval} onChange={handleToggleRequireApproval} />
            <Row title="房间密码" sub="设置后加入需要输入，root 账户除外" arrow onClick={() => setEditing('password')} />
            <Row title="观众上限" value={roomSettings.maxViewers == null ? undefined : `${roomSettings.maxViewers} 人`} sub="1 到 100 人" arrow onClick={() => setEditing('limit')} />
          </Card>
          <SmallTitle>播放</SmallTitle>
          <Card>
            <SwitchRow
              title="自动同意播放控制申请"
              sub="观众申请跳转、暂停、继续播放时直接通过"
              checked={autoApproveRequests}
              onChange={() => {
                toggleAutoApproveRequests()
                message.info(
                  autoApproveRequests
                    ? '已关闭自动同意播放控制申请'
                    : '已开启自动同意播放控制申请'
                )
              }}
            />
            <SwitchRow
              title="允许成员添加影片"
              sub="可在成员的菜单里单独允许或禁止"
              checked={moviePermission.allowMembers}
              disabled={moviePermissionBusy || moviePermissionBusyKey !== null}
              onChange={() => void handleToggleMoviePermission()}
            />
          </Card>
        </>
      )}

      <SmallTitle>更多</SmallTitle>
      <Card>
        {more}
        <Row title="权限说明" arrow onClick={() => setPermissionsOpen(true)} />
      </Card>

      <Popup open={menu.open} anchor={menu.anchor} items={picked ? memberActions(viewers.find((viewer) => viewer.socketId === picked.socketId) ?? picked) : []} onClose={menu.hide} />

      <Sheet open={permissionsOpen} title="权限说明" onClose={() => setPermissionsOpen(false)}>
        <Card>{PERMISSION_NOTES.map(([title, text]) => <Row key={title} title={title} sub={text} />)}</Card>
        <SmallTitle>账号角色</SmallTitle>
        <Card>{ROLE_NOTES.map(([key, text]) => <Row key={key} title={ROLE_LABELS[key]} sub={text} />)}</Card>
      </Sheet>

      <Dialog open={editing === 'name'} title="房间名称" ok="保存" field={{ label: '房间名称', value: roomName }} onOk={handleSaveName} onClose={close} />
      <Dialog open={editing === 'nickname'} title="我的昵称" text="显示在成员列表、评论区与语音中，仅对当前房间生效" ok="保存"
        field={{ label: '昵称', value: roomDisplayName }} error={nicknameError} onOk={handleSaveNickname} onClose={close} />
      <Dialog open={editing === 'password'} title="房间密码" text="留空保存会取消密码" ok="保存"
        field={{ label: '房间密码', placeholder: '新的密码' }} onOk={(value) => saveSettings({ password: value.trim() })} onClose={close} />
      <Dialog open={editing === 'limit'} title="观众上限" ok="保存"
        field={{ label: '观众上限', type: 'number', value: roomSettings.maxViewers == null ? '' : String(roomSettings.maxViewers) }} onOk={handleSaveLimit} onClose={close} />
      <Dialog open={pendingShareLink !== null} title="当前链接使用本机或内网地址"
        text={`${pendingShareLink && getAddressScope(new URL(pendingShareLink).hostname) === 'loopback'
          ? '该链接使用本机回环地址，其他设备无法打开。'
          : '该链接使用内网地址，通常只有同一网络中的设备能打开。'}跨网络分享时，请改用可访问的公网地址或已配置的内网穿透入口。`}
        ok="仍然复制" onOk={() => { if (pendingShareLink) void copyShareLink(pendingShareLink) }} onClose={() => setPendingShareLink(null)} />
      <Dialog open={transferTarget !== null} title={`把房主转交给 ${transferTarget?.username || '该观众'}？`} text="转交后你会变为观众，无法再管理房间"
        ok="转交" onOk={handleTransferHost} onClose={() => setTransferTarget(null)} />
      <Dialog open={kickTarget !== null} title={`把 ${nameOf(kickTarget)} 移出房间？`} ok="移出" danger
        onOk={() => { if (kickTarget) handleKick(kickTarget.socketId) }} onClose={() => setKickTarget(null)} />
    </>
  )
}
