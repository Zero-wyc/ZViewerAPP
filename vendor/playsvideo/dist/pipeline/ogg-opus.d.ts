import type { EncodedPacket } from 'mediabunny';
export declare const OPUS_PREROLL_SEC: number;
export declare function opusPacketSamples(data: Uint8Array): number;
export declare function muxOggOpus(packets: Pick<EncodedPacket, 'data'>[], opts?: {
    prerollPackets?: Pick<EncodedPacket, 'data'>[];
    description?: AllowSharedBufferSource | null;
    channels?: number;
}): Uint8Array;
