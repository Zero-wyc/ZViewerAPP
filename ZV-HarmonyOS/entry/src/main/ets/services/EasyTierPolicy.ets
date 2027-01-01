export type MeshState = 'stopped' | 'starting' | 'running' | 'error';

export interface MeshTomlOptions {
  instanceId: string;
  networkName: string;
  networkSecret: string;
  peers: string[];
  hostVirtualIP: string;
  hostPort: number;
}

function escapeToml(value: string): string {
  let result = '"';
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === '\\') result += '\\\\';
    else if (char === '"') result += '\\"';
    else if (char === '\n') result += '\\n';
    else if (char === '\r') result += '\\r';
    else if (char === '\t') result += '\\t';
    else if (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f) {
      result += `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
    } else result += char;
  }
  return result + '"';
}

export function nativeMeshAvailable(mesh: Object | undefined): boolean {
  if (!mesh) return false;
  const value = mesh as Record<string, Object | undefined>;
  return typeof value.version === 'function' && typeof value.status === 'function' &&
    typeof value.start === 'function' && typeof value.stop === 'function';
}

export function normalizeNetworkName(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeNetworkSecret(value: string): string {
  return value.trim();
}

export function normalizePeer(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (!text.includes('://')) text = `tcp://${text}`;
  const match = /^(tcp|udp|ws|wss):\/\/(\[[^\]\s]+\]|[^\s/:]+):(\d{1,5})$/i.exec(text);
  if (!match) return null;
  const port = Number(match[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${match[1].toLowerCase()}://${match[2]}:${port}`;
}

export function filterPeers(values: string[], limit: number = 32): string[] {
  const unique = new Set<string>();
  for (const value of Array.isArray(values) ? values : []) {
    const peer = normalizePeer(value);
    if (peer && !unique.has(peer)) unique.add(peer);
    if (unique.size >= limit) break;
  }
  return Array.from(unique);
}

export function validIpv4(value: string): boolean {
  const parts = value.trim().split('.');
  return parts.length === 4 && parts.every((part: string) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const number = Number(part);
    return number >= 0 && number <= 255;
  });
}

export function buildMeshToml(options: MeshTomlOptions, listenPort: number, forwardPort: number): string {
  const peers = filterPeers(options.peers);
  let config = '';
  config += `instance_id = ${escapeToml(options.instanceId)}\n`;
  config += `hostname = ${escapeToml('zviewer-harmony')}\n`;
  config += 'dhcp = true\n';
  config += 'listeners = [\n';
  config += `    ${escapeToml(`tcp://0.0.0.0:${listenPort}`)},\n`;
  config += `    ${escapeToml(`udp://0.0.0.0:${listenPort}`)},\n`;
  config += ']\n';
  config += '\n[network_identity]\n';
  config += `network_name = ${escapeToml(normalizeNetworkName(options.networkName))}\n`;
  config += `network_secret = ${escapeToml(normalizeNetworkSecret(options.networkSecret))}\n`;
  for (const peer of peers) {
    config += '\n[[peer]]\n';
    config += `uri = ${escapeToml(peer)}\n`;
  }
  config += '\n[[port_forward]]\n';
  config += 'proto = "tcp"\n';
  config += `bind_addr = ${escapeToml(`127.0.0.1:${forwardPort}`)}\n`;
  config += `dst_addr = ${escapeToml(`${options.hostVirtualIP.trim()}:${options.hostPort}`)}\n`;
  for (const chainType of [1, 3]) {
    config += '\n[[acl.acl_v1.chains]]\n';
    config += `name = ${escapeToml(`mobile-private-${chainType}`)}\n`;
    config += `chain_type = ${chainType}\n`;
    config += 'enabled = true\ndefault_action = 2\nrules = []\n';
  }
  config += '\n[flags]\nno_tun = true\nbind_device = false\n';
  return config;
}

export function nextMeshState(current: string, event: string): MeshState {
  if (event === 'start-requested' && current === 'stopped') return 'starting';
  if (event === 'started' && current === 'starting') return 'running';
  if (event === 'failed' && current === 'starting') return 'error';
  if (event === 'stopped' || event === 'disposed' || event === 'reopened') return 'stopped';
  return current as MeshState;
}
