import { createMp4File } from './mp4-file.js';
import { aacRollRecoveryParts } from './mp4-audio-metadata.js';
import type { ExportRecorder } from './export-performance.js';
import {createAacExport} from './aac-export.js';
import {
  BufferTarget,
  CanvasSource,
  VideoSampleSource,
  type VideoSample,
  type VideoEncodingConfig,
  Mp4OutputFormat,
  Output,
  Quality,
  getFirstEncodableVideoCodec,
  type VideoCodec,
  type Target,
} from "mediabunny";

import { mhExportProfiles as profiles, mhExportBitrate, type MhExportQuality } from "./export-profile.js";
export { mhExportFramePlan, mhExportBitrate, mhFormatExportBitrate, type MhExportQuality } from "./export-profile.js";

export type MhMp4Encoder = {
  output: Output<Mp4OutputFormat, Target>;
  source: { add(timestamp: number, duration: number, options: VideoEncoderEncodeOptions, sample?: VideoSample): Promise<void>; close(): void };
  artifact(): Promise<Blob>;
  discard(): Promise<void>;
  codec: VideoCodec;
  audio?: Awaited<ReturnType<typeof createAacExport>>;
};

/** Both capture transports encode the same quality profile into an MP4. */
export async function createMhMp4Encoder(
  canvas: HTMLCanvasElement,
  options: {
    performance?: ExportRecorder;
    samples?: boolean;
    fileStorage?: { duration: number };
    fps: number;
    quality: MhExportQuality;
    codecs: VideoCodec[];
    unsupportedMessage: string;
    audio?: {sampleRate:number;numberOfChannels:number;duration:number};
  },
): Promise<MhMp4Encoder> {
  const { width, height } = canvas;
  const quality = new Quality({
    quantizer: profiles[options.quality].quantizer,
    bitrate: mhExportBitrate(width, height, options.fps, options.quality),
    bitrateMode: "constant",
  });
  const codec = await getFirstEncodableVideoCodec(options.codecs, {
    width,
    height,
    quality,
  });
  if (!codec) throw new Error(options.unsupportedMessage);
  const file = options.fileStorage ? await createMp4File() : undefined;
  const target = file?.target ?? new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: file ? "reserve" : "in-memory" }),
    target,
  });
  let audio:Awaited<ReturnType<typeof createAacExport>>|undefined;
  try {
    const config: VideoEncodingConfig = {
      codec,
      quality,
      latencyMode: "quality",
      keyFrameInterval: 2,
      contentHint: "detail",
      ...(options.performance ? {
        onEncoderConfig: config => options.performance!.config({ ...config }),
        onEncodedSample: sample => options.performance!.encodedStart(sample.timestamp),
        onEncodedPacket: packet => options.performance!.encoded(packet.timestamp, packet.data.byteLength, packet.type === "key"),
      } : {}),
    };
    const track = options.samples ? new VideoSampleSource(config) : new CanvasSource(canvas, config);
    const source = {
      async add(timestamp: number, duration: number, encodeOptions: VideoEncoderEncodeOptions, sample?: VideoSample) {
        if (track instanceof VideoSampleSource) {
          if (!sample) throw new Error('Screenshot sample missing');
          await track.add(sample, encodeOptions);
        } else await track.add(timestamp, duration, encodeOptions);
      },
      close: () => track.close(),
    };
    output.addVideoTrack(track, { frameRate: options.fps, ...(options.fileStorage ? { maximumPacketCount: Math.ceil(options.fileStorage.duration * options.fps) + 32 } : {}) });
    if(options.audio){
      audio=await createAacExport(options.audio.duration,options.audio.sampleRate);
      output.addAudioTrack(audio.packets, options.fileStorage ? { maximumPacketCount: Math.ceil(options.audio.duration * options.audio.sampleRate / 1024) + 32 } : {});
    }
    await output.start();
    return { output, source, codec, audio,
      async artifact() {
        if (file) return file.artifact(Boolean(audio));
        const buffer = (target as BufferTarget).buffer;
        if (!buffer) throw new Error('MP4 encoder produced no output');
        return new Blob(audio ? aacRollRecoveryParts(buffer) : [buffer], { type: 'video/mp4' });
      },
      async discard() { await file?.discard(); },
    };
  } catch (error) {
    await audio?.dispose().catch(()=>{});
    if (!["canceled", "finalized"].includes(output.state))
      await output.cancel().catch(() => {});
    await file?.discard();
    throw error;
  }
}
