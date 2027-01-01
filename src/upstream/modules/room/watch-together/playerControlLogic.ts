export interface MuteableVideo {
  muted: boolean
}

/** Toggle only the media mute flag and preserve the selected volume level. */
export function toggleVideoMute(video: MuteableVideo): boolean {
  video.muted = !video.muted
  return video.muted
}
