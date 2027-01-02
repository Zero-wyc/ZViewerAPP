import { registerPlugin } from '@capacitor/core'
import { getHarmonyBridge, getRuntimePlatform, isCapacitorNative } from './runtime'

interface NativeCredentialVault {
  save(options: { id: string; secret: string }): Promise<void>
  read(options: { id: string }): Promise<{ secret: string }>
  remove(options: { id: string }): Promise<void>
}

const native = registerPlugin<NativeCredentialVault>('CredentialVault')
const memory = new Map<string, string>()
const idPattern = /^[A-Za-z0-9-]{8,64}$/

function validateId(id: string) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('凭据参数无效')
}

export async function saveServerPassword(id: string, password: string): Promise<void> {
  validateId(id)
  if (typeof password !== 'string' || password.length > 1024) throw new Error('凭据参数无效')
  if (isCapacitorNative()) {
    await native.save({ id, secret: password })
    return
  }
  const platform = getRuntimePlatform()
  if (platform === 'harmony') {
    const save = getHarmonyBridge()?.saveServerCredential
    if (!save) throw new Error('鸿蒙原生凭据库不可用')
    await save({ id, secret: password })
    return
  }
  if (platform === 'web') {
    memory.set(id, password)
    return
  }
  throw new Error('当前运行环境缺少原生凭据库')
}

export async function readServerPassword(id: string): Promise<string> {
  validateId(id)
  if (isCapacitorNative()) {
    return (await native.read({ id })).secret
  }
  const platform = getRuntimePlatform()
  if (platform === 'harmony') {
    const read = getHarmonyBridge()?.readServerCredential
    if (!read) throw new Error('鸿蒙原生凭据库不可用')
    return (await read({ id })).secret
  }
  if (platform === 'web') {
    return memory.get(id) ?? ''
  }
  throw new Error('当前运行环境缺少原生凭据库')
}

export async function removeServerPassword(id: string): Promise<void> {
  validateId(id)
  if (isCapacitorNative()) {
    await native.remove({ id })
    return
  }
  const platform = getRuntimePlatform()
  if (platform === 'harmony') {
    const remove = getHarmonyBridge()?.removeServerCredential
    if (!remove) throw new Error('鸿蒙原生凭据库不可用')
    await remove({ id })
    return
  }
  if (platform === 'web') {
    memory.delete(id)
    return
  }
  throw new Error('当前运行环境缺少原生凭据库')
}
