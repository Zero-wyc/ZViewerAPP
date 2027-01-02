/**
 * [本地补丁] 把容器里取出的 Opus 裸包封装成 Ogg Opus（RFC 7845）。
 *
 * ffmpeg 没有「裸 Opus」输入格式，只能经 Ogg 读取。上游把裸包直接拼接后按 `-f ogg` 喂进去，
 * 必然报 `cannot find sync word`。Chromium 的 MSE 能直接播 Opus，不走转码，所以只在
 * WebKit（iOS）上暴露。
 */
const OPUS_RATE = 48000;
const SERIAL = 1;
const FLAG_BOS = 2;
const FLAG_EOS = 4;
/** 解码器从流中间开始时需要的预热时长（RFC 7845 §4.6 建议 80ms）。 */
export const OPUS_PREROLL_SEC = 0.08;
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let bit = 0; bit < 8; bit++) {
        r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    }
    CRC_TABLE[i] = r >>> 0;
}
function crc32(bytes) {
    let crc = 0;
    for (let i = 0; i < bytes.length; i++) {
        crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
    }
    return crc;
}
/** 由 TOC 字节（RFC 6716 §3.1）算出一个包的 48kHz 采样数。 */
export function opusPacketSamples(data) {
    if (!data.length) return 0;
    const config = data[0] >> 3;
    const frame = config < 12
        ? [480, 960, 1920, 2880][config & 3]
        : config < 16
            ? [480, 960][config & 1]
            : [120, 240, 480, 960][config & 3];
    const code = data[0] & 3;
    const frames = code === 0 ? 1 : code < 3 ? 2 : (data[1] ?? 0) & 0x3f;
    return frame * frames;
}
function makeOpusHead(description, channels, preSkip) {
    const source = description
        ? ArrayBuffer.isView(description)
            ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
            : new Uint8Array(description)
        : null;
    let head;
    if (source && source.length >= 19 && String.fromCharCode(...source.subarray(0, 8)) === 'OpusHead') {
        // 保留声道映射（5.1 等多声道必需）
        head = source.slice();
    }
    else {
        head = new Uint8Array(19);
        head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, Math.max(1, Math.min(2, channels || 2))]);
        new DataView(head.buffer).setUint32(12, OPUS_RATE, true);
    }
    new DataView(head.buffer).setUint16(10, preSkip, true);
    return head;
}
function makeOpusTags() {
    const vendor = new TextEncoder().encode('zviewer');
    const tags = new Uint8Array(8 + 4 + vendor.length + 4);
    tags.set(new TextEncoder().encode('OpusTags'));
    new DataView(tags.buffer).setUint32(8, vendor.length, true);
    tags.set(vendor, 12);
    return tags;
}
/** 每个包独占一页：开销约 30 字节/包，换来最简单的页结构。 */
function makePage(packet, granule, sequence, flags) {
    const laces = Math.floor(packet.length / 255) + 1;
    if (laces > 255) {
        throw new Error(`Opus packet too large for one Ogg page: ${packet.length}`);
    }
    const page = new Uint8Array(27 + laces + packet.length);
    const view = new DataView(page.buffer);
    page.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
    view.setBigUint64(6, BigInt(granule), true);
    view.setUint32(14, SERIAL, true);
    view.setUint32(18, sequence, true);
    page[26] = laces;
    page.fill(255, 27, 27 + laces - 1);
    page[27 + laces - 1] = packet.length % 255;
    page.set(packet, 27 + laces);
    view.setUint32(22, crc32(page), true);
    return page;
}
/**
 * @param packets 本段的 Opus 包（只用到 data）
 * @param opts.prerollPackets 本段之前的包，只用于解码器预热，经 pre-skip 从输出里丢掉
 * @param opts.description 源轨道的 decoderConfig.description（OpusHead）
 */
export function muxOggOpus(packets, { prerollPackets = [], description = null, channels = 2 } = {}) {
    const preSkip = prerollPackets.reduce((sum, p) => sum + opusPacketSamples(p.data), 0);
    const pages = [
        makePage(makeOpusHead(description, channels, preSkip), 0, 0, FLAG_BOS),
        makePage(makeOpusTags(), 0, 1, 0),
    ];
    const all = [...prerollPackets, ...packets];
    let granule = 0;
    all.forEach((packet, i) => {
        granule += opusPacketSamples(packet.data);
        pages.push(makePage(packet.data, granule, i + 2, i === all.length - 1 ? FLAG_EOS : 0));
    });
    const out = new Uint8Array(pages.reduce((sum, p) => sum + p.length, 0));
    let offset = 0;
    for (const page of pages) {
        out.set(page, offset);
        offset += page.length;
    }
    return out;
}
