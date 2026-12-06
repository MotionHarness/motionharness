export interface VideoTimeOptions {
  startFrom?: number;
  playbackRate?: number;
  /** Absolute source-media seconds. When present, overrides time/rate/offset. */
  holdAt?: number;
}
/** Evaluate source time from local MotionHarness seconds, with no accumulated playback.
 * Source duration clamping/looping remains the media preparation layer's job. */
export function resolveVideoTime(time: number, options: VideoTimeOptions = {}): number {
  const { startFrom = 0, playbackRate = 1, holdAt } = options;
  if (![time,startFrom,playbackRate].every(Number.isFinite) || holdAt !== undefined && (!Number.isFinite(holdAt) || holdAt < 0)) throw new Error('Video timing requires finite seconds/rate and a nonnegative hold time');
  const result = holdAt ?? (startFrom + time * playbackRate);
  if (!Number.isFinite(result)) throw new Error('Video time exceeds numerical range');
  return Math.max(0,result);
}
