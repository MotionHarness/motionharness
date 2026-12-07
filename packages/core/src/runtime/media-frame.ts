import { videoFrameFailure, type MhMediaFailureReason, type MhVideoFailureStage } from "./video-failure.js";

type MediaPreparationOptions = { timeoutMs?: number; signal?: AbortSignal };

function waitForMediaEvent(
  target: EventTarget,
  events: string | readonly string[],
  message: string | ((reason: MhMediaFailureReason, cause?: unknown) => Error),
  timeoutMs?: number,
  trigger?: () => void,
  signal?: AbortSignal,
  accept?: () => boolean,
) {
  const names = typeof events === "string" ? [events] : events;
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      for (const name of names) target.removeEventListener(name, ready);
      target.removeEventListener("error", failed);
      signal?.removeEventListener("abort", aborted);
    };
    const ready = () => { if (accept && !accept()) return; cleanup(); resolve(); };
    const fail = (reason: MhMediaFailureReason, cause?: unknown) => { cleanup(); reject(typeof message === "string" ? new Error(message) : message(reason, cause)); };
    const failed = () => fail("error");
    const aborted = () => { cleanup(); reject(signal?.reason ?? new DOMException("Cancelled", "AbortError")); };
    if (signal?.aborted) { aborted(); return; }
    signal?.addEventListener("abort", aborted, { once: true });
    for (const name of names) target.addEventListener(name, ready);
    target.addEventListener("error", failed, { once: true });
    if (timeoutMs !== undefined) timer = setTimeout(() => fail("timeout"), timeoutMs);
    try { trigger?.(); } catch (error) { fail("exception", error); }
  });
}

const decodedImages = new WeakMap<HTMLImageElement, string>();
const imageCloneSources = new WeakMap<HTMLImageElement, HTMLImageElement>();

/** A raster clone uses the same decoded resource as its prepared live image. */
export function registerMhImageClone(clone: HTMLImageElement, source: HTMLImageElement) {
  if (clone !== source) imageCloneSources.set(clone, source);
}

const imageRequest = (image: HTMLImageElement) => `${image.src}\n${image.srcset}\n${image.sizes}\n${image.crossOrigin}`;

/** Readiness shared by DOM images, texture inputs and application renderers. */
export async function prepareMhImage(image: HTMLImageElement, options: MediaPreparationOptions & { message?: string } = {}) {
  const message = options.message ?? "图片素材无法解码";
  const source = `${image.src}\n${image.currentSrc}\n${image.srcset}\n${image.sizes}`;
  if (image.complete && image.naturalWidth && decodedImages.get(image) === source) return;
  const original = imageCloneSources.get(image);
  const sharedRequest = original && imageRequest(original) === imageRequest(image);
  if (sharedRequest) await prepareMhImage(original, options);
  if (!image.complete) await waitForMediaEvent(image, "load", message, options.timeoutMs);
  if (!image.naturalWidth) throw new Error(message);
  // The clone still waits for intrinsic dimensions, while its original owns
  // decode/error readiness. Avoid another decode task for every raster stage.
  if (!sharedRequest || imageRequest(original) !== imageRequest(image)) {
    try { await image.decode?.(); } catch { throw new Error(message); }
  }
  decodedImages.set(image, source);
}

export function mhVideoFrameTime(video: HTMLVideoElement, time: number, loop = video.loop) {
  const target = Math.max(0, time);
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const resolved = duration ? (loop ? target % duration : Math.min(target, duration)) : target;
  // Container timestamps are microsecond-scale; avoid modulo roundoff seeking
  // just before an exact encoded frame boundary (for example 2.9 % 1).
  const microsecond = Math.round(resolved * 1e6) / 1e6;
  const rounded = Math.abs(microsecond - resolved) < 1e-10 ? microsecond : resolved;
  return duration && loop && rounded >= duration ? 0 : duration && !loop ? Math.min(rounded, duration) : rounded;
}

export interface MhVideoFrameOptions extends MediaPreparationOptions {
  loop?: boolean;
  /** Skip writes when a preview frame was replaced while media was loading. */
  isCurrent?(): boolean;
  tolerance?: number;
  messages?: { load?: string; seek?: string; decode?: string };
  /** Internal texture identity included in a failure report. */
  inputId?: string;
}

/** Setting currentTime starts a seek; only seeked + decoded data complete it. */
export async function prepareMhVideoFrame(
  video: HTMLVideoElement,
  time: number | ((video: HTMLVideoElement) => number),
  options: MhVideoFrameOptions = {},
) {
  if (options.isCurrent && !options.isCurrent()) return video.currentTime;
  let targetTime = typeof time === "number" ? time : undefined;
  const failure = (stage: MhVideoFailureStage) => (reason: MhMediaFailureReason = "error", cause?: unknown) => videoFrameFailure(video, stage, {
    reason, cause, targetTime, timeoutMs: options.timeoutMs, inputId: options.inputId,
    message: options.messages?.[stage === "metadata" ? "load" : stage === "seek" ? "seek" : "decode"],
  });
  if (video.error) throw failure("metadata")();
  if (video.readyState < HTMLMediaElement.HAVE_METADATA)
    await waitForMediaEvent(video, "loadedmetadata", failure("metadata"), options.timeoutMs, undefined, options.signal);
  if (video.error) throw failure("metadata")();
  if (options.isCurrent && !options.isCurrent()) return video.currentTime;
  video.pause();
  const target = mhVideoFrameTime(video, typeof time === "function" ? time(video) : time, options.loop);
  targetTime = target;
  const atTarget = Math.abs(video.currentTime - target) <= Math.max(0, options.tolerance ?? 1e-6);
  if (!atTarget || video.seeking) {
    await waitForMediaEvent(video, "seeked", failure("seek"), options.timeoutMs,
      () => { if (!atTarget) video.currentTime = target; }, options.signal, () => !video.seeking);
  }
  if (video.error) throw failure("seek")();
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
    await waitForMediaEvent(video, ["loadeddata", "canplay", "seeked"], failure("decode"), options.timeoutMs,
      undefined, options.signal, () => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
  if (video.error) throw failure("decode")();
  return target;
}
