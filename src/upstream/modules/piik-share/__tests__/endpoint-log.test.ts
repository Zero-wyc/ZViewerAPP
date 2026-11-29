/**
 * 连接日志的产出：ICEServer 事件要真的被记录成面板能显示的行。
 *
 * 纯函数（候选摘要、选中候选对）另有 connection-log.test.ts 覆盖；这里盯的是
 * 「endpoint 有没有把事件接上」——尤其是 `icecandidateerror` 这条，它决定了
 * 面板能不能回答「为什么没有公网候选」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ShareEndpoint } from '../endpoint.ts'
import type { ConnectionLogEntry } from '../connection-log.ts'

interface FakeCandidate {
  toJSON: () => { candidate: string }
  type: string
  protocol: string
  address: string
  port: number
}

class FakeRemoteCandidate {
  type = 'srflx'
  protocol = 'udp'
  address = '203.0.113.2'
  port = 5001
}

class FakePeerConnection {
  static instances: FakePeerConnection[] = []
  connectionState = 'new'
  remoteDescriptions: unknown[] = []
  onicecandidate:
    ((event: { candidate: FakeCandidate | null }) => void) | null = null
  onicecandidateerror:
    | ((event: { url: string; errorCode: number; errorText?: string }) => void)
    | null = null
  oniceconnectionstatechange: (() => void) | null = null
  ontrack: ((event: { track: unknown }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  iceConnectionState = 'new'
  stats = new Map<string, unknown>()

  constructor() {
    FakePeerConnection.instances.push(this)
  }

  async createAnswer(): Promise<{ type: string; sdp: string }> {
    return { type: 'answer', sdp: 'm=video 9\r\n' }
  }

  async setLocalDescription(): Promise<void> {}

  async setRemoteDescription(description: unknown): Promise<void> {
    this.remoteDescriptions.push(description)
  }

  async addIceCandidate(): Promise<void> {}

  getSenders(): unknown[] {
    return []
  }

  async getStats(): Promise<Map<string, unknown>> {
    return this.stats
  }

  close(): void {
    this.connectionState = 'closed'
  }
}

class FakeStream {
  tracks: unknown[] = []
  addTrack(track: unknown): void {
    if (!this.tracks.includes(track)) this.tracks.push(track)
  }
  getTracks(): unknown[] {
    return this.tracks
  }
}

function installFake(): () => void {
  const store = globalThis as unknown as Record<string, unknown>
  const previousPc = store.RTCPeerConnection
  const previousStream = store.MediaStream
  const previousCandidate = store.RTCIceCandidate
  store.RTCPeerConnection = FakePeerConnection
  store.MediaStream = FakeStream
  store.RTCIceCandidate = FakeRemoteCandidate
  FakePeerConnection.instances = []
  return () => {
    store.RTCPeerConnection = previousPc
    store.MediaStream = previousStream
    store.RTCIceCandidate = previousCandidate
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function harness() {
  const logs: ConnectionLogEntry[] = []
  const endpoint = new ShareEndpoint({ iceServers: [] }, null, {
    send: () => true,
    onStream: () => {},
    onStateChange: () => {},
    onLog: (entry) => logs.push(entry),
  })
  return { endpoint, logs }
}

function offerFromHost(endpoint: ShareEndpoint, connectionId: string): void {
  endpoint.handle({
    type: 'route-update',
    revision: 1,
    phase: 'active',
    assignment: { upstream: { kind: 'peer', peerId: 'host-1' }, childPeerIds: [] },
  })
  endpoint.handle({
    type: 'signal',
    fromPeerId: 'host-1',
    payload: {
      kind: 'description',
      connectionId,
      description: { type: 'offer', sdp: 'v=0' },
    },
  } as never)
}

test('观众建边、本地和远端候选、STUN 失败、ICE 状态与选中候选对都写进日志', async () => {
  const restore = installFake()
  const { endpoint, logs } = harness()
  try {
    offerFromHost(endpoint, 'c1')
    endpoint.handle({
      type: 'signal',
      fromPeerId: 'host-1',
      payload: {
        kind: 'candidate',
        connectionId: 'c1',
        candidate: { candidate: 'candidate:2 1 udp 1 203.0.113.2 5001 typ srflx' },
      },
    } as never)
    await flush()

    const pc = FakePeerConnection.instances[0]
    assert.ok(pc, '收到 offer 应建边')
    assert.ok(
      logs.some((entry) => entry.message === '开始建立直连（接收方）'),
      '建边应记一条'
    )

    pc.onicecandidate?.({
      candidate: {
        toJSON: () => ({
          candidate: 'candidate:1 1 udp 1 192.168.1.5 5000 typ host',
        }),
        type: 'host',
        protocol: 'udp',
        address: '192.168.1.5',
        port: 5000,
      },
    })
    const local = logs.find(
      (entry) => entry.message === '收集到本地候选：{{candidate}}'
    )
    assert.equal(local?.vars?.candidate, 'host/udp 192.168.1.5:5000')
    const remote = logs.find((entry) => entry.message === '收到远端候选：{{candidate}}')
    assert.equal(remote?.vars?.candidate, 'srflx/udp 203.0.113.2:5001')

    pc.onicecandidateerror?.({
      url: 'stun:stun.l.google.com:19302',
      errorCode: 701,
      errorText: 'TURN host lookup received error',
    })
    const stun = logs.find(
      (entry) => entry.message === 'STUN 服务器不可达：{{url}}'
    )
    assert.equal(stun?.level, 'warn')
    assert.equal(stun?.vars?.url, 'stun:stun.l.google.com:19302')
    assert.match(stun?.detail ?? '', /701/)

    pc.iceConnectionState = 'connected'
    pc.oniceconnectionstatechange?.()
    const ice = logs.find((entry) => entry.message === 'ICE 状态：{{state}}')
    assert.equal(ice?.vars?.state, 'connected')
    pc.stats.set('transport', { id: 'transport', type: 'transport', selectedCandidatePairId: 'pair' })
    pc.stats.set('pair', { id: 'pair', type: 'candidate-pair', localCandidateId: 'local', remoteCandidateId: 'remote', currentRoundTripTime: 0.024 })
    pc.stats.set('local', { id: 'local', candidateType: 'host', protocol: 'udp', address: '192.168.1.5', port: 5000 })
    pc.stats.set('remote', { id: 'remote', candidateType: 'srflx', protocol: 'udp', address: '203.0.113.2', port: 5001 })
    pc.connectionState = 'connected'
    pc.onconnectionstatechange?.()
    await flush()
    const pair = logs.find((entry) => entry.message === '打洞成功：{{local}} ↔ {{remote}}')
    assert.deepEqual(pair?.vars, { local: 'host/udp 192.168.1.5:5000', remote: 'srflx/udp 203.0.113.2:5001' })
    assert.equal(pair?.detail, 'c1 · RTT 24 ms')
    assert.deepEqual(endpoint.connectionLog(), logs)

    pc.onconnectionstatechange?.()
    endpoint.close()
    assert.equal(logs.at(-1)?.message, '会话已关闭')
    const count = logs.length
    pc.onicecandidateerror?.({ url: 'stun:example.test', errorCode: 701 })
    pc.oniceconnectionstatechange?.()
    await flush()
    assert.equal(logs.length, count, '关闭后的旧边事件与统计不再写日志')
  } finally {
    if (endpoint.receivingPeer) endpoint.close()
    restore()
  }
})

test('日志只留给接了 onLog 的调用方，不影响协商', async () => {
  const restore = installFake()
  const endpoint = new ShareEndpoint({ iceServers: [] }, null, {
    send: () => true,
    onStream: () => {},
    onStateChange: () => {},
  })
  try {
    offerFromHost(endpoint, 'c2')
    await flush()
    assert.equal(
      FakePeerConnection.instances.length,
      1,
      '不传 onLog 也要正常建边'
    )
    const pc = FakePeerConnection.instances[0]
    assert.equal(pc.remoteDescriptions.length, 1)
    assert.equal(pc.onicecandidateerror, null)
    assert.equal(pc.oniceconnectionstatechange, null)
    endpoint.close()
    assert.deepEqual(endpoint.connectionLog(), [])
  } finally {
    if (endpoint.receivingPeer) endpoint.close()
    restore()
  }
})
