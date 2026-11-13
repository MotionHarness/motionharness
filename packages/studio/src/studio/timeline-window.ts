import type { TimelineRow } from './timeline-rows.js';
import type { TimelineGeometry } from '../components/timeline/TimelineRanges.js';

function lowerBound<T>(items: readonly T[], value: number, at: (item: T) => number, exclusive = false) {
  let left = 0, right = items.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (at(items[mid]) < value || exclusive && at(items[mid]) === value) left = mid + 1;
    else right = mid;
  }
  return left;
}

/** Rows store markers sorted by project time. Query the visible span directly,
 * including dragged keys which can enter it from outside the original span. */
export function visibleTimelineKeys(markers: TimelineRow['markers'], view: TimelineGeometry,
  ghost?: { ids: readonly string[]; delta: number }) {
  const from = view.scroll / view.pixelsPerSecond, to = (view.scroll + view.width) / view.pixelsPerSecond;
  const slice = (start: number, end: number) => {
    const slack=Number.EPSILON*Math.max(1,Math.abs(start),Math.abs(end))*4;
    return markers.slice(lowerBound(markers, start-slack, marker => marker.time), lowerBound(markers, end+slack, marker => marker.time, true));
  };
  const visible = slice(from, to);
  if (!ghost?.delta) return visible;
  const dragged = new Set(ghost.ids);
  return [...new Set([...visible, ...slice(from - ghost.delta, to - ghost.delta)
    .filter(marker => dragged.has(marker.members[0].keyframeId))])];
}

/** Prefix maxima preserve long ranges crossing the viewport's left edge. */
export function timelineIntervalIndex<T extends { start: number; end: number }>(items: readonly T[]) {
  const sorted = [...items].sort((a, b) => a.start - b.start), ends: number[] = [];
  let maximum = -Infinity;
  for (const item of sorted) { maximum = Math.max(maximum, item.end); ends.push(maximum); }
  return (from: number, to: number) => {
    const slack=Number.EPSILON*Math.max(1,Math.abs(from),Math.abs(to))*4;
    return sorted.slice(lowerBound(ends, from-slack, value => value), lowerBound(sorted, to+slack, item => item.start, true))
      .filter(item => item.end >= from-slack);
  };
}
