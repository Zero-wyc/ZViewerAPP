/**
 * 共享的媒体端点：一条边一个 RTCPeerConnection。
 *
 * 与语音的 `VoiceEndpoint` 同构，但共享只有**单向**媒体：父节点发、子节点收。
 * 所以这一层比语音简单——不需要「中间节点转发」，也不需要按 publication 拆轨。
 *
 * 拓扑完全由服务端的 `route-update` 决定：
 *  - `assignment.childPeerIds` 里有 candidate 的 childPeerId → 我是父，主动 offer；
 *  - `assignment.upstream` 指向某个 peer → 我是子，等对方 offer。
 *
 * 结算由**子节点**发起：PC 连上后发 `route-transport-connected`，服务端把它
 * 记成候选成功并把这条边广播成 active。父节点发这个没人认。
 */
import {
  type PiikClientMessage,
  type PiikIceConfig,
  type PiikRouteAssignment,
  type PiikRouteUpdate,
  type PiikServerMessage,
  type PiikServerSignalMessage,
  type PiikSfuConfigMessage,
  type PiikSfuSignalMessage,
  type PiikSignalPayload,
} from '../piik-signal/protocol.ts'
import type { EncoderHealthSample } from '../screen-sharing/core/encoder-health.ts'
import type { ShareEdgeStats } from '../screen-sharing/core/edge-stats.ts'
import {
  samplePeerQuality,
  type PeerQualityBaseline,
} from '../screen-sharing/core/peer-quality.ts'
import {
  sampleShareStats,
  type StatsBaseline,
} from '../screen-sharing/core/stats.ts'
import {
  configureVideoSender,
  type QualityProfile,
  type VideoSenderParameterReadback,
} from '../screen-sharing/core/quality.ts'
import { t } from '../piik-signal/text.ts'
import {
  CONNECTION_LOG_LIMIT,
  candidateFromInit,
  describeCandidate,
  describeSelectedPair,
  type ConnectionLogEntry,
  type ConnectionLogLevel,
} from './connection-log.ts'

export interface ShareEndpointHandlers {
  send: (message: PiikClientMessage) => boolean
  /** 这条边收到了远端媒体。 */
  onStream: (connectionId: string, stream: MediaStream) => void
  onStateChange: (connectionId: string, state: RTCPeerConnectionState) => void
  onRouteFailure?: () => void
  /** 不传就不收集连接日志。 */
  onLog?: (entry: ConnectionLogEntry) => void
}

interface Edge {
  pc: RTCPeerConnection
  connectionId: string
  /** 对端 peerId。 */
  remotePeerId: string
  /** 我是父节点（发起方）。 */
  offerer: boolean
  /** 最近一次 route-update 的版本，结算候选时原样带回。 */
  revision: number
  /** 远端描述还没到之前先攒着候选。 */
  pendingCandidates: RTCIceCandidateInit[]
  remoteReady: boolean
  /** 已发过 `route-ready`；一条边只结算一次。 */
  settled: boolean
  /** 已报过 `route-failed`。 */
  reported: boolean
  stream: MediaStream
  negotiating?: boolean
  needsNegotiation?: boolean
  recoveryTimer?: ReturnType<typeof setTimeout>
}

/** 最近一次 SFU 候选：等 `sfu-config` / `sfu-signal` 到达后再开工。 */
interface SfuRoute {
  revision: number
  publicationGeneration: string
  connectionId: string
  /** 路由生效后，服务端用 active 广播的版本转发 ICE 候选。 */
  activeRevision?: number
}

/** SFU 订阅边的对端永远是服务器，与按 peerId 换父的直连边分开存。 */
interface SfuEdge {
  pc: RTCPeerConnection
  connectionId: string
  publicationGeneration: string
  /** 结算时原样带回候选的版本。 */
  revision: number
  pendingCandidates: RTCIceCandidateInit[]
  remoteReady: boolean
  /** 订阅端已发过 `route-ready`。 */
  settled: boolean
  stream: MediaStream
  recoveryTimer?: ReturnType<typeof setTimeout>
  disconnectTimer?: ReturnType<typeof setTimeout>
  queue: Promise<void>
}

/** 观众等不到服务端 offer 时，隔多久补一次 `subscribe`。 */
const SFU_SUBSCRIBE_RETRY_MS = 3_000

/**
 * 一条出边的编码健康采样。
 *
 * `EncoderHealthSample` 是按连接判定的（基线、窗口），共享是多条边同时出，
 * 所以采样必须带上 `connectionId`——否则两条边的计数器会互相污染，
 * 心跳式的一高一低会让判据永远得不出结论。
 */
export interface ShareHealthSample extends EncoderHealthSample {
  connectionId: string
}

export class ShareEndpoint {
  private iceConfig: PiikIceConfig
  private localStream: MediaStream | null
  private readonly handlers: ShareEndpointHandlers
  private readonly edges = new Map<string, Edge>()
  private readonly sfuEdges = new Map<string, SfuEdge>()
  private sfuRoute: SfuRoute | null = null
  private sfuSubscribeTimer: ReturnType<typeof setTimeout> | null = null
  /** 上游推过来的流；观众当中转节点时，把它原样转给下游。 */
  private incoming: MediaStream | null = null
  /** 每条边的统计基线；边关掉就跟着丢，避免连接码复用后拿旧基线做差。 */
  private readonly statBaselines = new Map<string, StatsBaseline>()
  /** 出边的观众侧反馈基线（`remote-inbound-rtp`，房主才能拿到）。 */
  private readonly qualityBaselines = new Map<string, PeerQualityBaseline>()
  /** 当前上游（父）的 peerId；换父时用来判断哪条入边该关。 */
  private upstreamPeerId = ''
  private revision = 0
  private closed = false
  /** 房主是否暂停了共享：暂停期间新建的边也要立刻停发。 */
  private sendingPaused = false
  private readonly logEntries: ConnectionLogEntry[] = []
  private logSeq = 0

