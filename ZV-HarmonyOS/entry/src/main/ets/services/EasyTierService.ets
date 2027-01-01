import mesh from 'libzvmesh.so';
import { socket } from '@kit.NetworkKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { buildMeshToml, filterPeers, nativeMeshAvailable, normalizeNetworkName, normalizeNetworkSecret, validIpv4 } from './EasyTierPolicy';

export interface EasyTierStartOptions {
  networkName: string;
  networkSecret: string;
  peers: string[];
  hostVirtualIP: string;
  hostPort: number;
  scheme?: string;
  listenPort?: number;
}

export interface EasyTierSnapshot {
  state: string;
  available: boolean;
  forwardPort: number;
  virtualIp: string;
  message: string;
  pid: number;
}

const FORWARD_PORT_MAX = 19400;
const DEFAULT_LISTEN_PORT = 11010;
const DEFAULT_FORWARD_PORT = 19333;
const PORT_SPAN = 68;

function randomId(): string {
  const bytes = cryptoFramework.createRandom().generateRandomSync(16).data;
  let value = '';
  for (const byte of bytes) value += byte.toString(16).padStart(2, '0');
  return value;
}

function parseNativeSnapshot(raw: string, available: boolean): EasyTierSnapshot {
  try {
    const value = JSON.parse(raw) as Partial<EasyTierSnapshot>;
    const state = value.state === 'starting' || value.state === 'running' || value.state === 'error' || value.state === 'stopped'
      ? value.state : 'stopped';
    return {
      state,
      available: available && value.available !== false,
      forwardPort: typeof value.forwardPort === 'number' && Number.isFinite(value.forwardPort) ? value.forwardPort : 0,
      virtualIp: typeof value.virtualIp === 'string' ? value.virtualIp : '',
      message: typeof value.message === 'string' ? value.message : '',
      pid: typeof value.pid === 'number' && Number.isFinite(value.pid) ? value.pid : 0,
    };
  } catch {
    return { state: 'error', available, forwardPort: 0, virtualIp: '', message: '组网状态无效', pid: 0 };
  }
}

export class EasyTierService {
  private snapshotValue: EasyTierSnapshot = {
    state: 'stopped', available: true, forwardPort: 0, virtualIp: '', message: '', pid: 0
  };
  private queue: Promise<void> = Promise.resolve();
  private destroyed: boolean = false;
  private readonly libraryAvailable: boolean = nativeMeshAvailable(mesh);

  isAvailable(): boolean {
    return !this.destroyed && this.libraryAvailable;
  }

  private snapshot(): EasyTierSnapshot {
    return {
      state: this.snapshotValue.state,
      available: this.isAvailable(),
      forwardPort: this.snapshotValue.forwardPort,
      virtualIp: this.snapshotValue.virtualIp,
      message: this.snapshotValue.message,
      pid: this.snapshotValue.pid
    };
  }

