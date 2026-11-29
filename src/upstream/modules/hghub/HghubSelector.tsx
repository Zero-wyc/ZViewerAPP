import {
  AnimeSourceBrowser,
  type AnimeSourceBrowserProps,
} from '@/modules/room/components/AnimeSourceBrowser'
import { getHghubSources, getHghubEpisodes, searchHghub } from './api'

async function getSelectorSources() {
  const sources = await getHghubSources()
  if (!sources.length) {
    throw new Error('还没有可用的插件，请在管理面板「来源库」里导入 HPP 插件')
  }
  return sources
}

export function HghubSelector(props: AnimeSourceBrowserProps) {
  if (!props.open) return null
  return (
    <AnimeSourceBrowser
      {...props}
      kind="hghub"
      title="HGhub 插件源"
      getSources={getSelectorSources}
      search={searchHghub}
      getEpisodes={getHghubEpisodes}
    />
  )
}