  get receivingPeer(): RTCPeerConnection | null {
    return this.sfuReceivingPeer ?? [...this.edges.values()].find(edge => !edge.offerer)?.pc ?? null
  }

  /** 观众的共享是否来自服务端转发。 */
  get relaySubscribed(): boolean {
    return this.sfuReceivingPeer !== null
  }

  private get sfuReceivingPeer(): RTCPeerConnection | null {
    for (const edge of this.sfuEdges.values()) {
      if (edge.pc.connectionState !== 'closed') return edge.pc
    }
    return null
  }

  private current(edge: Edge | SfuEdge): boolean {
    const edges = 'offerer' in edge ? this.edges : this.sfuEdges
    return !this.closed && edges.get(edge.connectionId) === edge
  }

  constructor(
    iceConfig: PiikIceConfig,
    localStream: MediaStream | null,
    handlers: ShareEndpointHandlers
  ) {
    this.iceConfig = iceConfig
    this.localStream = localStream
    this.handlers = handlers
  }

  setIceConfig(config: PiikIceConfig): void {
    this.iceConfig = config
  }

  private log(
    level: ConnectionLogLevel,
    message: string,
    vars?: ConnectionLogEntry['vars'],
    detail?: string
  ): void {
    if (!this.handlers.onLog) return
    const entry: ConnectionLogEntry = { id: ++this.logSeq, at: Date.now(), level, message }
    if (vars) entry.vars = vars
    if (detail) entry.detail = detail
    this.logEntries.push(entry)
    if (this.logEntries.length > CONNECTION_LOG_LIMIT) this.logEntries.shift()
    try {
      this.handlers.onLog(entry)
    } catch {
      /* 展示层异常不能打断协商。 */
    }
  }

  connectionLog(): ConnectionLogEntry[] {
    return [...this.logEntries]
  }

  private observeIce(edge: Edge | SfuEdge): void {
    if (!this.handlers.onLog) return
    const { pc, connectionId } = edge
    pc.onicecandidateerror = (event) => {
      if (!this.current(edge)) return
      this.log(
        'warn',
        'STUN 服务器不可达：{{url}}',
        { url: event.url || '-' },
        `code=${event.errorCode}${event.errorText ? ` ${event.errorText}` : ''}`
      )
    }
    pc.oniceconnectionstatechange = () => {
      if (!this.current(edge)) return
      const state = pc.iceConnectionState
      this.log(state === 'failed' ? 'error' : 'info', 'ICE 状态：{{state}}', { state }, connectionId)
    }
  }

  private logLocalCandidate(edge: Edge | SfuEdge, candidate: RTCIceCandidate): void {
    if (!this.handlers.onLog) return
    const summary = describeCandidate(candidate) ?? candidateFromInit(candidate)
    if (summary) this.log('info', '收集到本地候选：{{candidate}}', { candidate: summary }, edge.connectionId)
  }

  private logRemoteCandidate(edge: Edge | SfuEdge, candidate: RTCIceCandidateInit): void {
    if (!this.handlers.onLog) return
    const summary = candidateFromInit(candidate)
    if (summary) this.log('info', '收到远端候选：{{candidate}}', { candidate: summary }, edge.connectionId)
  }

  private async logSelectedPair(edge: Edge | SfuEdge, relay = false): Promise<void> {
    if (!this.handlers.onLog || !this.current(edge) || typeof edge.pc.getStats !== 'function') return
    try {
      const report = await this.statsReport(edge)
      if (!this.current(edge) || edge.pc.connectionState !== 'connected') return
      const pair = describeSelectedPair(report)
      if (!pair) return
      this.log(
        'ok',
        // 服务器转发时选中的是到服务器的候选对，不能写成「打洞成功」
        relay ? '已选中到服务器的候选对：{{local}} ↔ {{remote}}' : '打洞成功：{{local}} ↔ {{remote}}',
        { local: pair.local, remote: pair.remote },
        pair.rttMs === null ? edge.connectionId : `${edge.connectionId} · RTT ${pair.rttMs} ms`
      )
    } catch {
      /* 统计读取失败时跳过候选对记录。 */
    }
  }

  /**
   * 换本地推出去的流（换采集源 / 换分辨率）。
   *
   * 走 `replaceTrack` 而不是 `addTrack`：前者不重协商，观众端无感；
   * 后者会触发出价方重新 offer，四五个观众就是四五次重协商。
   * 首帧之前建的边可能还没有对应 sender（`addTrack` 时机早于视频轨），
   * 这种情况退化成 `addTrack`，由浏览器自己补一次协商。
   */
  async replaceLocalStream(stream: MediaStream | null): Promise<void> {
    this.localStream = stream
    if (!stream) return
    // 暂停中换源：只记住新流，别把轨挂回去——恢复时按当前流统一换上。
    if (this.sendingPaused) return
    const tracks = stream.getTracks()
    for (const edge of this.edges.values()) {
      if (!edge.offerer) continue
      for (const track of tracks) {
        const sender = edge.pc
          .getSenders()
          .find((item) => item.track?.kind === track.kind)
        if (sender) {
          try {
            await sender.replaceTrack(track)
          } catch {
            /* 连接已经关了 */
          }
          continue
        }
        try {
          edge.pc.addTrack(track, stream)
        } catch {
          /* 连接已经关了 */
        }
      }
    }
  }

