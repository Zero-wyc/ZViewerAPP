import { useState } from 'react'
import { getApiUrl } from '@/lib/api'
import { musicCoverUrl } from '@/modules/music/utils/neteaseImage'
import { serverResource } from '../../serverUrl'
import { Icon } from '../ui'

/** 哔哩哔哩封面有防盗链，走服务端的公开图片接口；其余直接加载。 */
function posterUrl(cover?: string | null): string {
  if (!cover) return ''
  const base = getApiUrl() || location.origin, proxied = musicCoverUrl(cover, 200, base)
  return serverResource(base, proxied.includes('/api/stream/proxy-image?') ? proxied : cover)
}

/** 片单缩略图。没有封面或加载失败时显示图标。 */
export function MoviePoster({ cover }: { cover?: string | null }) {
  const url = posterUrl(cover)
  const [failed, setFailed] = useState('')
  return <span className="rm-poster" aria-hidden="true">
    {url && failed !== url ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(url)} /> : <Icon name="movie_f" />}
  </span>
}
