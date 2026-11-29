import { readServerPassword, removeServerPassword, saveServerPassword } from '../platform/credentialVault'
import { normalizeServerUrl } from './serverUrl'

export interface SavedServer {
  id: string
  address: string
  resolvedUrl: string
  addressMode: 'auto' | 'custom'
  allowUntrusted: boolean
  loginMode: 'account' | 'guest'
  username: string
  hasPassword: boolean
  lastUsedAt: number
}

export const SAVED_SERVERS_KEY = 'zviewer-mobile-saved-servers'
export const SAVED_SERVERS_LIMIT = 20
/** 待清除原生密码的候选 id（只存 id，不存密码）：原生删除失败或进程中断时留待下次重试。 */
export const PENDING_CREDENTIAL_REMOVALS_KEY = 'zviewer-mobile-saved-servers-pending-removals'

function metadata(server: SavedServer): SavedServer {
  const { id, address, resolvedUrl, addressMode, allowUntrusted, loginMode, username, hasPassword, lastUsedAt } = server
  return { id, address, resolvedUrl, addressMode, allowUntrusted, loginMode, username, hasPassword, lastUsedAt }
}

function isSavedServer(value: unknown): value is SavedServer {
  if (!value || typeof value !== 'object') return false
  const server = value as Partial<SavedServer>
  if (typeof server.id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(server.id) ||
      typeof server.address !== 'string' || typeof server.resolvedUrl !== 'string' ||
      (server.addressMode !== 'auto' && server.addressMode !== 'custom') ||
      typeof server.allowUntrusted !== 'boolean' ||
      (server.loginMode !== 'account' && server.loginMode !== 'guest') ||
      typeof server.username !== 'string' || typeof server.hasPassword !== 'boolean' ||
      typeof server.lastUsedAt !== 'number' || !Number.isSafeInteger(server.lastUsedAt) || server.lastUsedAt < 0) return false
  if (server.loginMode === 'guest' ? server.username !== '' || server.hasPassword : !server.username.trim()) return false
  try {
    normalizeServerUrl(server.address)
    return normalizeServerUrl(server.resolvedUrl) === server.resolvedUrl
  } catch {
    return false
  }
}

export function listSavedServers(): SavedServer[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SAVED_SERVERS_KEY) ?? '[]')
    return Array.isArray(stored)
      ? stored.filter(isSavedServer).map(metadata).sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      : []
  } catch {
    return []
  }
}

function readPendingRemovals(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PENDING_CREDENTIAL_REMOVALS_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id)) : []
  } catch {
    return []
  }
}

function writePendingRemovals(ids: string[]) {
  localStorage.setItem(PENDING_CREDENTIAL_REMOVALS_KEY, JSON.stringify([...new Set(ids)]))
}

/**
 * 先登记再删除：原生删除失败或删除前进程退出时，下次启动由 retryPendingCredentialRemovals 补删。
 * 登记失败直接抛出，调用方不得继续删除元数据或写入新密码，否则会留下无从补删的密码。
 */
function markPendingRemovals(ids: string[]) {
  if (ids.length) writePendingRemovals([...readPendingRemovals(), ...ids])
}

/** 解除登记失败不影响结果：残留的登记只会在下次启动时多做一次无害的删除或被跳过。 */
function unmarkPendingRemoval(id: string) {
  try {
    const pending = readPendingRemovals()
    if (pending.includes(id)) writePendingRemovals(pending.filter(item => item !== id))
  } catch {
    console.warn('待清除凭据记录更新失败')
  }
}

async function clearPassword(id: string) {
  try {
    await removeServerPassword(id)
    unmarkPendingRemoval(id)
  } catch {
    console.warn('服务器凭据删除失败')
  }
}

// 保存和删除共用队列，避免原生操作完成后写回旧的列表。
let pendingWrite: Promise<unknown> = Promise.resolve()
function updateServers(write: () => Promise<SavedServer[]>): Promise<SavedServer[]> {
  const result = pendingWrite.then(write)
  pendingWrite = result.catch(() => {})
  return result
}

export async function rememberServer(
  entry: Omit<SavedServer, 'id' | 'hasPassword' | 'lastUsedAt'>,
  password?: string,
): Promise<SavedServer[]> {
  return updateServers(async () => {
    const servers = listSavedServers()
    const username = entry.loginMode === 'guest' ? '' : entry.username.trim()
    const existing = servers.find(server => server.resolvedUrl === entry.resolvedUrl &&
      server.loginMode === entry.loginMode && server.username.trim() === username)
    const id = existing?.id ?? (globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2).padEnd(8, '0')}`)
    const server = metadata({ ...entry, username, id, hasPassword: false, lastUsedAt: Date.now() })
    if (!isSavedServer(server)) throw new Error('候选服务器信息无效')
    // 新写入的密码在元数据提交前先登记待清除：提交失败且回滚删除也失败时，下次启动仍能补删。
    const newCredential = server.loginMode === 'account' && !!password && !existing?.hasPassword
    if (newCredential) markPendingRemovals([id])
    if (server.loginMode === 'account' && password) {
      try {
        await saveServerPassword(id, password)
        server.hasPassword = true
      } catch {
        // 更新失败时原生侧仍是旧密码（若有），元数据如实保留
        server.hasPassword = !!existing?.hasPassword
        console.warn('服务器凭据保存失败')
      }
    }

    const ordered = [server, ...servers.filter(item => item.id !== id)].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    const next = ordered.slice(0, SAVED_SERVERS_LIMIT)
    const evicted = ordered.slice(SAVED_SERVERS_LIMIT).map(item => item.id)
    const removals = [...new Set(server.loginMode === 'guest' ? [id, ...evicted] : evicted)]
    try {
      markPendingRemovals(removals)
      localStorage.setItem(SAVED_SERVERS_KEY, JSON.stringify(next))
    } catch (error) {
      if (newCredential) await clearPassword(id)
      throw error
    }
    if (newCredential && server.hasPassword) unmarkPendingRemoval(id)
    await Promise.all(removals.map(clearPassword))
    return next
  })
}

export async function removeSavedServer(id: string): Promise<SavedServer[]> {
  return updateServers(async () => {
    const next = listSavedServers().filter(server => server.id !== id)
    markPendingRemovals([id])
    localStorage.setItem(SAVED_SERVERS_KEY, JSON.stringify(next))
    await clearPassword(id)
    return next
  })
}

export async function readSavedPassword(server: SavedServer): Promise<string> {
  if (!server.hasPassword) return ''
  try { return await readServerPassword(server.id) }
  catch { console.warn('服务器凭据读取失败'); return '' }
}

/** 补删上次没删成功的原生密码；只跳过仍应保存密码的账号候选（游客候选的残留密码照删）。 */
export async function retryPendingCredentialRemovals(): Promise<void> {
  return updateServers(async () => {
    const kept = new Set(listSavedServers()
      .filter(server => server.loginMode === 'account' && server.hasPassword)
      .map(server => server.id))
    const pending = readPendingRemovals()
    const stale = pending.filter(id => kept.has(id))
    if (stale.length) {
      try { writePendingRemovals(pending.filter(id => !kept.has(id))) }
      catch { console.warn('待清除凭据记录更新失败') }
    }
    await Promise.all(pending.filter(id => !kept.has(id)).map(clearPassword))
    return listSavedServers()
  }).then(() => undefined)
}