  /**
   * 把档位写到所有出边的发送参数上，并**回读**浏览器实际接受了什么。
   *
   * 不重采集也不重协商，只是让编码器改目标：`maxFramerate` 与
   * `scaleResolutionDownBy`（自动降档靠它把画面缩小，不重新采集——
   * 重开会弹一次画面选择器，观众端也会黑一帧）。码率不下发：屏幕共享
   * 不设上限，带宽由浏览器拥塞控制与中继的逐边 pacing 决定。
   *
   * 返回每条出边的回读结果：`setParameters` 只是请求，浏览器可以按自己的
   * 策略钉住帧率甚至忽略降采样。不回读就等于默认一切照办，用户看到的档位
   * 和真正发出去的画面会不一致，界面上还毫无提示。
   */
  async applyEncoding(
    profile: QualityProfile
  ): Promise<VideoSenderParameterReadback[]> {
    const readbacks: VideoSenderParameterReadback[] = []
    for (const edge of this.edges.values()) {
      if (!edge.offerer) continue
      for (const sender of edge.pc.getSenders()) {
        if (sender.track?.kind !== 'video') continue
        try {
          readbacks.push(await configureVideoSender(sender, profile))
        } catch {
          /* 浏览器不接受这组参数，或连接已经关了：不该让调用方当成失败 */
        }
      }
    }
    return readbacks
  }

  /**
   * 每条出边采一次编码健康。
   *
   * 取 `outbound-rtp`(video) 的 `framesEncoded` 与它挂的 `media-source.frames`，
   * 加上 `qualityLimitationReason`——CPU 受限时浏览器已经明说编不动了，
   * 不必等帧数。采样是观测性的：任何一步失败都只跳过这条边，不影响媒体。
   */
  async healthSamples(): Promise<ShareHealthSample[]> {
    const samples: ShareHealthSample[] = []
    for (const [connectionId, edge] of this.edges) {
      if (!edge.offerer) continue
      const report = await edge.pc.getStats().catch(() => null)
      if (!report) continue

      let framesEncoded: number | null = null
      let outboundId: string | null = null
      let sourceId: string | null = null
      let limitation: EncoderHealthSample['limitation'] = null
      report.forEach((entry) => {
        const stat = entry as {
          type?: string
          kind?: string
          id?: string
          framesEncoded?: number
          mediaSourceId?: string
          qualityLimitationReason?: string
        }
        if (stat.type !== 'outbound-rtp' || stat.kind !== 'video') return
        if (typeof stat.framesEncoded !== 'number') return
        // simulcast 时同一路会有多条 outbound-rtp，取编码量最大的一条
        // （全尺寸那层），与旧实现 HostPeer 的口径一致。
        if (framesEncoded !== null && stat.framesEncoded <= framesEncoded)
          return
        framesEncoded = stat.framesEncoded
        outboundId = stat.id ?? null
        sourceId = stat.mediaSourceId ?? null
        limitation =
          (stat.qualityLimitationReason as EncoderHealthSample['limitation']) ??
          null
      })
      if (framesEncoded === null) continue

      const source = sourceId
        ? (report.get(sourceId) as { frames?: number } | undefined)
        : undefined
      samples.push({
        connectionId,
        outboundId,
        sourceId,
        // 统计报告的 timestamp 精度因浏览器而异，统一用本地时钟算窗口长度。
        timestamp: Date.now(),
        framesEncoded,
        sourceFrames: typeof source?.frames === 'number' ? source.frames : null,
        limitation,
      })
    }
    return samples
  }

  /**
   * 每条边的用量。
   *
   * 每条边自带一份采样基线：窗口速率（帧率、码率、丢包率、编码耗时）只能靠
   * 两次采样做差得出，共用基线会让两条边互相减出负数。复用单 PC 那套
   * `sampleShareStats`，口径与 `chrome://webrtc-internals` 一致。
   *
   * 一条边只取一个方向：房主的边只有出、观众的边只有入，面板上不会出现
   * 「同一条边两个方向都为零」的困惑。
   */
  async stats(): Promise<ShareEdgeStats[]> {
    const out: ShareEdgeStats[] = []
    for (const [connectionId, edge] of this.edges) {
      const report = await this.statsReport(edge)
      if (!report || !this.current(edge)) continue
      const sample = sampleShareStats(
        this.statBaselines.get(connectionId) ?? null,
        report
      )
      this.statBaselines.set(connectionId, sample.baseline)
      // 出边额外读一份 `remote-inbound-rtp`：观众丢了几个包、报的 RTT 是多少，
      // 只有这侧的回传报告里有；入边没有这行，跳过。
      let quality: ShareEdgeStats['quality']
      if (edge.offerer) {
        const peer = samplePeerQuality(
          this.qualityBaselines.get(connectionId) ?? null,
          report
        )
        this.qualityBaselines.set(connectionId, peer.baseline)
        quality = peer.quality
      }
      out.push({
        connectionId,
        direction: edge.offerer ? 'outbound' : 'inbound',
        state: edge.pc.connectionState,
        stats: sample.stats,
        quality,
      })
    }
    // 中转边同样要进统计，否则服务端转发时连接数和码率都会空白。
    for (const [connectionId, edge] of this.sfuEdges) {
      const report = await this.statsReport(edge)
      if (!report || !this.current(edge)) continue
      const sample = sampleShareStats(this.statBaselines.get(connectionId) ?? null, report)
      this.statBaselines.set(connectionId, sample.baseline)
      out.push({ connectionId, direction: 'inbound', state: edge.pc.connectionState, stats: sample.stats })
    }
    return out
  }

