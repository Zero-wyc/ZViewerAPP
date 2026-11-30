const BUNDLED_FONTS = [
  { file: 'NotoSansSC-Regular.woff2', family: 'Noto Sans SC' },
  { file: 'SourceHanSansCN-Bold.woff2', family: 'Source Han Sans CN' },
] as const

export async function loadLibassFonts(baseUrl: string, signal: AbortSignal) {
  // JASSUB's URL loader reports success even if all downloads failed.
  for (const { file, family } of BUNDLED_FONTS) {
    if (signal.aborted) return null
    try {
      const response = await fetch(new URL(`fonts/${file}`, baseUrl), { signal })
      if (!response.ok) continue
      const data = await response.arrayBuffer()
      // Reject invalid fonts and HTML returned by an app-shell fallback.
      await new FontFace(family, data).load()
      return { defaultFont: family, fonts: [new Uint8Array(data)] }
    } catch {
      // Try the next bundled face if the fetch or decoder failed.
    }
  }
  return null
}
