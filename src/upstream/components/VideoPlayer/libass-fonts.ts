import { getGrantedLocalFonts } from '@/lib/local-fonts'
import { subtitleFontCandidates } from '@/modules/subtitles/ass-font-override'
import { MAOKEN_ZHUYUAN } from '@/modules/subtitles/bundled-subtitle-fonts'

const NOTO = { file: 'NotoSansSC-Regular.woff2', family: 'Noto Sans SC' }
const SOURCE_HAN = {
  file: 'SourceHanSansCN-Bold.woff2',
  family: 'Source Han Sans CN',
}
const FALLBACK_FONTS = [NOTO, SOURCE_HAN]
const BUNDLED_FONTS = new Map<string, BundledFont>([
  ...FALLBACK_FONTS.map((font) => [font.family.toLowerCase(), font] as const),
  ['source han sans sc', SOURCE_HAN],
  [MAOKEN_ZHUYUAN.family.toLowerCase(), MAOKEN_ZHUYUAN],
  [MAOKEN_ZHUYUAN.label, MAOKEN_ZHUYUAN],
])

/** CSS generic families resolve to concrete faces, ending with the bundled Noto. */
const GENERIC_FAMILIES = new Map([
  ['sans-serif', ['Arial', 'Helvetica', 'Roboto', 'DejaVu Sans', NOTO.family]],
  ['serif', ['Times New Roman', 'Times', 'Noto Serif', 'DejaVu Serif']],
  ['monospace', ['Consolas', 'Menlo', 'Courier New', 'DejaVu Sans Mono']],
])

type BundledFont = (typeof FALLBACK_FONTS)[number]

export interface LibassFontOptions {
  defaultFont: string
  fonts: Uint8Array[]
  /** Family the ASS styles are rewritten to, or null to keep the track's fonts. */
  selectedFamily: string | null
}

async function loadBundledFont(
  { file, family }: BundledFont,
  baseUrl: string,
  signal: AbortSignal
): Promise<Uint8Array | null> {
  try {
    const response = await fetch(new URL(`fonts/${file}`, baseUrl), { signal })
    if (!response.ok) return null
    const data = await response.arrayBuffer()
    // Reject invalid fonts and HTML returned by an app-shell fallback.
    await new FontFace(family, data).load()
    return new Uint8Array(data)
  } catch {
    return null
  }
}

type LocalFonts = Awaited<ReturnType<typeof getGrantedLocalFonts>>

async function loadLocalFaces(family: string, localFonts: LocalFonts) {
  const lower = family.toLowerCase()
  const faces = localFonts.filter((font) => font.family.toLowerCase() === lower)
  if (!faces.length) return null
  const results = await Promise.allSettled(
    faces.map(async (face) => new Uint8Array(await (await face.blob()).arrayBuffer()))
  )
  const bytes = results.flatMap((result) =>
    result.status === 'fulfilled' && result.value.length ? [result.value] : []
  )
  return bytes.length ? { family: faces[0].family, bytes } : null
}

/**
 * Load the libass default font and, when the player font picker has a value,
 * the face the ASS styles should be rewritten to.
 *
 * Mobile WebViews resolve font choices against bundled faces. Desktop browsers
 * can also load fonts through already-granted Local Font Access.
 */
export async function loadLibassFonts(
  baseUrl: string,
  fontFamily: string,
  signal: AbortSignal
): Promise<LibassFontOptions | null> {
  // JASSUB's URL loader reports success even if all downloads failed.
  let fallback: { family: string; bytes: Uint8Array } | null = null
  for (const font of FALLBACK_FONTS) {
    if (signal.aborted) return null
    const bytes = await loadBundledFont(font, baseUrl, signal)
    if (bytes) {
      fallback = { family: font.family, bytes }
      break
    }
  }
  if (!fallback || signal.aborted) return null
  const base = fallback

  const result = (
    selectedFamily: string | null,
    extra: Uint8Array[] = []
  ): LibassFontOptions => ({
    defaultFont: base.family,
    fonts: [base.bytes, ...extra],
    selectedFamily,
  })

  const candidates = subtitleFontCandidates(fontFamily).flatMap(
    (family) => GENERIC_FAMILIES.get(family.toLowerCase()) ?? [family]
  )
  if (!candidates.length) return result(null)
  const localFonts = await getGrantedLocalFonts()

  for (const candidate of candidates) {
    if (signal.aborted) return null
    const lower = candidate.toLowerCase()
    if (lower === base.family.toLowerCase()) return result(base.family)

    const local = await loadLocalFaces(candidate, localFonts)
    if (signal.aborted) return null
    if (local) return result(local.family, local.bytes)

    const bundled = BUNDLED_FONTS.get(lower)
    if (bundled) {
      if (base.family === bundled.family) return result(base.family)
      // Continue through the CSS stack if this face is unavailable.
      const bytes = await loadBundledFont(bundled, baseUrl, signal)
      if (signal.aborted) return null
      if (bytes) return result(bundled.family, [bytes])
    }
  }
  return result(null)
}