  private statsReport(edge: Edge | SfuEdge): Promise<RTCStatsReport | null> {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), 4000)
      edge.pc.getStats().then(report => { clearTimeout(timer); resolve(report) },
        () => { clearTimeout(timer); resolve(null) })
    })
  }

  /**
   * 暂停/恢复所有出边的发送。
   *
   * 服务端的 `set-sharing-paused` 只管路由拓扑（不再分配新候选、中止正在
   * 进行的分配），已经连上的直连边它碰不到——媒体是浏览器之间直接走的，
   * 服务端不发包也就停不了包。所以「暂停」要真的冻结画面，必须由发送端
   * 把轨摘掉：`replaceTrack(null)` 停发但保留 PC 与 transceiver，恢复时
   * 换回当前流即可，不用重新协商，观众也不会掉线。
   *
   * 用 transceiver 找 sender 而不是 `getSenders().find(s => s.track.kind)`：
   * 摘掉轨之后 `sender.track` 就是 null，找不回它是音频还是视频。
   */
  async setSending(paused: boolean): Promise<void> {
    this.sendingPaused = paused
    for (const edge of this.edges.values()) {
      if (!edge.offerer) continue
      await this.applySending(edge, paused)
    }
  }

  private async applySending(edge: Edge, paused: boolean): Promise<void> {
    const tracks = (this.localStream ?? this.incoming)?.getTracks() ?? []
    for (const transceiver of edge.pc.getTransceivers()) {
      if (transceiver.direction === 'stopped') continue
      const kind = transceiver.receiver.track.kind
      const desired = paused
        ? null
        : (tracks.find((track) => track.kind === kind) ?? null)
      try {
        await transceiver.sender.replaceTrack(desired)
      } catch {
        /* 连接已经关了 */
      }
    }
  }

  /** 一条边的连接状态，用于面板展示。 */
  stateOf(connectionId: string): RTCPeerConnectionState | null {
    return this.edges.get(connectionId)?.pc.connectionState ??
      this.sfuEdges.get(connectionId)?.pc.connectionState ?? null
  }

  connectionIds(): string[] {
    return [...this.edges.keys(), ...this.sfuEdges.keys()]
  }

  close(): void {
    this.closed = true
    this.log('info', t('会话已关闭'))
    for (const edge of this.edges.values()) {
      clearTimeout(edge.recoveryTimer)
      try {
        edge.pc.close()
      } catch {
        /* 已经关了 */
      }
    }
    this.edges.clear()
    this.clearSfuSubscribe()
    this.sfuRoute = null
    for (const edge of this.sfuEdges.values()) this.dropSfuEdge(edge.connectionId, edge)
    this.statBaselines.clear()
    this.qualityBaselines.clear()
  }

  /** 处理一条下行消息；不认识的直接忽略。 */
  handle(message: PiikServerMessage): void {
    if (this.closed) return
    switch (message.type) {
      case 'authenticated':
        return
      case 'route-update':
        this.applyRoute(message as PiikRouteUpdate)
        return
      case 'signal':
        this.applySignal(message as PiikServerSignalMessage)
        return
      case 'sfu-config':
        this.applySfuConfig(message as unknown as PiikSfuConfigMessage)
        return
      case 'sfu-signal':
        this.applySfuSignal(message as unknown as PiikSfuSignalMessage)
        return
      default:
        return
    }
  }

  // ==================== 路由 ====================

  private applyRoute(update: PiikRouteUpdate): void {
    if (update.revision < this.revision) return
    this.revision = Math.max(this.revision, update.revision)
    // 服务端只把 route-update 发给当事人，所以拿到手的 assignment 就是自己那份。
    // 换父完全靠这里发现：父节点掉线后 controller 重新分配，我会收到一条
    // upstream 指向新父的 prepare（以及随后的 active 广播）。
    if (update.assignment) this.applyAssignment(update.assignment)
    if (update.phase !== 'prepare') {
      const route = this.sfuRoute
      if (route && this.sfuEdges.get(route.connectionId)?.settled) {
        route.activeRevision = update.revision
      }
      return
    }
    const candidate = update.candidate
    if (!candidate) return
    // 服务端直连优先、SFU 兜底。SFU 候选不带 SDP，等服务端推 offer。
    if (candidate.transport === 'sfu') {
      if (update.assignment.upstream.kind !== 'sfu') return
      const route: SfuRoute = {
        revision: update.revision,
        publicationGeneration: update.assignment.sfuPublicationGeneration ?? '',
        connectionId: candidate.connectionId,
      }
      if (this.matchesSfuRoute(route)) return
      for (const [id, edge] of this.sfuEdges) this.dropSfuEdge(id, edge)
      this.sfuRoute = route
      this.armSfuSubscribe(route)
      this.log('warn', t('直连不可用，改为从服务器接收'), undefined, route.connectionId)
      return
    }
    if (candidate.transport !== 'direct') return
    // 我只在「我是父」的时候主动发起。子节点等 offer，由 signal 分支建边。
    if (!update.assignment.childPeerIds.includes(candidate.childPeerId)) return
    if (this.edges.has(candidate.connectionId)) return
    for (const [id, old] of this.edges) {
      if (old.offerer && old.remotePeerId === candidate.childPeerId) this.dropEdge(id, old)
    }

    const edge = this.createEdge(
      candidate.connectionId,
      candidate.childPeerId,
      true,
      update.revision
    )
    if (!edge) return
    void this.offer(edge, candidate.connectionId)
  }

  /**
   * 对齐自己的上游。
   *
   * 父节点离开时，controller 会把它的子树重新挂到别处；新父会收到
   * prepare 并主动 offer，我这边只要把旧父的边关掉、等新 offer 即可。
   * 关边必须**不发** `route-failed`——报失败会让 controller 把这次的
   * 重新分配也判死，子节点会一直重连不上。
   */
  private applyAssignment(assignment: PiikRouteAssignment): void {
    const upstream = assignment.upstream
    const nextPeerId =
      upstream && upstream.kind === 'peer' ? String(upstream.peerId ?? '') : ''
    const changed = nextPeerId !== this.upstreamPeerId
    this.upstreamPeerId = nextPeerId
    // 上游换成 sfu（空 peerId）时同样要把直连的入边关掉。
    for (const [connectionId, edge] of [...this.edges]) {
      if (edge.offerer) {
        if (!assignment.childPeerIds.includes(edge.remotePeerId)) this.dropEdge(connectionId, edge)
        continue
      }
      if (nextPeerId && edge.remotePeerId === nextPeerId) continue
      this.dropEdge(connectionId, edge)
    }
    // 上游不再是这一代 SFU 时，关掉订阅边，避免新旧画面互相覆盖。
    if (upstream?.kind !== 'sfu' ||
        (this.sfuRoute && (assignment.sfuPublicationGeneration ?? '') !== this.sfuRoute.publicationGeneration)) {
      this.clearSfuSubscribe()
      this.sfuRoute = null
      for (const [id, edge] of this.sfuEdges) this.dropSfuEdge(id, edge)
    }
    if (changed) {
      // 旧的上游流已经作废，等新父的 track 到达再接管转发。
      this.incoming = null
    }
  }

  private applySignal(message: PiikServerSignalMessage): void {
    const payload = message.payload
    if (!payload || typeof payload.connectionId !== 'string') return
    const connectionId = payload.connectionId
    const from = String(message.fromPeerId ?? '')
    let edge = this.edges.get(connectionId)
    if (!from || (edge && edge.remotePeerId !== from)) return

    if (payload.kind === 'candidate') {
      const candidate = payload.candidate
      if (!candidate) return
      if (!edge) return
      this.logRemoteCandidate(edge, candidate)
      if (!edge.remoteReady) {
        edge.pendingCandidates.push(candidate)
        return
      }
      void edge.pc.addIceCandidate(candidate).catch(() => {
        /* 过期候选：对端已经重协商掉了，丢掉即可 */
      })
      return
    }

    if (payload.kind !== 'description') return
    const description = payload.description
    if (!description) return

    if (description.type === 'offer') {
      // 子节点：收到 offer 才建边。父节点不会收到 offer（一条边只有一个方向）。
      if (!edge) {
        if (from !== this.upstreamPeerId) return
        for (const [id, old] of [...this.edges]) if (!old.offerer) this.dropEdge(id, old)
        edge = this.createEdge(connectionId, from, false, this.revision) ?? undefined
        if (!edge) return
      }
      void this.answer(edge, connectionId, description.sdp)
      return
    }

    if (!edge) return
    void this.acceptAnswer(edge, description.sdp)
  }

  // ==================== SFU 中转 ====================

  private matchesSfuRoute(message: SfuRoute, allowActive = false): boolean {
    const route = this.sfuRoute
    return !!route && route.connectionId === message.connectionId &&
      route.publicationGeneration === message.publicationGeneration &&
      (route.revision === message.revision || (allowActive && route.activeRevision === message.revision))
  }

  /** 配置只授权订阅边，等服务端推 offer，避免和自动准备的订阅抢跑。 */
  private applySfuConfig(config: PiikSfuConfigMessage): void {
    if (!this.matchesSfuRoute(config) || this.sfuEdges.has(config.connectionId)) return
    this.createSfuEdge(config)
  }

  private applySfuSignal(message: PiikSfuSignalMessage): void {
    if (!this.matchesSfuRoute(message, message.kind === 'candidate')) return
    if (message.kind === 'candidate') {
      const candidate = message.candidate
      // 候选结束（null）是协议允许的，服务端不再有候选可发。
      if (!candidate) return
      const edge = this.sfuEdges.get(message.connectionId) ?? this.createSfuEdge(message)
      if (!edge) return
      this.logRemoteCandidate(edge, candidate)
      if (!edge.remoteReady) {
        edge.pendingCandidates.push(candidate)
        return
      }
      void edge.pc.addIceCandidate(candidate).catch(() => {
        /* 过期候选：连接已经重协商掉了 */
      })
      return
    }
    if (message.kind === 'description' && message.description?.type === 'offer') {
      this.acceptSfuOffer(message, message.description.sdp)
    }
  }

  private acceptSfuOffer(route: SfuRoute, sdp: string): void {
    this.clearSfuSubscribe()
    const edge = this.sfuEdges.get(route.connectionId) ?? this.createSfuEdge(route)
    if (!edge) return
    // 服务端主动推送的 offer 和 ICE 重启的 offer 可能接连到达。
    edge.queue = edge.queue.then(async () => {
      if (!this.current(edge)) return
      try {
        edge.remoteReady = false
        await edge.pc.setRemoteDescription({ type: 'offer', sdp })
        if (!this.current(edge)) return
        edge.remoteReady = true
        for (const candidate of edge.pendingCandidates.splice(0)) {
          if (!this.current(edge)) return
          await edge.pc.addIceCandidate(candidate).catch(() => {
            /* 过期候选：继续回放后续候选 */
          })
        }
        if (!this.current(edge)) return
        const answer = await edge.pc.createAnswer()
        if (!this.current(edge)) return
        await edge.pc.setLocalDescription(answer)
        this.sendSfuSignal(edge, {
          kind: 'description',
          description: { type: 'answer', sdp: answer.sdp ?? '' },
        })
      } catch {
        this.dropSfuEdge(edge.connectionId, edge)
      }
    })
  }

  private createSfuEdge({ connectionId, publicationGeneration, revision }: SfuRoute): SfuEdge | null {
    let pc: RTCPeerConnection
    try {
      pc = new RTCPeerConnection({ iceServers: this.iceConfig.iceServers ?? [] })
    } catch {
      return null
    }
    const edge: SfuEdge = {
      pc,
      connectionId,
      publicationGeneration,
      revision,
      pendingCandidates: [],
      remoteReady: false,
      settled: false,
      stream: new MediaStream(),
      queue: Promise.resolve(),
    }
    this.sfuEdges.set(connectionId, edge)
    // 中转卡住时请服务端做 ICE 重启（subscribe），并计入会话的媒体恢复上限。
    this.armRecovery(edge, 20_000)
    this.log('info', t('开始从服务器拉流'), undefined, connectionId)
    pc.onicecandidate = (event) => {
      if (!this.current(edge) || !event.candidate) return
      this.logLocalCandidate(edge, event.candidate)
      this.sendSfuSignal(edge, { kind: 'candidate', candidate: event.candidate.toJSON() })
    }
    this.observeIce(edge)
    pc.ontrack = ({ track }) => {
      if (!this.current(edge)) return
      if (!edge.stream.getTracks().includes(track)) edge.stream.addTrack(track)
      this.incoming = edge.stream
      this.handlers.onStream(connectionId, edge.stream)
      this.log('ok', track.kind === 'audio' ? t('收到远端声音') : t('收到远端画面'), undefined, connectionId)
      this.relayToChildren(track)
    }
    pc.onconnectionstatechange = () => {
      if (!this.current(edge)) return
      const state = pc.connectionState
      this.handlers.onStateChange(connectionId, state)
      if (state === 'connected') {
        clearTimeout(edge.recoveryTimer)
        edge.recoveryTimer = undefined
        clearTimeout(edge.disconnectTimer)
        edge.disconnectTimer = undefined
        this.settleSfu(edge)
        this.log('ok', t('服务器转发已建立'), undefined, connectionId)
        void this.logSelectedPair(edge, true)
      } else if (state === 'disconnected' && !edge.disconnectTimer) {
        this.armRecovery(edge, 12_000, true)
      }
      // SFU 失败由服务端按超时判定，这里只关本地连接。
      if (state === 'failed') {
        this.log('error', t('服务器转发失败'), undefined, connectionId)
        this.dropSfuEdge(connectionId, edge)
      }
    }
    return edge
  }

  /** 订阅端连上后结算，口径与直连边一致。 */
  private settleSfu(edge: SfuEdge): void {
    if (!this.current(edge) || edge.settled) return
    edge.settled = true
    const revision = edge.revision || this.revision
    this.handlers.send({ type: 'route-transport-connected', revision, connectionId: edge.connectionId })
    this.handlers.send({ type: 'route-ready', revision, phase: 'prepare' })
  }

  private dropSfuEdge(connectionId: string, edge: SfuEdge): void {
    if (this.sfuEdges.get(connectionId) !== edge) return
    this.sfuEdges.delete(connectionId)
    if (this.sfuRoute?.connectionId === connectionId) {
      this.sfuRoute = null
      this.clearSfuSubscribe()
    }
    clearTimeout(edge.recoveryTimer)
    clearTimeout(edge.disconnectTimer)
    this.statBaselines.delete(connectionId)
    if (this.incoming === edge.stream) this.incoming = null
    try {
      edge.pc.close()
    } catch {
      /* 已经关了 */
    }
    if (!this.closed) this.handlers.onStateChange(connectionId, 'closed')
  }

  /** 服务端主动推的 offer 丢了才补一次 `subscribe`。 */
  private armSfuSubscribe(route: SfuRoute): void {
    this.clearSfuSubscribe()
    this.sfuSubscribeTimer = setTimeout(() => {
      this.sfuSubscribeTimer = null
      if (this.closed || this.sfuRoute !== route) return
      this.sendSfuSignal(route, { kind: 'subscribe' })
    }, SFU_SUBSCRIBE_RETRY_MS)
  }

  private clearSfuSubscribe(): void {
    if (this.sfuSubscribeTimer !== null) {
      clearTimeout(this.sfuSubscribeTimer)
      this.sfuSubscribeTimer = null
    }
  }

  private sendSfuSignal(
    route: SfuRoute | SfuEdge,
    payload: Pick<PiikSfuSignalMessage, 'kind' | 'description' | 'candidate'>
  ): void {
    if ('pc' in route && !this.current(route)) return
    this.handlers.send({
      type: 'sfu-signal',
      revision: route.revision,
      publicationGeneration: route.publicationGeneration,
      connectionId: route.connectionId,
      ...payload,
    })
  }

  // ==================== 协商 ====================

  private createEdge(
    connectionId: string,
    remotePeerId: string,
    offerer: boolean,
    revision: number
  ): Edge | null {
    let pc: RTCPeerConnection
    try {
      pc = new RTCPeerConnection({
        iceServers: this.iceConfig.iceServers ?? [],
      })
    } catch {
      return null
    }
    const edge: Edge = {
      pc,
      connectionId,
      remotePeerId,
      offerer,
      revision,
      pendingCandidates: [],
      remoteReady: false,
      settled: false,
      reported: false,
      stream: new MediaStream(),
    }
    this.edges.set(connectionId, edge)
    if (!offerer) this.armRecovery(edge, 20_000)

    // 房主发自己的屏幕；观众当中间节点时发的是上游推过来的流。
    // 服务端不复制媒体，中间节点必须自己把收到的轨挂到下游连接上。
    const source = this.localStream ?? this.incoming
    if (source && offerer) {
      for (const track of source.getTracks()) pc.addTrack(track, source)
      // 暂停期间新进来的观众不该看到画面：挂上轨后立刻摘掉。
      if (this.sendingPaused) void this.applySending(edge, true)
    }
    if (offerer && !source && pc.addTransceiver) {
      pc.addTransceiver('video', { direction: 'sendonly' })
      pc.addTransceiver('audio', { direction: 'sendonly' })
    }
    pc.onnegotiationneeded = () => {
      if (!this.current(edge) || !edge.offerer) return
      edge.needsNegotiation = true
      void this.offer(edge, connectionId)
    }

    this.log(
      'info',
      offerer ? t('开始建立直连（发起方）') : t('开始建立直连（接收方）'),
      undefined,
      connectionId
    )
    pc.onicecandidate = (event) => {
      if (!this.current(edge)) return
      const candidate = event.candidate
      // 候选结束（null）不转发：协议允许，但服务端只认真正的候选。
      if (!candidate) return
      this.logLocalCandidate(edge, candidate)
      this.sendSignal(remotePeerId, {
        kind: 'candidate',
        connectionId,
        candidate: candidate.toJSON(),
      })
    }
    this.observeIce(edge)
    pc.ontrack = (event) => {
      if (!this.current(edge) || edge.offerer) return
      const track = event.track
      if (!edge.stream.getTracks().includes(track)) edge.stream.addTrack(track)
      // 只有入边的流算「上游」。换父后 incoming 被清空，新父的 track
      // 到达时会重新接管；旧边的 track 已随连接关闭而 ended。
      this.incoming = edge.stream
      this.handlers.onStream(connectionId, edge.stream)
      this.log('ok', track.kind === 'audio' ? t('收到远端声音') : t('收到远端画面'), undefined, connectionId)
      this.relayToChildren(track)
    }
    pc.onconnectionstatechange = () => {
      if (!this.current(edge)) return
      if (!edge.offerer) this.handlers.onStateChange(connectionId, pc.connectionState)
      if (pc.connectionState === 'connected') {
        clearTimeout(edge.recoveryTimer)
        edge.recoveryTimer = undefined
        this.settle(edge, connectionId)
        void this.logSelectedPair(edge)
      }
      if (!edge.offerer && pc.connectionState === 'disconnected' && !edge.recoveryTimer) this.armRecovery(edge, 12_000)
      if (pc.connectionState === 'failed') this.fail(edge, connectionId)
    }
    return edge
  }

  private async offer(edge: Edge, connectionId: string): Promise<void> {
    if (!this.current(edge) || edge.negotiating ||
        (edge.pc.signalingState && edge.pc.signalingState !== 'stable')) return
    edge.negotiating = true
    edge.needsNegotiation = false
    try {
      if (this.sendingPaused) await this.applySending(edge, true)
      if (!this.current(edge)) return
      const offer = await edge.pc.createOffer()
      if (!this.current(edge)) return
      await edge.pc.setLocalDescription(offer)
      if (!this.current(edge)) return
      this.sendSignal(edge.remotePeerId, {
        kind: 'description',
        connectionId,
        description: { type: 'offer', sdp: offer.sdp ?? '' },
      })
    } catch {
      if (this.current(edge)) this.fail(edge, connectionId)
    } finally { edge.negotiating = false }
  }

  private async answer(
    edge: Edge,
    connectionId: string,
    sdp: string
  ): Promise<void> {
    try {
      await edge.pc.setRemoteDescription({ type: 'offer', sdp })
      if (!this.current(edge)) return
      edge.remoteReady = true
      for (const candidate of edge.pendingCandidates.splice(0))
        await edge.pc.addIceCandidate(candidate)
      const answer = await edge.pc.createAnswer()
      await edge.pc.setLocalDescription(answer)
      if (!this.current(edge)) return
      this.sendSignal(edge.remotePeerId, {
        kind: 'description',
        connectionId,
        description: { type: 'answer', sdp: answer.sdp ?? '' },
      })
    } catch {
      this.fail(edge, connectionId)
    }
  }

  private async acceptAnswer(edge: Edge, sdp: string): Promise<void> {
    try {
      await edge.pc.setRemoteDescription({ type: 'answer', sdp })
      if (!this.current(edge)) return
      edge.remoteReady = true
      for (const candidate of edge.pendingCandidates.splice(0))
        await edge.pc.addIceCandidate(candidate)
      if (edge.needsNegotiation) void this.offer(edge, edge.connectionId)
    } catch {
      this.fail(edge, edge.connectionId)
    }
  }

  // ==================== 结算 ====================

  /**
   * 把上游刚到的轨补挂到已经建好的下游连接上。
   *
   * 中间节点的 offer 可能在首帧之前就发出去了，那时 `incoming` 还是空的；
   * 等轨到了再 addTrack，浏览器会自动触发一次重协商（offerer 侧）。
   */
  private relayToChildren(track: MediaStreamTrack | null): void {
    if (!track) return
    for (const edge of this.edges.values()) {
      if (!edge.offerer) continue
      const already = edge.pc
        .getSenders()
        .some((sender) => sender.track === track)
      if (already) continue
      const transceiver = edge.pc.getTransceivers?.().find(item =>
        item.receiver.track.kind === track.kind && item.direction !== 'stopped')
      if (transceiver) {
        void transceiver.sender.replaceTrack(this.sendingPaused ? null : track).catch(() => {
          if (this.current(edge)) this.fail(edge, edge.connectionId)
        })
        continue
      }
      try {
        edge.pc.addTrack(track, new MediaStream([track]))
        edge.needsNegotiation = true
        void this.offer(edge, edge.connectionId)
      } catch {
        /* 连接已经关了 */
      }
    }
  }

  private settle(edge: Edge, connectionId: string): void {
    if (!this.current(edge)) return
    if (edge.settled || edge.offerer) return
    edge.settled = true
    const revision = edge.revision || this.revision
    this.handlers.send({
      type: 'route-transport-connected',
      revision,
      connectionId,
    })
    this.handlers.send({ type: 'route-ready', revision, phase: 'prepare' })
  }

  /**
   * 边失败。
   *
   * 只在「当前上游还是这条边的对端」时上报，对齐 Piik 的
   * `reportActivePeerRouteFailure`：换父之后旧边会自然断开，这时候再报
   * `route-failed` 会把 controller 刚做完的重新分配判死，子节点反复重连不上。
   * 父侧的出边也不报——服务端只认候选的子端点。
   */
  private fail(edge: Edge, connectionId: string): void {
    if (!this.current(edge)) return
    if (edge.reported) return
    edge.reported = true
    this.log('error', t('直连失败，等待重新分配'), undefined, connectionId)
    if (!edge.offerer && this.upstreamPeerId === edge.remotePeerId) {
      this.handlers.send({
        type: 'route-failed',
        revision: edge.revision || this.revision,
        phase: edge.settled ? 'active' : 'prepare',
        connectionId,
      })
    }
    this.dropEdge(connectionId, edge)
    if (!edge.offerer) this.handlers.onRouteFailure?.()
  }

  private armRecovery(edge: Edge | SfuEdge, delay: number, afterDisconnect = false): void {
    const disconnecting = afterDisconnect && !('offerer' in edge) ? edge : null
    const timer = setTimeout(() => {
      if (disconnecting) disconnecting.disconnectTimer = undefined
      else edge.recoveryTimer = undefined
      if (!this.current(edge) || edge.pc.connectionState === 'connected') return
      if ('offerer' in edge) {
        this.fail(edge, edge.connectionId)
        return
      }
      // 两个计时器同时等待时，本轮只请求一次重启。
      clearTimeout(edge.disconnectTimer)
      edge.disconnectTimer = undefined
      this.sendSfuSignal(edge, { kind: 'subscribe' })
      this.handlers.onRouteFailure?.()
      if (this.current(edge)) this.armRecovery(edge, 20_000)
    }, delay)
    if (disconnecting) {
      disconnecting.disconnectTimer = timer
    } else {
      clearTimeout(edge.recoveryTimer)
      edge.recoveryTimer = timer
    }
  }

  /** 本地关掉一条边；不向服务端上报。 */
  private dropEdge(connectionId: string, edge: Edge): void {
    if (this.edges.get(connectionId) !== edge) return
    this.edges.delete(connectionId)
    clearTimeout(edge.recoveryTimer)
    this.statBaselines.delete(connectionId)
    this.qualityBaselines.delete(connectionId)
    if (this.incoming === edge.stream) this.incoming = null
    try {
      edge.pc.close()
    } catch {
      /* 已经关了 */
    }
    if (!edge.offerer) this.handlers.onStateChange(connectionId, 'closed')
  }

  private sendSignal(targetPeerId: string, payload: PiikSignalPayload): void {
    this.handlers.send({
      type: 'signal',
      targetPeerId,
      payload,
    })
  }
}

export type { PiikRouteAssignment }
