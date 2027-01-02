import { getRuntimePlatform } from './runtime'

export interface MediaSourceLikeConstructor {
  isTypeSupported(type: string): boolean
  prototype: MediaSource
}

/**
 * Unified MSE constructor lookup across platforms and Workers.
 * Android, HarmonyOS, iPad, and desktop browsers prefer standard `MediaSource`;
 * iPhone Safari / WKWebView falls back to `ManagedMediaSource`.
 */
export function getMediaSourceConstructor(scope: typeof globalThis = globalThis): MediaSourceLikeConstructor | null {
  const target = scope as typeof globalThis & {
    MediaSource?: MediaSourceLikeConstructor
    ManagedMediaSource?: MediaSourceLikeConstructor
  }
  const ms = target.MediaSource
  if (ms && typeof ms.isTypeSupported === 'function') {
    return ms
  }
  const mms = target.ManagedMediaSource
  if (mms && typeof mms.isTypeSupported === 'function') {
    return mms
  }
  return null
}

/** iOS uses mpegts.js (ManagedMediaSource-aware); Android & Harmony keep flv.js. */
export function isIosMseFlvRuntime(): boolean {
  try {
    if (getRuntimePlatform() === 'ios') return true
  } catch { /* ignore in isolated workers/tests */ }
  const target = globalThis as typeof globalThis & { MediaSource?: unknown; ManagedMediaSource?: unknown }
  return typeof target.MediaSource === 'undefined' && typeof target.ManagedMediaSource !== 'undefined'
}

/**
 * WebKit has no Matroska or MPEG-TS demuxer for plain files, so `video.src` always fails there.
 * These containers have to be remuxed in the page whatever the per-movie switch says.
 */
export function needsContainerRemux(format?: string): boolean {
  return (format === 'mkv' || format === 'ts') && getRuntimePlatform() === 'ios'
}

let cachedVolumeWritable: boolean | null = null

/**
 * Runtime write-and-readback check for HTMLMediaElement.volume.
 * On real iOS devices WebKit keeps media element volume read-only; when
 * unsupported, in-app volume sliders/gestures are hidden while keeping mute.
 */
export function supportsMediaElementVolume(): boolean {
  if (cachedVolumeWritable !== null) return cachedVolumeWritable
  if (typeof document === 'undefined') return true
  try {
    const video = document.createElement('video')
    video.volume = 0.5
    cachedVolumeWritable = Math.abs(video.volume - 0.5) < 0.05
  } catch {
    cachedVolumeWritable = false
  }
  return cachedVolumeWritable
}

let cachedCaptureStream: boolean | null = null

/**
 * Detects whether HTMLMediaElement.captureStream is available (required by
 * music loudness normalization and audio spectrum visualizer). WebKit on iOS
 * lacks captureStream, so dependent settings are hidden there.
 */
export function supportsMediaCaptureStream(): boolean {
  if (cachedCaptureStream !== null) return cachedCaptureStream
  if (typeof document === 'undefined') return true
  try {
    const video = document.createElement('video') as HTMLVideoElement & {
      captureStream?: unknown
      mozCaptureStream?: unknown
      webkitCaptureStream?: unknown
    }
    cachedCaptureStream =
      typeof video.captureStream === 'function' ||
      typeof video.mozCaptureStream === 'function' ||
      typeof video.webkitCaptureStream === 'function'
  } catch {
    cachedCaptureStream = false
  }
  return cachedCaptureStream
}

/** Reset cached capability probes (for unit tests). */
export function resetMediaCapabilityCache() {
  cachedVolumeWritable = null
  cachedCaptureStream = null
}
