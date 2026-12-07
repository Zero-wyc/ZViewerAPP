import assert from 'node:assert/strict'
import test from 'node:test'
import { streamMkvSubtitleTrack } from '../mkv-embedded.ts'

// 稀疏提取回归：BlockGroup 末尾的 BlockDuration（4 字节元素）曾被 `q < groupEnd - 4`
// 的循环条件漏读，双语 ASS 的同时刻两行变成「0 时长 + 兜底 3 秒」，观众端叠字。

const MB = 1024 * 1024
const FILE_SIZE = 600 * MB // 超过 512MB 才走稀疏路径

function hex(s: string): number[] {
  return s.match(/../g)!.map((b) => parseInt(b, 16))
}
function uint(n: number): number[] {
  const out: number[] = []
  do {
    out.unshift(n & 0xff)
    n = Math.floor(n / 256)
  } while (n > 0)
  return out
}
function size(n: number): number[] {
  if (n < 127) return [0x80 | n]
  const bytes = uint(n)
  return [0x01, ...new Array(7 - bytes.length).fill(0), ...bytes]
}
function el(id: string, payload: number[]): number[] {
  return [...hex(id), ...size(payload.length), ...payload]
}
const text = (s: string) => [...new TextEncoder().encode(s)]

const codecPrivate = text(
  '[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n[V4+ Styles]\n' +
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n' +
    'Style: SUB-CN,Arial,57,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,15,15,60,1\n' +
    'Style: SUB-JP,Arial,50,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,15,15,15,128\n'
)

/** Block(0xA1) + BlockDuration(0x9B，2 字节值 → 元素共 4 字节，位于组末尾) */
function blockGroup(readOrder: number, style: string, line: string, durationMs: number) {
  const block = [0x81, 0x00, 0x00, 0x00, ...text(`${readOrder},0,${style},,0,0,0,,${line}`)]
  return el('A0', [...el('A1', block), ...el('9B', [durationMs >> 8, durationMs & 0xff])])
}

function buildFile() {
  const ebml = el('1A45DFA3', [...el('4282', text('matroska')), ...el('4287', [4]), ...el('4285', [2])])
  const segmentHeader = [...hex('18538067'), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
  const info = el('1549A966', el('2AD7B1', uint(1_000_000)))
  const tracks = el(
    '1654AE6B',
    el('AE', [...el('D7', [1]), ...el('83', [0x11]), ...el('86', text('S_TEXT/ASS')), ...el('63A2', codecPrivate)])
  )
  const cluster = el('1F43B675', [
    ...el('E7', uint(1000)),
    ...blockGroup(0, 'SUB-JP', 'こんにちは', 3420),
    ...blockGroup(1, 'SUB-CN', '你好', 3420),
  ])
  const segmentDataStart = ebml.length + segmentHeader.length
  const clusterPos = segmentDataStart + info.length + tracks.length
  const cues = el(
    '1C53BB6B',
    el('BB', [...el('B3', [0]), ...el('B7', [...el('F7', [1]), ...el('F1', uint(clusterPos - segmentDataStart))])])
  )
  const head = [...ebml, ...segmentHeader, ...info, ...tracks, ...cluster]
  const cuesPos = FILE_SIZE - cues.length
  // Void(0xEC，8 字节尺寸) 填满 Cluster 与 Cues 之间，遍历按尺寸整段跳过
  const voidPos = head.length
  const voidHeader = [0xec, ...size(cuesPos - voidPos - 9)]
  return { head: new Uint8Array([...head, ...voidHeader]), tail: new Uint8Array(cues), tailPos: cuesPos }
}

test('sparse extraction keeps BlockDuration that ends a BlockGroup', async () => {
  const file = buildFile()
  const readRange = (start: number, end: number) => {
    const out = new Uint8Array(end - start + 1)
    const copy = (src: Uint8Array, srcPos: number) => {
      const from = Math.max(start, srcPos)
      const to = Math.min(end + 1, srcPos + src.length)
      if (from < to) out.set(src.subarray(from - srcPos, to - srcPos), from - start)
    }
    copy(file.head, 0)
    copy(file.tail, file.tailPos)
    return out
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
    const m = /bytes=(\d+)-(\d+)/.exec(init?.headers?.Range ?? '')
    assert.ok(m, 'sparse extraction should only issue Range requests')
    const start = Number(m[1])
    const end = Math.min(Number(m[2]), FILE_SIZE - 1)
    return new Response(readRange(start, end), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${FILE_SIZE}` },
    })
  }) as typeof fetch
  try {
    const lines: string[] = []
    await streamMkvSubtitleTrack('https://example.invalid/video.mkv', 1, {
      onChunk: (chunk) => {
        lines.push(...chunk.text.split('\n').filter((l) => l.startsWith('Dialogue:')))
      },
    })
    assert.equal(lines.length, 2)
    for (const line of lines) assert.match(line, /^Dialogue: 0,0:00:01\.00,0:00:04\.42,/)
  } finally {
    globalThis.fetch = realFetch
  }
})
