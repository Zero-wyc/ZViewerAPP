import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Send, MessageSquareQuote, MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Space } from '@/components/ui/Space'
import { Switch } from '@/components/ui/Switch'
import { Text } from '@/components/ui/Typography'
import { Avatar } from '@/components/ui/Avatar'
import { message } from '@/components/ui/message'
import { SegmentedToggle } from '@/components/ui/SegmentedToggle'
import { useRoomDisplayName } from '@/modules/room/hooks/useRoomDisplayName'
import { useAuthStore } from '@/store/authStore'
import { useRoomStore } from '@/store/roomStore'
import { cn, formatIsoTime } from '@/lib/utils'
import type { Socket } from 'socket.io-client'
import { DanmakuTrackCard } from '@/modules/room/watch-together/DanmakuTrackCard'
import { RealtimeDanmakuCard } from '@/modules/room/watch-together/RealtimeDanmakuCard'

export interface CommentItem {
  id: number
  roomId: string
  username: string
  content: string
  isDanmaku: boolean
  createdAt: string
}

interface CommentPanelProps {
  socket: Socket | null
  roomId: string
  /**
   * 仅显示评论区（隐藏弹幕轨道 / 实时弹幕 Tab）。
   * 投屏模式下弹幕轨道与实时弹幕无意义，仅 watch-together 模式启用。
   */
  commentsOnly?: boolean
  /**
   * 是否显示「以弹幕形式发送」开关（默认 true，保持投屏场景行为）。
   * 一起听等无视频画面的场景传 false——弹幕没有渲染层，发了也无人可见。
   */
  allowDanmaku?: boolean
  /** 收到实时评论时通知外层，聊天弹层关闭期间用于维护未读数。 */
  onNewComment?: (comment: CommentItem) => void
}

interface SendCommentResponse {
  success: boolean
  message?: string
}

interface CommentHistoryResponse {
  success: boolean
  comments?: CommentItem[]
  message?: string
}

function getInitials(name: string) {
  return name.slice(0, 2).toUpperCase()
}

/**
 * 评论的收发、历史拉取和自动滚动。CommentPanel 与客户端的聊天页共用。
 * view 变化时重新滚到底部；follow=false 关闭自动滚动。
 */
