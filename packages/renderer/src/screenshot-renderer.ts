import { VideoSample } from 'mediabunny';
import type { ExportRecorder } from './export-performance.js';
import type { CompositionAudio } from '@motionharness/core/composition-audio';
import type { Renderer, SceneSession } from './render-contracts.js';
import { createRenderJob } from './render-job.js';
import { encodeCanvasVideo } from './encode-video.js';
import { createFramePreview } from './frame-preview.js';

export interface ScreenshotScene extends SceneSession {
  /** The host captures the prepared scene as one PNG at the requested size. */
  captureFrame(index: number, signal: AbortSignal): Promise<Blob>;
  /** Values above one require independent scene surfaces owned by the host. */
  readonly concurrentFrames?: number;
  readonly fileStorage?: boolean;
  readonly audio?: CompositionAudio;
  readonly performance?: ExportRecorder;
}

/** Native-host capture has no display stream, foreground gate or tile layout. */
export function createScreenshotRenderer(options: { preview?: { maxWidth: number; maxHeight: number } } = {}): Renderer<ScreenshotScene> {
  const claimed = new WeakSet<ScreenshotScene>();
  let active = false;
  return {
    capabilities: () => ({ id: 'host-screenshot', outputs: [{ format: 'png', mimeType: 'image/png' }, { format: 'mp4', mimeType: 'video/mp4' }], available: true, issues: [], requiresForeground: false, requiresUserAction: false, maxConcurrentJobs: 1 }),
    createJob(scene, input) {
      const request = Object.freeze({ ...input });
      if (request.motionBlur != null) throw new Error('Motion blur requires the native host renderer');
      if (request.format === 'mp4' && request.alpha && request.alpha !== 'none' || request.codec && request.codec !== 'h264') throw new Error('Unsupported screenshot codec or alpha; HEVC and ProRes require the native host encoder');
      if (!['png', 'mp4'].includes(request.format)
        || ![request.width, request.height].every(value => Number.isSafeInteger(value) && value > 0)
        || ![request.fps, request.duration].every(value => Number.isFinite(value) && value > 0)
        || !Number.isFinite(request.start) || request.start < 0
        || !Number.isSafeInteger(Math.ceil(request.duration * request.fps))
        || !['balanced', 'high', 'master'].includes(request.quality)) throw new Error('Invalid screenshot render request');
      if (active) throw new Error('Only one screenshot job may own this renderer at a time');
      if (claimed.has(scene)) throw new Error('Create a fresh screenshot scene for each job');
      claimed.add(scene); active = true;
      let preview: ReturnType<typeof createFramePreview> | undefined;
      let canvas: HTMLCanvasElement | undefined;
      return createRenderJob({
        async run(context) {
          const perf = scene.performance;
          const measure = <T>(name: string, work: () => Promise<T>, index: number) => perf ? perf.measure(name, work, index) : work();
          const capture = async (time: number, index: number, signal = context.signal) => {
            signal.throwIfAborted();
            await measure('prepareMs', async () => scene.prepareFrame(time, { signal }), index);
            signal.throwIfAborted();
            const blob = await measure('captureMs', () => scene.captureFrame(index, signal), index);
            perf?.frame(index, { pngBytes: blob.size, imageReadyMs: perf.now() });
            signal.throwIfAborted();
            if (blob.type !== 'image/png') throw new Error('Host did not return a PNG frame');
            return blob;
          };
          context.update('rendering');
          if (request.format === 'png') {
            const begin = perf?.now();
            if (begin !== undefined) perf!.frame(0, { startMs: begin });
            const blob = await capture(request.start, 0);
            const bitmap = await createImageBitmap(blob);
            try {
              context.signal.throwIfAborted();
              if (bitmap.width !== request.width || bitmap.height !== request.height) throw new Error('Host screenshot dimensions differ from the export request');
            } finally { bitmap.close(); }
            if (begin !== undefined) perf!.frame(0, { totalMs: perf!.now() - begin });
            context.update('finalizing', { progress: { completed: 1, total: 1 } });
            return { blob, mimeType: blob.type, format: request.format, width: request.width, height: request.height };
          }
          canvas = document.createElement('canvas');
          canvas.width = request.width; canvas.height = request.height;
          const drawing = canvas.getContext('2d', { alpha: false });
          if (!drawing) throw new Error('Cannot create the output frame canvas');
          if (options.preview) preview = createFramePreview(options.preview, (blob, frame) => context.preview(blob, frame), context.signal);
          const blob = await encodeCanvasVideo({
            performance: perf, canvas, samples: true, prefetch: true, concurrentFrames: scene.concurrentFrames, fileStorage: scene.fileStorage, start: request.start, length: request.duration, fps: request.fps, quality: request.quality, audio: scene.audio, signal: context.signal,
            async renderFrame(time, index, signal) {
              const png = await capture(time, index, signal);
              const bitmap = await measure('decodeMs', () => createImageBitmap(png), index);
              try {
                signal.throwIfAborted();
                if (bitmap.width !== request.width || bitmap.height !== request.height) throw new Error('Host screenshot dimensions differ from the export request');
                preview?.capture(bitmap, index + 1);
                // Preserve the established opaque sRGB canvas-to-encoder path.
                // Constructing VideoSample snapshots its pixels synchronously,
                // so a later worker may safely reuse the canvas.
                const sample = () => {
                  drawing.drawImage(bitmap, 0, 0);
                  return new VideoSample(canvas!, { timestamp: index / request.fps, duration: 1 / request.fps });
                };
                return perf ? perf.sync('drawMs', sample, index) : sample();
              } finally { bitmap.close(); }
            },
            onProgress(completed, total) {
              context.update('rendering', { progress: { completed, total } });
            },
            onFinalizing: () => context.update('finalizing'),
          });
          return { blob, mimeType: blob.type, format: request.format, width: request.width, height: request.height };
        },
        async dispose() {
          try { preview?.dispose(); }
          finally {
            if (canvas) canvas.width = canvas.height = 0;
            try { await scene.dispose(); } finally { active = false; }
          }
        },
      });
    },
  };
}
