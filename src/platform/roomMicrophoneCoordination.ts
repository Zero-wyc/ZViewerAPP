import { registerPlugin } from '@capacitor/core'
import { isCapacitorNative } from './runtime'

interface RoomMicrophoneCoordination {
  setRoomMicrophoneActive(options: { active: boolean }): Promise<void>
  setMicrophonePolicy(options: { adminMuted: boolean; voicePublishing: boolean }): Promise<void>
}

const capacitorScreenShare = registerPlugin<RoomMicrophoneCoordination>('ScreenShare')
let operation: Promise<void> = Promise.resolve()

function enqueue(task: () => Promise<void>): Promise<void> {
  if (!isCapacitorNative()) return Promise.resolve()
  const next = operation.catch(() => {}).then(task)
  operation = next
  return next
}

/** Native screen senders must release their recorder before WebView opens one. */
export function coordinateRoomMicrophone(active: boolean): Promise<void> {
  return enqueue(() => capacitorScreenShare.setRoomMicrophoneActive({ active }))
}

/** Keep known moderation in the native sender even after room voice releases its recorder. */
export function coordinateMicrophonePolicy(policy: { adminMuted: boolean; voicePublishing: boolean }): Promise<void> {
  return enqueue(() => capacitorScreenShare.setMicrophonePolicy(policy))
}
