import type { Socket } from 'socket.io-client'
import { useRoomComments } from '@/components/CommentPanel'
import { formatIsoTime } from '@/lib/utils'
import { Icon, Spinner } from '../ui'

/** 一起看、投屏的聊天：气泡列表加底部输入条。收发和自动滚动的逻辑在 CommentPanel 的 useRoomComments。 */
export function ChatPanel({ socket, roomId, active, follow }: { socket: Socket | null; roomId: string; active: boolean; follow: boolean }) {
  const chat = useRoomComments({ socket, roomId, view: String(active), follow })
  const { comments, sendAsDanmaku } = chat
  return <div className="rm-chat">
    <div ref={chat.listRef} className="rm-chat-list" onScroll={chat.handleCommentScroll}>
      {comments.length === 0 && <div className="mx-empty">还没有消息</div>}
      {comments.map((comment, index) => {
        const previous = comments[index - 1], me = chat.ownNames.includes(comment.username)
        // 同一个人连着发的只写一次名字；弹幕要标出来，所以单独起一组
        const first = !previous || previous.username !== comment.username || previous.isDanmaku !== comment.isDanmaku
          || Date.parse(comment.createdAt) - Date.parse(previous.createdAt) > 180_000
        return <div key={comment.id} className="rm-msg" data-me={me ? '' : undefined} data-first={first ? '' : undefined}>
          {!me && <span className="mx-av" aria-hidden="true">{[...comment.username][0]?.toUpperCase()}</span>}
          <div className="rm-msg-b">
            {first && <div className="rm-msg-n">{!me && <b>{comment.username}</b>}{comment.isDanmaku && <em>弹幕</em>}<time>{formatIsoTime(comment.createdAt)}</time></div>}
            <span className="rm-msg-t">{comment.content}</span>
          </div>
        </div>
      })}
    </div>
    <form className="rm-composer comment-composer" onSubmit={event => { event.preventDefault(); if (!chat.sending) chat.handleSendComment() }}>
      <button type="button" className="rm-round rm-dmk" aria-pressed={sendAsDanmaku} aria-label="以弹幕形式发送" title="以弹幕形式发送" onClick={() => chat.setSendAsDanmaku(!sendAsDanmaku)}>弹</button>
      <input value={chat.input} aria-label="聊天内容" placeholder={sendAsDanmaku ? '发条弹幕' : '说点什么'} enterKeyHint="send" autoComplete="off"
        onChange={event => chat.setInput(event.target.value)} />
      <button type="submit" className="rm-round rm-send" aria-label="发送" disabled={chat.sending}>{chat.sending ? <Spinner /> : <Icon name="send_f" />}</button>
    </form>
  </div>
}
