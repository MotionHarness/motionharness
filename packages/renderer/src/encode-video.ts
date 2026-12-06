import type { ExportRecorder } from './export-performance.js';
import { AudioSample, type VideoSample } from 'mediabunny';
import { t } from '@motionharness/core/i18n';
import type { CompositionAudio } from '@motionharness/core/composition-audio';
import { createMhMp4Encoder, mhExportFramePlan } from './mp4-encoder.js';
import type { MhExportQuality } from './export-profile.js';

/** Capture transports supply complete frames; timestamps, audio and encoding
 * are shared by the browser and native host. */
export async function encodeCanvasVideo(options: {
  performance?: ExportRecorder;
  canvas: HTMLCanvasElement;
  samples?: boolean;
  /** Only immutable samples can overlap the next scene update. */
  prefetch?: boolean;
  concurrentFrames?: number;
  fileStorage?: boolean;
  start: number;
  length: number;
  fps: number;
  quality: MhExportQuality;
  signal: AbortSignal;
  audio?: CompositionAudio;
  renderFrame(time: number, index: number, signal: AbortSignal): Promise<void | VideoSample>;
  releaseFrames?(): Promise<void>;
  onProgress?(completed: number, total: number, canvas: HTMLCanvasElement): void;
  onFinalizing?(): void;
}): Promise<Blob> {
  const perf = options.performance;
  const measure = <T>(name: string, work: () => Promise<T>, index?: number) => perf ? perf.measure(name, work, index) : work();
  const encoder = await measure('encoderInitMs', () => createMhMp4Encoder(options.canvas, {
    performance: perf, samples: options.samples, fileStorage: options.fileStorage ? { duration: options.length } : undefined,
    fps: options.fps, quality: options.quality, codecs: ['avc'],
    unsupportedMessage: t('当前浏览器无法以 H.264 编码该尺寸'),
    audio: options.audio ? { sampleRate: options.audio.sampleRate, numberOfChannels: options.audio.numberOfChannels, duration: options.length } : undefined,
  }));
  const { source, output } = encoder;
  let completed = false;
  let audioOffset = 0;
  const audioRate = options.audio?.sampleRate ?? 48000;
  const audioTotal = Math.round(options.length * audioRate);
  const addAudioUntil = async (end: number, index?: number) => {
    if (!options.audio || !encoder.audio) return;
    const target = Math.min(audioTotal, Math.round(end * audioRate));
    while (audioOffset < target) {
      options.signal.throwIfAborted();
      const count = Math.min(4096, target - audioOffset);
      const chunk = await measure('audioMixMs', () => options.audio!.render(options.start + audioOffset / audioRate, count / audioRate, options.signal), index);
      const data = new Float32Array(count * chunk.channels.length);
      chunk.channels.forEach((plane, index) => data.set(plane, index * count));
      const sample = new AudioSample({ format: 'f32-planar', data, numberOfChannels: chunk.channels.length, sampleRate: audioRate, timestamp: audioOffset / audioRate });
      try { await measure('audioSubmitMs', () => encoder.audio!.add(sample), index); } finally { sample.close(); }
      audioOffset += count;
    }
  };
  type Frame = { sample: void | VideoSample; begin?: number; readyAt?: number };
  const captureAbort = new AbortController();
  const captureSignal = AbortSignal.any([options.signal, captureAbort.signal]);
  const queued: Promise<{ value: Frame } | { error: unknown }>[] = [];
  let nextIndex = 0;
  const render = async (index: number): Promise<Frame> => {
    const begin = perf?.now();
    if (begin !== undefined) perf!.frame(index, { startMs: begin });
    const sample = await options.renderFrame(options.start + index / options.fps, index, captureSignal);
    return { sample, begin, readyAt: perf?.now() };
  };
  try {
    if (options.prefetch && !options.samples) throw new Error('Prefetch requires immutable frame samples');
    const { total, frameDuration } = mhExportFramePlan(options.length, options.fps);
    const concurrency = options.prefetch ? options.concurrentFrames ?? 1 : 1;
    // Matches the host's MAX_CAPTURE_QUEUE_DEPTH (Chrome's per-host connection limit).
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('Invalid frame queue capacity');
    const fill = () => {
      while (nextIndex < total && queued.length < concurrency) {
        queued.push(render(nextIndex++).then(value => ({ value }), error => ({ error })));
      }
    };
    for (let index = 0; index < total; index += 1) {
      options.signal.throwIfAborted();
      const timestamp = index * frameDuration;
      fill();
      const ready = await queued.shift()!;
      if ('error' in ready) throw ready.error;
      const { sample, begin, readyAt } = ready.value;
      if (readyAt !== undefined) perf!.duration('queueWaitMs', perf!.now() - readyAt, index);
      try {
        options.signal.throwIfAborted();
        if (options.prefetch) fill();
        await measure('submitMs', () => source.add(timestamp, frameDuration, { keyFrame: index % Math.max(1, Math.round(options.fps * 2)) === 0 }, sample ?? undefined), index);
      } finally { sample?.close(); }
      await measure('audioMs', () => addAudioUntil(timestamp + frameDuration, index), index);
      if (begin !== undefined) perf!.frame(index, { totalMs: perf!.now() - begin });
      options.onProgress?.(index + 1, total, options.canvas);
    }
    // Element Capture must release its GPU pipeline before encoder flushing.
    await options.releaseFrames?.();
    options.signal.throwIfAborted();
    options.onFinalizing?.();
    source.close();
    await addAudioUntil(options.length);
    await encoder.audio?.close();
    await measure('finalizeMs', () => output.finalize());
    const artifact = await measure('artifactMs', () => encoder.artifact());
    completed = true;
    return artifact;
  } finally {
    // Failures also cancel speculative capture, without changing the job's
    // failure into user cancellation. Drain and release its immutable samples.
    captureAbort.abort();
    for (const remaining of await Promise.all(queued)) {
      if ('value' in remaining) remaining.value.sample?.close();
    }
    await encoder.audio?.dispose().catch(() => {});
    if (!['canceled', 'finalized'].includes(output.state)) await output.cancel().catch(() => {});
    if (!completed) await encoder.discard();
  }
}
