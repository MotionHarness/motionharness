import { t } from "@motionharness/core/i18n";
import { exportMhDomVideo } from "./dom-video-export.js";
import { abortError } from "./capture-session.js";
import type { MhExportSurfaceAdapter } from "./export-types.js";
import type { Renderer, RendererCapabilities, RenderRequest, SceneSession } from "./render-contracts.js";
import { createRenderJob } from "./render-job.js";
import { createFramePreview } from "./frame-preview.js";
import type { CompositionAudio } from '@motionharness/core/composition-audio';

export interface ElementCaptureScene extends SceneSession {
  readonly surface: MhExportSurfaceAdapter;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly audio?:CompositionAudio;
}
function once(operation: () => void | Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => pending ??= Promise.resolve().then(operation);
}
/** Bind the existing surface to task lifetime. Method binding prevents accidental
 * callback reassignment, but DOES NOT freeze closures, HMR modules or resources. */
export function createElementCaptureScene(surface: MhExportSurfaceAdapter, options: { logicalWidth: number; logicalHeight: number; audio?:CompositionAudio; release?(): void | Promise<void> }): ElementCaptureScene {
  const fit = surface.fit.bind(surface), renderFrame = surface.renderFrame.bind(surface), releaseSurface = surface.dispose?.bind(surface);
  const captureViewport = surface.captureViewport?.bind(surface), pulseCapture = surface.pulseCapture.bind(surface), renderTile = surface.renderTile.bind(surface), commitTile = surface.commitTile.bind(surface);
  const release = options.release;
  const cleanupSurface = once(() => releaseSurface?.());
  let disposed = false;
  const capture: MhExportSurfaceAdapter = Object.freeze({
    get element() { return surface.element; },
    fit, renderFrame, pulseCapture, renderTile, commitTile, dispose: cleanupSurface,
    ...(captureViewport ? { captureViewport } : {}),
  });
  const cleanupScene = once(async () => {
    try { await cleanupSurface(); } finally { await release?.(); }
  });
  return Object.freeze({ surface: capture, logicalWidth: options.logicalWidth, logicalHeight: options.logicalHeight, audio:options.audio,
    async prepareFrame(time: number, { signal }: { signal: AbortSignal }) {
      if (disposed) throw renderError("scene_disposed", "Scene has already been released");
      if (signal.aborted) throw abortError();
      await renderFrame(time, { signal });
      if (signal.aborted) throw abortError();
    },
    dispose() {
      disposed = true;
      return cleanupScene();
    },
  });
}
function renderError(code: string, message: string): Error & { code: string } { return Object.assign(new Error(message), { code }); }
function checkedRequest(request: RenderRequest): RenderRequest {
  if (request.motionBlur != null) throw renderError('unsupported_profile', 'Motion blur requires the native host renderer');
  if (request.alpha && request.alpha !== 'none' || request.codec && request.codec !== 'h264') throw renderError('unsupported_profile', 'HEVC, ProRes and transparent output require the native host renderer');
  const copy = { format: request.format, width: request.width, height: request.height, fps: request.fps, start: request.start, duration: request.duration, quality: request.quality };
  if (!["png", "mp4"].includes(copy.format)) throw renderError("unsupported_format", "Element Capture supports PNG and MP4");
  if (![copy.width, copy.height].every(value => Number.isSafeInteger(value) && value > 0)) throw renderError("invalid_dimensions", "Output dimensions must be positive safe integers");
  if (!Number.isFinite(copy.fps) || copy.fps <= 0 || !Number.isFinite(copy.start) || copy.start < 0 || !Number.isFinite(copy.duration) || copy.duration <= 0 || !Number.isSafeInteger(Math.ceil(copy.duration * copy.fps))) throw renderError("invalid_frame_range", "Export requires a finite start/duration/fps range");
  if (!["balanced", "high", "master"].includes(copy.quality)) throw renderError("invalid_quality", "Unknown Element Capture quality");
  return Object.freeze(copy);
}
let activeJob: symbol | undefined;
const claimedScenes = new WeakSet<SceneSession>();

/** Current implementation adapter. Capture/layout/marker/encoding algorithms
 * stay in exportMhDomVideo; this layer owns user actions and task state. */
