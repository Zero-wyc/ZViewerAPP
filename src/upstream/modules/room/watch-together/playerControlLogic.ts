export interface MuteableVideo {
  muted: boolean
  volume: number
}

/** Toggle only the media mute flag and preserve the selected volume level. */
export function toggleVideoMute(video: MuteableVideo): boolean {
  video.muted = !video.muted
  // 音量手势可能把音量拖到 0；这时只取消静音仍然没有声音
  if (!video.muted && video.volume === 0) video.volume = 1
  return video.muted
}
