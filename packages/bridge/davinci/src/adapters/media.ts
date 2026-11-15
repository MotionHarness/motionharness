import { z } from 'zod';
import { createRequire } from 'node:module';
import { assert } from '../core/errors.js';
import type { MediaInfo, OutputSpec } from '../core/model.js';
import { parseJson, run, runBytes } from './process.js';
import { fileDigest } from '../core/hash.js';

const streamSchema = z.object({ codec_type: z.string(), codec_name: z.string().optional(), width: z.number().optional(), height: z.number().optional(), avg_frame_rate: z.string().optional(), r_frame_rate: z.string().optional(), nb_read_frames: z.string().optional() }).passthrough();
export function parseProbe(raw: unknown): MediaInfo {
  const data = z.object({ streams: z.array(streamSchema), format: z.object({ format_name: z.string() }).passthrough() }).parse(raw);
  const videos = data.streams.filter(s => s.codec_type === 'video');
  assert(videos.length === 1 && data.format.format_name.split(',').some(format => ['mp4','mov'].includes(format)), 'INVALID_MEDIA', '需要恰好一个视频流的完整 MP4 或 MOV。');
  const video = videos[0]!;
  const container = (data.format as { tags?: { major_brand?: string } }).tags?.major_brand?.trim() === 'qt' ? 'mov' as const : 'mp4' as const;
  const [num, den] = (video.avg_frame_rate ?? '').split('/').map(Number);
  assert(num && den && Number.isSafeInteger(num) && Number.isSafeInteger(den) && num > 0 && den > 0, 'INVALID_MEDIA', '无法确定视频的有理数帧率。');
  const [rnum, rden] = (video.r_frame_rate ?? '').split('/').map(Number);
  assert(rnum && rden && rnum * den === num * rden, 'UNSUPPORTED_MEDIA', '首版只接受固定帧率视频。');
  const frameCount = Number(video.nb_read_frames);
  assert(Number.isSafeInteger(frameCount) && frameCount > 0 && video.width && video.height, 'INVALID_MEDIA', '视频未能完整读取帧数或尺寸。');
  const color = ['color_space', 'color_transfer', 'color_primaries', 'color_range'].some(key => typeof video[key] === 'string')
    ? { space: String(video.color_space ?? 'unknown'), transfer: String(video.color_transfer ?? 'unknown'), primaries: String(video.color_primaries ?? 'unknown'), range: String(video.color_range ?? 'unknown') } : undefined;
  return { width: video.width, height: video.height, fps: { num, den }, frameCount, audioStreams: data.streams.filter(s => s.codec_type === 'audio').length, codec: video.codec_name ?? 'unknown', container, ...(color ? { color } : {}) };
}
export function checkMedia(media: MediaInfo, spec: OutputSpec) {
  assert(media.audioStreams === 0, 'AUDIO_UNSUPPORTED', '首版画面桥接暂不接收含音频的视频，防止静默丢声。');
  assert(media.width === spec.width && media.height === spec.height && media.frameCount === spec.frameCount && media.fps.num * spec.fps.den === spec.fps.num * media.fps.den,
    'OUTPUT_SPEC_MISMATCH', '视频的实际尺寸、帧率或帧数不符合请求。', { actual: media, expected: spec });
}
export class MediaAdapter {
  constructor(readonly executable = defaultFfprobe(), readonly decoder = defaultFfmpeg()) {}
  async capabilities() { return { version: (await run(this.executable, ['-version'])).stdout.split('\n')[0], finalFrameValidation: await this.finalCapabilities().then(details => ({ available: true, ...details }), () => ({ available: false, nextStep: '安装可选 ffmpeg 依赖或设置 MH_BRIDGE_FFMPEG 后再导出。' })) }; }
  async probe(path: string, spec: OutputSpec, signal?: AbortSignal) {
    const result = await run(this.executable, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-show_frames', '-show_entries', 'stream:format:frame=best_effort_timestamp_time,pkt_duration_time', '-of', 'json', path], { signal, timeoutMs: 3600000 });
    assert(!result.stderr.trim(), 'INVALID_MEDIA', '读取视频时出现解码错误。', { diagnostic: result.stderr.slice(-2000) });
    const raw = parseJson(result.stdout);
    const media = parseProbe(raw);
    checkMedia(media, spec);
    assert(media.container === (spec.format ?? 'mp4'), 'UNSUPPORTED_MEDIA', '容器格式与请求不一致，不能仅通过改扩展名回填。');
    const data = z.object({ streams: z.array(z.object({ codec_type: z.string(), pix_fmt: z.string().optional() })), frames: z.array(z.object({ best_effort_timestamp_time: z.string() })) }).parse(raw);
    const pixelFormat = data.streams.find(s => s.codec_type === 'video')?.pix_fmt;
    const prores = spec.format === 'mov';
    const expectedPixels = prores ? spec.alpha === 'straight' ? ['yuva444p10le','yuva444p12le','yuva444p16le'] : ['yuv444p10le','yuv444p12le','yuva444p12le'] : ['yuv420p','yuvj420p'];
    assert(media.codec === (prores ? 'prores' : 'h264') && pixelFormat && expectedPixels.includes(pixelFormat), 'UNSUPPORTED_MEDIA', '编码或透明通道与输出规格不一致。');
    if (prores) {
      const video = (raw as {streams: {codec_type: string; profile?: string}[]}).streams.find(stream => stream.codec_type === 'video');
      assert(video?.profile === (spec.codec === 'prores-4444-xq' ? '4444 XQ' : '4444'), 'UNSUPPORTED_MEDIA', 'ProRes 档位与请求不一致。');
      assert(media.color?.space === 'bt709' && media.color.transfer === 'bt709' && media.color.primaries === 'bt709', 'UNSUPPORTED_MEDIA', 'ProRes 需要明确的 Rec.709 色彩标记。');
    }
    assert(!media.color || (!/2020|2084|std-b67/i.test(media.color.space + media.color.transfer + media.color.primaries)), 'UNSUPPORTED_MEDIA', '首版 SDR 桥接不接收已标记的 HDR / BT.2020 视频。');
    assert(data.frames.length === media.frameCount, 'INVALID_MEDIA', '完整解码的帧数与媒体计数不一致。');
    const timestamps = data.frames.map(f => Number(f.best_effort_timestamp_time));
    const first = timestamps[0]!;
    assert(Number.isFinite(first) && Math.abs(first) < 0.000002 && timestamps.every((time, index) => Number.isFinite(time) && Math.abs(time - first - index * spec.fps.den / spec.fps.num) < 0.000002), 'UNSUPPORTED_MEDIA', '完整解码发现非零起点、缺帧或可变帧率。');
    return { ...media, validation: { fullDecode: true as const, constantFrameRate: true as const, alpha: spec.alpha, firstTimestamp: first, lastTimestamp: timestamps.at(-1)!, pixelFormat } };
  }
  async finalCapabilities() { return { frameDecoder: (await run(this.decoder, ['-version'])).stdout.split('\n')[0] }; }
  async verifyFrames(path: string, references: { frame: number; index: number; filePath: string }[]) {
    assert(references.length >= 1, 'OUTPUT_PIXEL_UNVERIFIED', '缺少 Resolve 合成画面参考。');
    const decode = async (input: string, index: number) => {
      const result = await runBytes(this.decoder, ['-nostdin', '-v', 'error', '-threads', '1', '-i', input, '-vf', `select=eq(n\\,${index}),scale=64:36:flags=area,format=rgb24`, '-frames:v', '1', '-vsync', '0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { timeoutMs: 180000, maxBytes: 1024 * 1024 });
      assert(result.stdout.length === 64 * 36 * 3 && !result.stderr.trim(), 'OUTPUT_PIXEL_UNVERIFIED', '无法解码所需的实际输出帧。', { diagnostic: result.stderr });
      return result.stdout;
    };
    const samples = [];
    for (const reference of references) {
      const hash = await fileDigest(reference.filePath);
      const [actual, expected] = await Promise.all([decode(path, reference.index), decode(reference.filePath, 0)]);
      let total = 0, squared = 0;
      const tiles = new Array<number>(16 * 9).fill(0);
      for (let i = 0; i < actual.length; i++) { const diff = Math.abs(actual[i]! - expected[i]!); total += diff; squared += diff * diff; const pixel = Math.floor(i / 3), tile = Math.floor((pixel % 64) / 4) + Math.floor(Math.floor(pixel / 64) / 4) * 16; tiles[tile]! += diff; }
      const mean = total / actual.length, rms = Math.sqrt(squared / actual.length), maxTileMean = Math.max(...tiles) / (4 * 4 * 3);
      assert(await fileDigest(reference.filePath) === hash, 'VERSION_CONFLICT', '输出核对期间参考图片被修改。');
      const sample = { frame: reference.frame, outputIndex: reference.index, referenceSha256: hash, meanAbsoluteRgbError: mean, rmsRgbError: rms, maxTileMeanRgbError: maxTileMean };
      assert(mean <= 6 && rms <= 12 && maxTileMean <= 22, 'OUTPUT_PIXEL_MISMATCH', '实际输出与同帧 Resolve 原始媒体合成画面不同，输出未通过画面核对。', sample);
      samples.push(sample);
    }
    return { method: 'resolve-composite-vs-decoded-rgb-grid', width: 64, height: 36, samples, scope: 'first/middle/last frames; SDR 8-bit H.264; bounded compression tolerance' };
  }
}

export function defaultFfprobe() {
  if (process.env.MH_FFPROBE) return process.env.MH_FFPROBE;
  if (process.env.MH_BRIDGE_FFPROBE) return process.env.MH_BRIDGE_FFPROBE;
  try { return (createRequire(import.meta.url)('@ffprobe-installer/ffprobe') as { path: string }).path; }
  catch { return 'ffprobe'; }
}
export function defaultFfmpeg() {
  if (process.env.MH_FFMPEG) return process.env.MH_FFMPEG;
  if (process.env.MH_BRIDGE_FFMPEG) return process.env.MH_BRIDGE_FFMPEG;
  try { return (createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg') as { path: string }).path; }
  catch { return 'ffmpeg'; }
}
