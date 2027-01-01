import { useEffect, useRef, useState } from 'react'
import { aggregateEdgeStats, type ShareEdgeStats } from '@/modules/screen-sharing/core/edge-stats'
import { t } from '@/i18n'
import type { ConnectionLogEntry } from '@/modules/piik-share/connection-log'
import type { ScreenShareSettings } from '../platform/contracts'
import { Card, Icon, PillBtn } from './miuix/ui'
import './screen-share-diagnostics.css'

const stateLabels = { new: '等待', connecting: '连接中', connected: '已连接', disconnected: '暂时断开', failed: '失败', closed: '已关闭' }
const reasons = { none: '无', cpu: '编码性能', bandwidth: '带宽', other: '其他' }
const number = (value: number | null | undefined, suffix: string, digits = 0) => value == null || !Number.isFinite(value) ? '暂无' : `${value.toFixed(digits)} ${suffix}`

function formatClock(at: number): string {
  const date = new Date(at)
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

async function copyLogs(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.readOnly = true
    textarea.className = 'screen-share-log-copy-buffer'
    const focused = document.activeElement
    document.body.append(textarea)
    try {
      textarea.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      textarea.remove()
      if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    }
  }
}

function ConnectionLogSection({ entries, onClear }: { entries: ConnectionLogEntry[]; onClear?: () => void }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef(true)
  useEffect(() => {
    const list = listRef.current
    if (list && pinnedRef.current) list.scrollTop = list.scrollHeight
  }, [entries, open])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    const text = entries.map(entry => {
      const line = `${formatClock(entry.at)} [${entry.level.toUpperCase()}] ${t(entry.message, entry.vars)}`
      return entry.detail ? `${line}  (${entry.detail})` : line
    }).join('\n')
    if (await copyLogs(text)) setCopied(true)
  }
  return <section className="screen-share-log">
    <div className="screen-share-log-header">
      <PillBtn aria-expanded={open} onClick={() => { pinnedRef.current = true; setOpen(!open) }}><Icon name="keyboard_arrow_down" />连接日志</PillBtn>
      <PillBtn onClick={copy}>{copied ? '已复制' : '复制'}</PillBtn>
      {onClear && <PillBtn onClick={onClear}>清空</PillBtn>}
    </div>
    {open && <div className="screen-share-log-list" ref={listRef} onScroll={({ currentTarget: list }) => {
      pinnedRef.current = list.scrollTop + list.clientHeight >= list.scrollHeight - 8
    }}>
      {entries.map(entry => <div className="screen-share-log-row" key={entry.id}>
        <time>{formatClock(entry.at)}</time>
        <span className="screen-share-log-dot" data-level={entry.level} role="img" aria-label={entry.level} />
        <span>{t(entry.message, entry.vars)}{entry.detail && <> <small>{entry.detail}</small></>}</span>
      </div>)}
    </div>}
  </section>
}

export function ScreenShareDiagnostics({ edges, settings, overlay = false, relaying = false, connectionLog, onClearConnectionLog }: {
  edges: ShareEdgeStats[]
  settings?: ScreenShareSettings
  overlay?: boolean
  relaying?: boolean
  connectionLog?: ConnectionLogEntry[]
  onClearConnectionLog?: () => void
}) {
  const aggregate = aggregateEdgeStats(edges)
  return <Card className={`screen-share-diagnostics-card${overlay ? ' screen-share-diagnostics-overlay' : ''}`}>
    <details className="screen-share-diagnostics">
      <summary><Icon name="monitor_heart_f" /><span>连接与画质</span><Icon name="keyboard_arrow_down" /></summary>
      <div className="screen-share-diagnostics-content">
        <p>连接 {aggregate.connectedCount} / {aggregate.edgeCount}{relaying ? ' · 服务器转发' : ''} · {edges.some(edge => edge.direction === 'inbound') ? '接收' : '发送'} {number(aggregate.bitrate == null ? null : aggregate.bitrate / 1e6, 'Mbps', 2)}</p>
        {settings && <>
          <p>目标 {number(settings.targetFrameRate, 'fps')} · 采集配置 {number(settings.configuredFrameRate, 'fps')} · 采集实测 {settings.frameRateMeasured ? number(settings.frameRate, 'fps', 1) : '暂无'}</p>
          {settings.videoReason && <p>{settings.videoReason}</p>}
          {!settings.encoders?.length && <p>等待观众连接后读取编码参数</p>}
          {settings.encoders?.map((encoder, index) => <p key={`${encoder.connectionId}-${index}`}>
            编码 {encoder.connectionId.slice(-8)}：上限 {number(encoder.maxFrameRate, 'fps')} · 缩放 {number(encoder.scaleResolutionDownBy, '倍', 1)} · 码率上限 {encoder.maxBitrate === undefined ? '未设置' : number(encoder.maxBitrate / 1e6, 'Mbps', 2)}
            {encoder.active === false ? ' · 编码已停用' : ''} · 退化策略 {encoder.degradationPreference ?? '系统未返回'}{encoder.reason ? ` · ${encoder.reason}` : ''}
          </p>)}
        </>}
        {edges.length === 0 && <p>尚无媒体连接</p>}
        {edges.map(edge => <div className="screen-share-diagnostics-edge" key={edge.connectionId}>
          <strong>{edge.direction === 'inbound' ? '接收' : '发送'} {edge.connectionId.slice(-8)} · {stateLabels[edge.state]}</strong>
          <dl>
            <dt>画面</dt><dd>{edge.stats.resolution ? `${edge.stats.resolution.width} × ${edge.stats.resolution.height}` : '暂无'} · {edge.stats.codec ?? '暂无'}</dd>
            <dt>实测</dt><dd>{number(edge.stats.frameRate, 'fps', 1)} · {number(edge.stats.bitrate == null ? null : edge.stats.bitrate / 1e6, 'Mbps', 2)}</dd>
            <dt>网络</dt><dd>{number(edge.quality?.rttMs ?? edge.stats.rttMs, 'ms')} · 丢包 {number((edge.quality?.packetLossRate ?? edge.stats.windowPacketLossRate) == null ? null : (edge.quality?.packetLossRate ?? edge.stats.windowPacketLossRate)! * 100, '%', 1)}</dd>
            <dt>编码</dt><dd>{number(edge.stats.encodeMsPerFrame, 'ms/帧', 1)} · 受限 {edge.stats.qualityLimitationReason ? reasons[edge.stats.qualityLimitationReason] : '暂无'}</dd>
          </dl>
        </div>)}
        {connectionLog && connectionLog.length > 0 && <ConnectionLogSection entries={connectionLog} onClear={onClearConnectionLog} />}
      </div>
    </details>
  </Card>
}