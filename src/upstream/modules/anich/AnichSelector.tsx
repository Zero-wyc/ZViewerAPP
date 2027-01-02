import {
  AnimeSourceBrowser,
  type AnimeSourceBrowserProps,
} from '@/modules/room/components/AnimeSourceBrowser'
import { getAnichSources, searchAnich, getAnichEpisodes } from './api'

export function AnichSelector(props: AnimeSourceBrowserProps) {
  return (
    <AnimeSourceBrowser
      {...props}
      kind="anich"
      title="AniCh 番剧源"
      getSources={getAnichSources}
      search={searchAnich}
      getEpisodes={getAnichEpisodes}
    />
  )
}