export function createElementCaptureRenderer(options: { preview?: { maxWidth: number; maxHeight: number } } = {}): Renderer<ElementCaptureScene> {
  const previewOptions = options.preview ? Object.freeze({ ...options.preview }) : undefined;
  if (previewOptions && ![previewOptions.maxWidth, previewOptions.maxHeight].every(value => Number.isSafeInteger(value) && value > 0 && value <= 1024)) throw new Error("Invalid preview dimensions");
  const capabilities = (): RendererCapabilities => {
    const missing: string[] = [];
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) missing.push("display-capture");
    if (typeof window === "undefined" || !("RestrictionTarget" in window)) missing.push("element-restriction");
    if (typeof window === "undefined" || !("MediaStreamTrackProcessor" in window)) missing.push("track-processor");
    const outputs = [{ format: "png", mimeType: "image/png" }];
    if (typeof window !== "undefined" && "VideoEncoder" in window) outputs.push({ format: "mp4", mimeType: "video/mp4" });
    return Object.freeze({ id: "element-capture", outputs: Object.freeze(outputs.map(value => Object.freeze(value))), available: missing.length === 0,
      issues: Object.freeze(missing.map(name => Object.freeze({ code: `missing_${name}`, message: `Browser capability unavailable: ${name}` }))),
      requiresForeground: true, requiresUserAction: true, maxConcurrentJobs: 1,
    });
  };
  return Object.freeze({ capabilities, createJob(scene: ElementCaptureScene, input: RenderRequest) {
    const request = checkedRequest(input);
    const logicalWidth = scene.logicalWidth, logicalHeight = scene.logicalHeight;
    if (![logicalWidth, logicalHeight].every(value => Number.isFinite(value) && value > 0)) throw renderError("invalid_scene_dimensions", "Scene logical dimensions must be positive");
    // Finish every synchronous input read/bind before accepting ownership.
    // A throwing host getter must not leave an unreturnable task reservation.
    const prepareFrame = scene.prepareFrame.bind(scene), dispose = scene.dispose.bind(scene);
    if (activeJob) throw renderError("renderer_busy", "Only one Element Capture job may own this runtime page at a time");
    if (claimedScenes.has(scene)) throw renderError("scene_already_used", "Create a fresh Scene session for each task");
    const token = Symbol("element-capture-job"); activeJob = token; claimedScenes.add(scene);
    let preview: ReturnType<typeof createFramePreview> | undefined;
    try { return createRenderJob({
      async run(context) {
        if (previewOptions) preview = createFramePreview(previewOptions, (blob, frame) => context.preview(blob, frame), context.signal);
        const supported = capabilities();
        if (!supported.available || !supported.outputs.some(output => output.format === request.format)) throw renderError("renderer_unavailable", "This browser does not support the requested capture output");
        const surface = scene.surface;
        // A second reference to the same physical surface is not a code or asset
        // snapshot. Products must eventually supply their immutable Scene lease.
        const adapter: MhExportSurfaceAdapter = {
          get element() { return surface.element; },
          fit: layout => surface.fit(layout),
          renderFrame: time => prepareFrame(time, { signal: context.signal }),
          pulseCapture: () => surface.pulseCapture(),
          renderTile: tile => surface.renderTile(tile),
          commitTile: tile => surface.commitTile(tile),
          dispose: () => surface.dispose?.(),
          ...(surface.captureViewport ? { captureViewport: () => surface.captureViewport!() } : {}),
        };
        let framesComplete = false;
        let foreground: "active" | "paused" | "resuming" = "active";
        const blob = await exportMhDomVideo({ width: request.width, height: request.height, logicalWidth, logicalHeight,
          fps: request.fps, start: request.start, length: request.duration, quality: request.quality,
          surface: adapter, signal: context.signal, captureProbeOnly: request.format === "png", audio:scene.audio,
          requestCapture: options => context.requestAction({ kind: "display-capture", label: t("选择当前标签页"), description: t("允许捕获当前运行标签页以导出工程画面") },
            () => navigator.mediaDevices.getDisplayMedia(options),
            stream => {
              const errors: unknown[] = [];
              for (const track of stream.getTracks()) { try { track.stop(); } catch (error) { errors.push(error); } }
              if (errors.length) throw new AggregateError(errors, "Late capture tracks could not all be stopped");
            }),
          onCaptureProbe: report => context.diagnostic("element-capture-probe", structuredClone(report)),
          onStatus: message => context.status(message),
          onForegroundState: phase => { foreground = phase; context.update(phase === "active" ? framesComplete ? "finalizing" : "rendering" : phase); },
          onProgress: (completed, total, canvas) => { framesComplete = completed >= total; context.update(foreground === "active" ? framesComplete ? "finalizing" : "rendering" : foreground, { progress: { completed, total } }); preview?.capture(canvas, completed); },
        });
        preview?.dispose();
        return { blob, mimeType: blob.type, format: request.format, width: request.width, height: request.height };
      },
      async dispose() {
        try { preview?.dispose(); } finally {
          try { await dispose(); } finally { if (activeJob === token) activeJob = undefined; }
        }
      },
    }); } catch (error) {
      if (activeJob === token) activeJob = undefined;
      claimedScenes.delete(scene); throw error;
    }
  } });
}
