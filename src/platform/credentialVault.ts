import { registerPlugin } from '@capacitor/core'
import { getHarmonyBridge, getRuntimePlatform } from './runtime'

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
  const platform = getRuntimePlatform()
  if (platform === 'android') await native.save({ id, secret: password })
  else if (platform === 'harmony') await getHarmonyBridge()!.saveServerCredential!({ id, secret: password })
  else memory.set(id, password)
}

export async function readServerPassword(id: string): Promise<string> {
  validateId(id)
  const platform = getRuntimePlatform()
  if (platform === 'android') return (await native.read({ id })).secret
  if (platform === 'harmony') return (await getHarmonyBridge()!.readServerCredential!({ id })).secret
  return memory.get(id) ?? ''
}

export async function removeServerPassword(id: string): Promise<void> {
  validateId(id)
  const platform = getRuntimePlatform()
  if (platform === 'android') await native.remove({ id })
  else if (platform === 'harmony') await getHarmonyBridge()!.removeServerCredential!({ id })
  else memory.delete(id)
}
