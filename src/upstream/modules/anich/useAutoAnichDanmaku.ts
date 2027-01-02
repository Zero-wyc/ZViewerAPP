import { useEffect } from 'react'
import { useRoomStore } from '@/store/roomStore'
import {
  cancelAutoAnichDanmaku,
  clearAutoAnichDanmaku,
  syncAutoAnichDanmaku,
} from './autoDanmaku'

function currentAnich({ movies, currentMovieId } = useRoomStore.getState()) {
  const movie = movies.find((item) => item.id === currentMovieId)
  const meta = movie?.sourceMeta
  if (movie?.sourceType !== 'anich' || !meta || !('episode' in meta)) return null
  return { episode: meta.episode, title: meta.originalTitle || movie.title || '' }
}

/** 仅房主为正在播放的 AniCh 分集挂弹幕，观众靠房间轨道同步。 */
export function useAutoAnichDanmaku(isHost: boolean, sourceType: string): void {
  // 片单每次刷新都会换新对象，按分集 id 判断，避免没有弹幕的分集反复请求
  const episodeId = useRoomStore((state) => currentAnich(state)?.episode.id ?? '')
  useEffect(() => {
    if (!isHost) return
    const current = currentAnich()
    if (current) void syncAutoAnichDanmaku(current.episode, current.title)
    // 片单还没到时 currentMovieId 可能为空，但正在放的仍是 AniCh，不要清理
    else if (sourceType !== 'anich') void clearAutoAnichDanmaku()
  }, [isHost, episodeId, sourceType])
  useEffect(() => {
    if (isHost) return () => cancelAutoAnichDanmaku()
  }, [isHost])
}
