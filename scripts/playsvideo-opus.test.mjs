import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { demuxBlob } from '../vendor/playsvideo/dist/pipeline/demux.js'
import { muxOggOpus, opusPacketSamples } from '../vendor/playsvideo/dist/pipeline/ogg-opus.js'
import { createLocalAudioTranscoder, makeAacDecoderConfig } from '../vendor/playsvideo/dist/pipeline/audio-transcode.js'
import { processSegmentWithAbort } from '../vendor/playsvideo/dist/pipeline/segment-processor.js'

// 20ms of stereo silence, the smallest valid Opus packet.
const SILENCE = new Uint8Array([0xfc, 0xff, 0xfe])
const OPUS_HEAD = new Uint8Array([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0])

const bytes = (...parts) => Uint8Array.from(parts.flatMap(part => typeof part === 'number' ? [part] : [...part]))
const ascii = text => new TextEncoder().encode(text)
const uint = (value, length) => Array.from({ length }, (_, i) => (value / 2 ** (8 * (length - 1 - i))) & 0xff)
const element = (id, ...content) => {
  const body = bytes(...content)
  return bytes(id, 0x10 | body.length >> 24, ...uint(body.length & 0xffffff, 3), body)
}

/** An Opus-only MKV without DefaultDuration whose clusters end in a laced block, as FFmpeg writes quiet passages. */
function lacedOpusMkv(clusters) {
  const float = value => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, value); return b }
  const track = element([0xae], element([0xd7], 1), element([0x73, 0xc5], 1), element([0x83], 2), element([0x86], ascii('A_OPUS')),
    element([0x63, 0xa2], OPUS_HEAD), element([0xe1], element([0xb5], float(48000)), element([0x9f], 2)))
  // Each cluster holds one plain frame and one block with four laced frames: 100ms.
  const cluster = index => element([0x1f, 0x43, 0xb6, 0x75], element([0xe7], uint(index * 100, 2)),
    element([0xa3], 0x81, 0, 0, 0x80, SILENCE),
    element([0xa3], 0x81, 0, 20, 0x82, 3, 3, 3, 3, SILENCE, SILENCE, SILENCE, SILENCE))
  return bytes(
    element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], ascii('matroska')), element([0x42, 0x87], 4), element([0x42, 0x85], 2)),
    element([0x18, 0x53, 0x80, 0x67],
      element([0x15, 0x49, 0xa9, 0x66], element([0x2a, 0xd7, 0xb1], uint(1e6, 3)), element([0x44, 0x89], float(clusters * 100))),
      element([0x16, 0x54, 0xae, 0x6b], track),
      ...Array.from({ length: clusters }, (_, i) => cluster(i))))
}

async function createRunner() {
  const dir = new URL('../vendor/playsvideo/dist/vendor/ffmpeg-core-audio/', import.meta.url)
  globalThis.self ??= globalThis
  globalThis.location ??= { href: 'http://local/' }
  const { default: createCore } = await import(new URL('ffmpeg-core.js', dir))
  const core = await createCore({ wasmBinary: await readFile(new URL('ffmpeg-core.wasm', dir)) })
  return {
    writeInput: async (name, data) => core.FS.writeFile(name, data),
    readOutput: async name => core.FS.readFile(name),
    deleteFile: async name => { try { core.FS.unlink(name) } catch { /* not created */ } },
    run: async args => {
      const log = []
      core.setLogger(({ message }) => log.push(message))
      const exitCode = core.exec(...args)
      core.reset()
      return { exitCode, stderr: log.join('\n') }
    },
  }
}

test('Opus packets report their own duration', () => {
  assert.equal(opusPacketSamples(SILENCE), 960)
  assert.equal(opusPacketSamples(new Uint8Array([0xfd, 0])), 1920)
  assert.equal(opusPacketSamples(new Uint8Array([0xff, 3])), 2880)
  assert.equal(opusPacketSamples(new Uint8Array([0x18])), 2880)
})

test('Ogg Opus keeps the channel mapping and hides the preroll behind pre-skip', () => {
  const surround = new Uint8Array(27)
  surround.set(OPUS_HEAD)
  surround[9] = 6
  surround[18] = 1
  surround.set([4, 2, 0, 4, 1, 2, 3, 5], 19)
  const ogg = muxOggOpus([{ data: SILENCE }], { prerollPackets: [{ data: SILENCE }, { data: SILENCE }], description: surround })
  const head = ogg.subarray(28, 28 + 27)
  assert.equal(String.fromCharCode(...ogg.subarray(0, 4)), 'OggS')
  assert.equal(head[9], 6)
  assert.deepEqual([...head.subarray(18)], [1, 4, 2, 0, 4, 1, 2, 3, 5])
  assert.equal(new DataView(head.buffer, head.byteOffset).getUint16(10, true), 1920)
})

test('laced Opus frames at the end of a cluster get separate timestamps', async () => {
  const demux = await demuxBlob(new Blob([lacedOpusMkv(3)]))
  try {
    const times = []
    for (let packet = await demux.audioSink.getFirstPacket(); packet; packet = await demux.audioSink.getNextPacket(packet)) times.push(Math.round(packet.timestamp * 1000))
    assert.deepEqual(times, Array.from({ length: 15 }, (_, i) => i * 20))
  } finally {
    demux.dispose()
  }
})

test('Opus segments go through the bundled ffmpeg and keep their length', async () => {
  const demux = await demuxBlob(new Blob([lacedOpusMkv(40)]))
  const runner = await createRunner()
  const plan = [{ sequence: 0, startSec: 0, durationSec: 2 }, { sequence: 1, startSec: 2, durationSec: 2 }]
  const base = createLocalAudioTranscoder(runner)
  const seen = []
  const config = {
    ...demux, plan, doTranscode: true, sourceCodec: demux.audioCodec,
    audioDecoderConfig: makeAacDecoderConfig(demux.audioDecoderConfig), sourceAudioDecoderConfig: demux.audioDecoderConfig,
    transcodeAudio: async opts => { const result = await base(opts); seen.push({ preroll: opts.prerollPackets.length, result }); return result },
  }
  try {
    for (const index of [0, 1]) assert.ok((await processSegmentWithAbort(config, index)).mediaData.length > 0)
  } finally {
    demux.dispose()
  }
  assert.deepEqual(seen.map(entry => entry.preroll), [0, 4])
  for (const { result } of seen) {
    assert.ok(Math.abs(result.metrics.outputDurationSec - 2) < 0.05, `unexpected length ${result.metrics.outputDurationSec}`)
  }
})
