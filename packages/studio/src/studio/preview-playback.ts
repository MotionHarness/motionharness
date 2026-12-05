import type { DisplayedFrame } from './CompositionPreview.js';
import { nextPreviewFrameTime } from '@motionharness/core/composition-audio-player';
/** Automatic playback may replace only the frame whose work has completed.
 * Seeks coalesce behind active work; content edits invalidate obsolete pixels. */
export function previewMayAdvance(receipt: DisplayedFrame | undefined, target: Omit<DisplayedFrame, 'draft'>) {
  return Boolean(receipt && !receipt.draft && !receipt.nativeVideoPlaying && receipt.time === target.time &&
    receipt.buildId === target.buildId && receipt.generation === target.generation &&
    receipt.revision === target.revision);
}

/** One in-flight frame, with at most one interval of timing debt. No second clock. */
export function createPreviewCadence(fps: number, startedAt: number) {
  const interval = 1000 / fps;
  let deadline = startedAt + interval;
  let slowUntil = -Infinity;
  return {
    tick(now: number, readyAt: number | undefined, time: number, duration: number) {
      const late = (readyAt ?? now) > deadline + Math.max(4, interval / 4);
      if (late) slowUntil = now + 500;
      const slow = late || now < slowUntil;
      if (readyAt === undefined || now < deadline) return { slow, seconds: 0 };
      const next = nextPreviewFrameTime(time, duration, fps);
      deadline = Math.max(deadline, now - interval) + interval;
      return { slow, seconds: Math.max(0, next - time) };
    },
  };
}

/** Measure preparation only, excluding deliberate pacing waits. A slow frame
 * lowers the audio rate quickly; recovery is gradual to avoid pitch flutter. */
export function createPreviewRate(fps: number) {
  const interval = 1000 / fps;
  let rate = 1;
  return (preparationMs: number) => {
    const target = interval / Math.max(interval, preparationMs + 4);
    rate += (target - rate) * (target < rate ? .8 : .2);
    // Smooth the speed rather than the duration: a one-off multi-second frame
    // must not force seconds of unnecessary waiting after the scene gets cheap.
    if (rate > .995) rate = 1;
    return rate;
  };
}

export function nativeVideoExperimentEnabled() {
  return new URLSearchParams(window.location.search).get('mh-native-video') === '1';
}

export const framePlaybackPreference = 'mh.studio.frame-playback';
export function readFramePlaybackPreference() {
  try { return localStorage.getItem(framePlaybackPreference) === 'true'; } catch { return false; }
}