export function useRoomComments({
  socket,
  roomId,
  view,
  follow = true,
  onNewComment,
}: {
  socket: Socket | null
  roomId: string
  view: string
  follow?: boolean
  onNewComment?: (comment: CommentItem) => void
}) {
  const { name: roomDisplayName } = useRoomDisplayName(roomId)
  const currentUser = useAuthStore((state) => state.user)
  // 读取 watch-together 模式下的当前播放进度，用于 send-danmaku 持久化实时弹幕记录
  // screen-share 模式下 currentTime 始终为 0，无影响
  const videoCurrentTime = useRoomStore(
    (state) => state.watchTogether.currentTime
  )
  const [comments, setComments] = useState<CommentItem[]>([])
  const [input, setInput] = useState('')
  const seenCommentIdsRef = useRef(new Set<number>())
  const [sending, setSending] = useState(false)
  const [sendAsDanmaku, setSendAsDanmaku] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const [autoScroll, setAutoScroll] = useState(follow)
  const autoPausedRef = useRef(false)
  const listHeightRef = useRef(0)
  const pinToBottom = (list: HTMLDivElement) => {
    listHeightRef.current = list.clientHeight
    list.scrollTop = list.scrollHeight
  }
  const scrollResumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearResumeTimer = () => {
    if (scrollResumeTimer.current !== null) {
      clearTimeout(scrollResumeTimer.current)
      scrollResumeTimer.current = null
    }
  }

  useEffect(() => clearResumeTimer, [])

  useEffect(() => {
    if (follow) return
    clearResumeTimer()
    autoPausedRef.current = false
    setAutoScroll(false)
  }, [follow])

  const handleCommentScroll = () => {
    const list = listRef.current
    if (!list || !follow) return
    // 列表自己变高变矮也会触发滚动事件，这不是用户在往上翻
    if (autoScroll && list.clientHeight !== listHeightRef.current) {
      pinToBottom(list)
      return
    }
    const awayFromBottom = list.scrollHeight - list.clientHeight - list.scrollTop > 8
    if (!awayFromBottom) {
      clearResumeTimer()
      if (autoPausedRef.current) {
        autoPausedRef.current = false
        setAutoScroll(true)
      }
      return
    }
    if (!autoScroll && !autoPausedRef.current) return
    autoPausedRef.current = true
    if (autoScroll) setAutoScroll(false)
    clearResumeTimer()
    scrollResumeTimer.current = setTimeout(() => {
      scrollResumeTimer.current = null
      if (!autoPausedRef.current) return
      autoPausedRef.current = false
      setAutoScroll(true)
    }, 5000)
  }

  const toggleAutoScroll = () => {
    clearResumeTimer()
    autoPausedRef.current = false
    setAutoScroll((prev) => !prev)
  }

  useEffect(() => {
    if (!socket || !roomId) return

    const handleNewComment = (comment: CommentItem) => {
      if (seenCommentIdsRef.current.has(comment.id)) return
      seenCommentIdsRef.current.add(comment.id)
      onNewComment?.(comment)
      setComments((prev) => [...prev, comment])
    }

    socket.on('new-comment', handleNewComment)

    // 请求评论历史，带重试机制。
    // socket 连接后可能还没 join room（isInRoom 校验失败），延迟重试直到成功。
    let retryCount = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    const fetchHistory = () => {
      socket.emit(
        'comment-history',
        { roomId },
        (response: CommentHistoryResponse) => {
          if (response.success && response.comments) {
            for (const comment of response.comments) seenCommentIdsRef.current.add(comment.id)
            setComments(response.comments)
          } else if (retryCount < 5) {
            retryCount++
            retryTimer = setTimeout(fetchHistory, 800)
          }
        }
      )
    }

    // socket 已连接时立即请求，否则等 connect 事件
    if (socket.connected) {
      fetchHistory()
    } else {
      const onConnect = () => fetchHistory()
      socket.on('connect', onConnect)
      return () => {
        socket.off('new-comment', handleNewComment)
        socket.off('connect', onConnect)
        if (retryTimer) clearTimeout(retryTimer)
      }
    }

    return () => {
      socket.off('new-comment', handleNewComment)
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [socket, roomId, onNewComment])

  useLayoutEffect(() => {
    const list = listRef.current
    if (autoScroll && follow && list) pinToBottom(list)
  }, [autoScroll, comments, view, follow])

  // 键盘弹出、提示区出现都会让列表变矮，跟随状态下要重新贴到底部
  useEffect(() => {
    const list = listRef.current
    if (!list || !autoScroll || !follow || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => pinToBottom(list))
    observer.observe(list)
    return () => observer.disconnect()
  }, [autoScroll, view, follow])

  const handleSend = (asDanmaku = false) => {
    if (!socket || !roomId) return
    const content = input.trim()
    if (!content) {
      message.warning('请输入评论内容')
      return
    }

    setSending(true)
    socket.emit(
      'send-comment',
      { roomId, content, isDanmaku: asDanmaku },
      (response: SendCommentResponse) => {
        if (!response.success) {
          setSending(false)
          message.error(response.message ?? '发送失败')
          return
        }

        if (asDanmaku) {
          socket.emit(
            'send-danmaku',
            { roomId, content, videoTime: videoCurrentTime },
            (danmakuResponse: SendCommentResponse) => {
              setSending(false)
              if (danmakuResponse.success) {
                setInput('')
              } else {
                message.error(danmakuResponse.message ?? '弹幕发送失败')
              }
            }
          )
        } else {
          setSending(false)
          setInput('')
        }
      }
    )
  }

  const handleSendComment = () => handleSend(sendAsDanmaku)

  return {
    comments, input, setInput, sending, sendAsDanmaku, setSendAsDanmaku,
    listRef, autoScroll, toggleAutoScroll, handleCommentScroll, handleSendComment,
    roomDisplayName, currentUser,
    ownNames: [roomDisplayName, currentUser?.username].filter(Boolean) as string[],
  }
}

export function CommentPanel({
  socket,
  roomId,
  commentsOnly = false,
  allowDanmaku = true,
  onNewComment,
}: CommentPanelProps) {
  const [rightPanelTab, setRightPanelTab] = useState<
    'comments' | 'tracks' | 'realtime'
  >('comments')
  const {
    comments, input, setInput, sending, sendAsDanmaku, setSendAsDanmaku,
    listRef, autoScroll, toggleAutoScroll, handleCommentScroll, handleSendComment,
    roomDisplayName, currentUser,
  } = useRoomComments({ socket, roomId, view: rightPanelTab, onNewComment })

  return (
    <div className="glass-card flex min-h-0 flex-1 flex-col gap-3 overflow-hidden rounded-[var(--md-sys-shape-corner)] p-4">
      {!commentsOnly && (
        <SegmentedToggle
          options={[
            { value: 'comments', label: '评论区' },
            { value: 'tracks', label: '弹幕轨道' },
            { value: 'realtime', label: '实时弹幕' },
          ]}
          value={rightPanelTab}
          onChange={(v) => setRightPanelTab(v as typeof rightPanelTab)}
        />
      )}
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        {commentsOnly || rightPanelTab === 'comments' ? (
          <div className="flex h-full min-h-0 flex-col gap-3">
            <div
              ref={listRef}
              onScroll={handleCommentScroll}
              className="glass-bg flex-1 min-h-0 overflow-y-auto rounded-[var(--md-sys-shape-corner)] p-3"
            >
              {comments.length === 0 ? (
                // 空状态独立于评论列表流：占满评论区空白处并水平垂直居中
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center">
                  <MessagesSquare
                    className="h-8 w-8 opacity-40"
                    style={{
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  />
                  <Text type="secondary" className="text-center text-xs">
                    暂无评论，快来第一条吧
                  </Text>
                </div>
              ) : (
                <Space
                  direction="vertical"
                  className="w-full"
                  size="sm"
                  align="start"
                >
                  {comments.map((comment, idx) => (
                    <div
                      key={comment.id}
                      className={cn(
                        'zen-comment-enter rounded-[var(--md-sys-shape-corner)] border p-2 transition-all hover:shadow-sm hover:-translate-y-0.5',
                        comment.isDanmaku
                          ? 'border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-primary-container)]'
                          : 'border-transparent bg-[var(--glass-bg)] hover:border-[var(--md-sys-color-outline-variant)]'
                      )}
                      style={
                        {
                          '--item-delay': `${Math.min(idx, 8) * 40}ms`,
                        } as React.CSSProperties
                      }
                    >
                      <div className="flex items-start gap-1.5">
                        <Avatar
                          size="sm"
                          fallback={
                            <span className="text-[9px] font-medium">
                              {getInitials(comment.username)}
                            </span>
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1">
                              <Text
                                className="text-[11px] font-medium leading-tight"
                                style={{ color: 'var(--md-sys-color-primary)' }}
                              >
                                {comment.username}
                              </Text>
                              {comment.isDanmaku && (
                                <span
                                  className="inline-flex items-center gap-0.5 rounded-full px-1 py-0.5 text-[9px] font-medium leading-none"
                                  style={{
                                    backgroundColor:
                                      'var(--md-sys-color-primary)',
                                    color: 'var(--md-sys-color-on-primary)',
                                  }}
                                >
                                  <MessageSquareQuote className="h-2.5 w-2.5" />
                                  弹幕
                                </span>
                              )}
                            </div>
                            <Text
                              type="secondary"
                              className="text-[9px] leading-none"
                            >
                              {formatIsoTime(comment.createdAt)}
                            </Text>
                          </div>
                          <Text className="mt-0.5 break-words text-xs leading-snug">
                            {comment.content}
                          </Text>
                        </div>
                      </div>
                    </div>
                  ))}
                </Space>
              )}
            </div>
            <Space className="comment-composer w-full" size="sm">
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    handleSendComment()
                  }
                }}
                placeholder={`${(roomDisplayName || currentUser?.username) ?? ''} 说点什么…`}
                className="flex-1"
              />
              <Button
                variant="primary"
                size="sm"
                loading={sending}
                icon={<Send className="h-4 w-4" />}
                onClick={handleSendComment}
              >
                发送
              </Button>
            </Space>
            <div className="comment-footer-toggles flex flex-wrap items-center justify-between gap-2">
              {allowDanmaku && (
                <Switch
                  label="以弹幕形式发送"
                  checked={sendAsDanmaku}
                  onChange={(e) => setSendAsDanmaku(e.target.checked)}
                />
              )}
              <div className="ml-auto">
                <Switch
                  label="自动滚动"
                  checked={autoScroll}
                  onChange={toggleAutoScroll}
                />
              </div>
            </div>
          </div>
        ) : rightPanelTab === 'tracks' ? (
          <DanmakuTrackCard />
        ) : (
          <RealtimeDanmakuCard />
        )}
      </div>
    </div>
  )
}
