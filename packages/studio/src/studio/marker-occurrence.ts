import type { ListedTimeMarker } from '@motionharness/core/composition-markers';
import type { MarkerTarget } from '@motionharness/sdk';
import { containsProjectTime } from './project-time-interval.js';

export type MarkerEditorTarget = { candidateTarget?: MarkerTarget; id?: string; view?: 'settings' | 'manager'; anchor?: DOMRect; anchorElement?: HTMLElement; pinned?: boolean; focusNotes?: boolean };

/** Select the actual occurrence rather than jumping to an earlier source repeat. */
export function markerTimeAt(marker: ListedTimeMarker, time: number): number | undefined {
  if (marker.occurrences.some(hit => containsProjectTime(hit, time))) return time;
  return marker.occurrences.filter(hit => hit.start === hit.end && Math.abs(hit.start - time) <= 1e-7)
    .sort((a, b) => Math.abs(a.start - time) - Math.abs(b.start - time))[0]?.start;
}
