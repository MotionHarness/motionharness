import type { KeyframeReference } from '@motionharness/core/composition-keyframes';
import type { InstanceTimeRange } from '@motionharness/core/composition';
import { sameKeyframe, type DisplayKeyframe } from './keyframe-index.js';

export function keyframeSnapTargets(keys: readonly DisplayKeyframe[], selected: readonly KeyframeReference[], ranges: Iterable<InstanceTimeRange>, playhead: number, duration: number): number[] {
  return [playhead, 0, duration,
    ...keys.filter(key => !selected.some(ref => sameKeyframe(ref, key))).flatMap(key => [key.time, key.occurrenceEnd ?? key.time]),
    ...Array.from(ranges).flatMap(range => range.intervals?.flatMap(interval => [interval.start, interval.end]) ?? [range.start, range.end]),
  ];
}

/** Snap the whole selection by one delta; never change the spacing between keys. */
export function snapKeyframeDelta(requested: number, times: readonly number[], targets: readonly number[], pixelsPerSecond: number, duration: number, options: { bypass?: boolean; frames?: number } = {}): number {
  const min = -Math.min(...times), max = duration - Math.max(...times);
  let delta = Math.max(min, Math.min(max, requested));
  if (options.bypass || delta === 0) return delta;
  let distance = 6 / pixelsPerSecond, snapped: number | undefined;
  for (const time of times) for (const target of targets) {
    const candidate = target - time, gap = Math.abs(candidate - delta);
    if (candidate >= min && candidate <= max && gap <= distance) { distance = gap; snapped = candidate; }
  }
  if (snapped !== undefined) return snapped;
  if (options.frames) delta = Math.round((times[0] + delta) * options.frames) / options.frames - times[0];
  return Math.max(min, Math.min(max, delta));
}

export function navigationKeyframes(keys: readonly DisplayKeyframe[], selected: readonly Pick<KeyframeReference, 'instanceId' | 'channel' | 'parameter' | 'effectId' | 'name'>[], instances: readonly string[], duration: number): DisplayKeyframe[] {
  if (!selected.length && !instances.length) return [];
  const trackId = (key: Pick<KeyframeReference, 'instanceId' | 'channel' | 'parameter' | 'effectId' | 'name'>) => JSON.stringify([key.instanceId, key.channel ?? 'parameter', key.parameter, key.effectId, key.name]);
  const tracks = new Set(selected.map(trackId));
  return keys.filter(key => key.time >= 0 && key.time <= duration && (tracks.size ? tracks.has(trackId(key)) : instances.includes(key.instanceId))).sort((a, b) => a.time - b.time);
}

export function preservesKeyframeSelection(target: Element): boolean {
  if (target.closest('[data-timeline-position],.studio-timeline-scrollbar')) return false;
  return Boolean(target.closest('[data-keyframe-interaction],.studio-timeline-key,[data-graph-key],[data-graph-handle]'));
}
