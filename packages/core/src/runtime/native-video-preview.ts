import { mhVideoFrameTime, prepareMhVideoFrame, type MhVideoFrameOptions } from './media-frame.js';

interface NativePlayback {
  source: string;
  offset: number;
  projectTime: number;
  target: number;
  mismatchSince?: number;
  failed: boolean;
  pending?: AbortController;
  frameCallback?: number;
  presented?: number;
}

const nativePlayback = new WeakMap<HTMLVideoElement, NativePlayback>();

export function stopNativeVideoPreview(video: HTMLVideoElement) {
  const state = nativePlayback.get(video);
  if (!state) return;
  nativePlayback.delete(video);
  state.pending?.abort(new DOMException('Native preview stopped', 'AbortError'));
  if (state.frameCallback !== undefined) video.cancelVideoFrameCallback(state.frameCallback);
  video.pause();
}

function observeFrames(video: HTMLVideoElement, state: NativePlayback) {
  state.frameCallback = video.requestVideoFrameCallback((_now, frame) => {
    if (nativePlayback.get(video) !== state) return;
    state.presented = frame.mediaTime;
    observeFrames(video, state);
  });
}

/** Opt-in for a single muted 1× DOM video with no frame-dependent consumers. */
export async function preparePreviewVideo(video: HTMLVideoElement, time: number, projectTime: number | undefined, options: MhVideoFrameOptions) {
  const previous = nativePlayback.get(video);
  const eligible = projectTime !== undefined && !options.loop && video.muted
    && typeof video.requestVideoFrameCallback === 'function' && video.matches('video[data-mh-native-video="1x"]')
    && video.ownerDocument.querySelectorAll('video').length === 1 && !video.ownerDocument.querySelector('canvas');
  if (!eligible) {
    stopNativeVideoPreview(video);
    return prepareMhVideoFrame(video, time, options);
  }
  options.signal?.throwIfAborted();
  const target = mhVideoFrameTime(video, time, false);
  const source = video.src;
  const sameSource = previous?.source === source;
  const offset = target - projectTime;
  if (sameSource && (previous.failed || Math.abs(offset - previous.offset) > .002) || video.ended && target >= video.duration) {
    stopNativeVideoPreview(video);
    nativePlayback.set(video, {source, offset, projectTime, target, failed: true});
    return prepareMhVideoFrame(video, time, options);
  }

  if (sameSource && !video.paused && !video.seeking && projectTime >= previous.projectTime && target >= previous.target) {
    const now = performance.now();
    const drift = Math.abs(target - (previous.presented ?? video.currentTime));
    previous.mismatchSince = drift > .12 ? previous.mismatchSince ?? now : undefined;
    previous.projectTime = projectTime;
    previous.target = target;
    if (previous.mismatchSince === undefined || now - previous.mismatchSince < 120) return;
  }

  stopNativeVideoPreview(video);
  const pending = new AbortController();
  const signal = AbortSignal.any([pending.signal, ...(options.signal ? [options.signal] : [])]);
  const state: NativePlayback = {source, offset, projectTime, target, pending, failed: false};
  nativePlayback.set(video, state);
  try {
    await prepareMhVideoFrame(video, time, {...options, signal});
    signal.throwIfAborted();
    if (video.ended) { state.failed = true; return target; }
    observeFrames(video, state);
    try { await playWithDeadline(video, signal); }
    catch (error) {
      if (signal.aborted) throw error;
      stopNativeVideoPreview(video);
      state.failed = true;
      nativePlayback.set(video, state);
      return await prepareMhVideoFrame(video, time, options);
    }
    signal.throwIfAborted();
  } catch (error) {
    // A late rejection from an obsolete start must never pause its replacement.
    if (nativePlayback.get(video) === state) stopNativeVideoPreview(video);
    throw error;
  } finally {
    state.pending = undefined;
  }
}

async function playWithDeadline(video: HTMLVideoElement, signal: AbortSignal) {
  const budget = new AbortController();
  const timeout = setTimeout(() => budget.abort(new DOMException('Native video did not start', 'TimeoutError')), 500);
  const combined = AbortSignal.any([signal, budget.signal]);
  let cancel = () => {};
  try {
    combined.throwIfAborted();
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(combined.reason);
      combined.addEventListener('abort', cancel, {once:true});
    });
    await Promise.race([video.play(), cancelled]);
  } finally {
    clearTimeout(timeout);
    combined.removeEventListener('abort', cancel);
  }
}
