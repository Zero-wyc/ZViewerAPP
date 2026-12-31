import { useState } from 'react'
import { useThemeStore } from '@/store/themeStore'
import { BilibiliAccount } from '../BilibiliAccount'
import { isEmbeddedBilibiliHost } from '../../platform/bilibiliProxy'
import { THEME_OPTIONS } from './LookPage'
import { Sheet } from './layers'
import { Btn, Card, Note, Page, PickRow, Row, SmallTitle, Spinner } from './ui'
import type { AppUpdateState } from './useAppUpdate'

const LICENSES = [
  { title: 'HarmonyOS Sans', sub: '界面字体。Copyright 2021 Huawei Device Co., Ltd.', file: 'fonts/LICENSE-HarmonyOS-Sans.txt' },
  { title: 'Miuix、Material Symbols', sub: '界面参数、交互和图标，已用 CSS 重写。Apache-2.0', file: 'licenses/Miuix-Apache-2.0.txt' },
  { title: 'EasyTier', sub: 'LGPL-3.0', file: 'licenses/EasyTier-LGPL-3.0.txt' },
  { title: '全部第三方组件', sub: '来源和许可说明', file: 'licenses/THIRD-PARTY-NOTICES.md' },
]

export function SettingsPage({ updates }: { updates: AppUpdateState }) {
  const theme = useThemeStore()
  const [licenses, setLicenses] = useState(false)
  const [reading, setReading] = useState<{ title: string; text: string } | null>(null)
  const [readingOpen, setReadingOpen] = useState(false)
  const read = async (title: string, file: string) => {
    setReading({ title, text: '' })
    setReadingOpen(true)
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}${file}`)
      if (!response.ok) throw new Error('missing')
      setReading({ title, text: await response.text() })
    } catch { setReading({ title, text: '无法读取许可文件' }) }
  }
  return <Page title="设置">
    <SmallTitle>外观</SmallTitle>
    <Card>
      <PickRow title="主题模式" value={theme.mode} options={THEME_OPTIONS} onPick={theme.setMode} />
      <Row title="外观与背景" sub="圆角、玻璃、背景图" arrow onClick={() => window.dispatchEvent(new Event('mobile-appearance-open'))} />
    </Card>
    {isEmbeddedBilibiliHost() && <><SmallTitle>账号</SmallTitle><Card><BilibiliAccount row /></Card></>}
    <SmallTitle>关于</SmallTitle>
    <Card>
      <Row title="检查更新" sub={updates.checking ? '正在检查' : updates.message || '启动时会自动检查'} value={updates.checking ? <Spinner /> : updates.info ? `V${updates.info.version}${updates.info.build ? `，构建 ${updates.info.build}` : ''}` : ''}
        onClick={() => { if (updates.checking) return; if (updates.update) updates.setOpen(true); else void updates.check(false) }} />
      <Row title="发布记录" sub={!updates.open && updates.visitError} arrow onClick={() => void updates.visit(updates.releasesUrl)} />
      <Row title="开源许可" sub="界面使用 HarmonyOS Sans 字体" arrow onClick={() => setLicenses(true)} />
    </Card>
    <Sheet open={licenses} title="开源许可" onClose={() => setLicenses(false)}>
      <Card>{LICENSES.map(item => <Row key={item.file} title={item.title} sub={item.sub} arrow onClick={() => void read(item.title, item.file)} />)}</Card>
    </Sheet>
    <Sheet open={readingOpen} title={reading?.title ?? ''} onClose={() => setReadingOpen(false)}>
      <Card><div className="mx-notes">{reading?.text || '正在读取'}</div></Card>
    </Sheet>
  </Page>
}

/** 新版本弹层：版本、大小、完整更新说明和下载。 */
export function UpdateSheet({ updates }: { updates: AppUpdateState }) {
  const { update, info, platform } = updates
  const name = platform === 'harmony' ? '鸿蒙' : '安卓'
  return <Sheet open={updates.open && Boolean(update)} title="发现新版本" onClose={() => updates.setOpen(false)}
    foot={<>{updates.visitError && <Note role="alert"><span className="mx-st-bad">{updates.visitError}</span></Note>}<div className="mx-actions upd"><Btn primary onClick={() => { if (update) void updates.visit(update.downloadUrl) }}>下载{name}安装包</Btn></div></>}>
    {update && <>
      <Card><Row title={`V${update.version}`} sub={`当前 V${info?.version ?? ''}，${name}安装包 ${(update.size / 1024 / 1024).toFixed(1)} MB，在系统浏览器下载`} /></Card>
      <SmallTitle>更新说明</SmallTitle>
      <Card><div className="mx-notes">{update.notes.replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.*?)\*\*/g, '$1') || '此版本包含体验改进与问题修复。'}</div></Card>
    </>}
  </Sheet>
}