  private async serial<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release: () => void = () => {};
    this.queue = new Promise<void>((resolve: () => void) => { release = resolve; });
    await previous;
    try { return await task(); } finally { release(); }
  }

  private async free(port: number, udp: boolean): Promise<boolean> {
    const probe = udp ? socket.constructUDPSocketInstance() : socket.constructTCPSocketInstance();
    try {
      await probe.bind({ address: '0.0.0.0', port, family: 1 });
      return true;
    } catch {
      return false;
    } finally {
      await probe.close().catch(() => {});
    }
  }

  private async pickForwardPort(): Promise<number> {
    for (let port = DEFAULT_FORWARD_PORT; port <= FORWARD_PORT_MAX; port += 1) {
      if (await this.free(port, false)) return port;
    }
    return 0;
  }

  private async pickListenPort(preferred: number): Promise<number> {
    const first = preferred > 0 && preferred <= 65535 ? preferred : DEFAULT_LISTEN_PORT;
    for (let port = first; port < first + PORT_SPAN && port < 65535; port += 1) {
      if (await this.free(port, false) && await this.free(port, true)) return port;
    }
    return 0;
  }

  private buildToml(options: EasyTierStartOptions, listenPort: number, forwardPort: number): string {
    const peers = filterPeers(options.peers).slice(0, 32);
    return buildMeshToml({
      instanceId: randomId(),
      networkName: options.networkName,
      networkSecret: options.networkSecret,
      peers,
      hostVirtualIP: options.hostVirtualIP,
      hostPort: options.hostPort,
    }, listenPort, forwardPort);
  }

  async status(): Promise<EasyTierSnapshot> {
    if (!this.isAvailable()) return {
      state: this.snapshotValue.state, available: false, forwardPort: this.snapshotValue.forwardPort,
      virtualIp: this.snapshotValue.virtualIp, message: this.snapshotValue.message, pid: this.snapshotValue.pid
    };
    return this.serial(async () => {
      try {
        const value = parseNativeSnapshot(await mesh.status(), true);
        this.snapshotValue = value;
        return this.snapshot();
      } catch {
        this.snapshotValue = {
          state: 'error', available: this.isAvailable(), forwardPort: this.snapshotValue.forwardPort,
          virtualIp: this.snapshotValue.virtualIp, message: '组网状态不可用', pid: this.snapshotValue.pid
        };
        return this.snapshot();
      }
    });
  }

  async start(options: EasyTierStartOptions): Promise<EasyTierSnapshot> {
    if (!this.isAvailable()) return {
      state: this.snapshotValue.state, available: false, forwardPort: this.snapshotValue.forwardPort,
      virtualIp: this.snapshotValue.virtualIp, message: this.snapshotValue.message, pid: this.snapshotValue.pid
    };
    return this.serial(async () => {
      if (this.destroyed) return {
        state: this.snapshotValue.state, available: false, forwardPort: this.snapshotValue.forwardPort,
        virtualIp: this.snapshotValue.virtualIp, message: this.snapshotValue.message, pid: this.snapshotValue.pid
      };
      if (this.snapshotValue.state === 'starting' || this.snapshotValue.state === 'running') return this.snapshot();
      if (!options || !options.networkName?.trim() || !options.networkSecret || !validIpv4(options.hostVirtualIP)) {
        this.snapshotValue = { state: 'error', available: this.isAvailable(), message: '组网参数无效', forwardPort: 0, virtualIp: '', pid: 0 };
        return this.snapshot();
      }
      const peers = filterPeers(Array.isArray(options.peers) ? options.peers : []);
      if (peers.length === 0 || peers.length > 32) {
        this.snapshotValue = { state: 'error', available: this.isAvailable(), message: '组网节点无效', forwardPort: 0, virtualIp: '', pid: 0 };
        return this.snapshot();
      }
      const listenPort = await this.pickListenPort(options.listenPort || DEFAULT_LISTEN_PORT);
      const forwardPort = await this.pickForwardPort();
      if (listenPort === 0 || forwardPort === 0) {
        this.snapshotValue = { state: 'error', available: this.isAvailable(), message: '没有可用的组网端口', forwardPort: 0, virtualIp: '', pid: 0 };
        return this.snapshot();
      }
      this.snapshotValue = { state: 'starting', available: this.isAvailable(), message: '正在加入组网', forwardPort, virtualIp: '', pid: 0 };
      const startOptions: EasyTierStartOptions = {
        networkName: normalizeNetworkName(options.networkName), networkSecret: normalizeNetworkSecret(options.networkSecret), peers,
        hostVirtualIP: options.hostVirtualIP, hostPort: options.hostPort,
        scheme: options.scheme, listenPort: options.listenPort
      };
      let toml = this.buildToml(startOptions, listenPort, forwardPort);
      try {
        const result: string = await mesh.start(toml);
        toml = '';
        this.snapshotValue = parseNativeSnapshot(result, true);
        if (this.snapshotValue.forwardPort === 0) this.snapshotValue.forwardPort = forwardPort;
        return this.snapshot();
      } catch {
        toml = '';
        this.snapshotValue = { state: 'error', available: this.isAvailable(), message: 'EasyTier 启动失败', virtualIp: '', forwardPort: 0, pid: 0 };
        return this.snapshot();
      }
    });
  }

  async stop(): Promise<EasyTierSnapshot> {
    if (!this.isAvailable()) return {
      state: this.snapshotValue.state, available: false, forwardPort: this.snapshotValue.forwardPort,
      virtualIp: this.snapshotValue.virtualIp, message: this.snapshotValue.message, pid: this.snapshotValue.pid
    };
    return this.serial(async () => {
      try { await mesh.stop(); } catch { /* native cleanup is best effort */ }
      this.snapshotValue = { state: 'stopped', available: true, forwardPort: 0, virtualIp: '', message: '', pid: 0 };
      return this.snapshot();
    });
  }

  dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    void this.serial(async () => {
      try { await mesh.stop(); } catch { /* app shutdown cleanup is best effort */ }
      if (this.destroyed) this.snapshotValue = { state: 'stopped', available: false, forwardPort: 0, virtualIp: '', message: '', pid: 0 };
    });
  }

  revive(): void {
    this.destroyed = false;
    this.snapshotValue = { state: 'stopped', available: this.libraryAvailable, forwardPort: 0, virtualIp: '', message: '', pid: 0 };
  }
}

export const easyTierService = new EasyTierService();
