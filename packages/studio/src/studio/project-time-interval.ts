import type {ProjectTimeInterval} from '@motionharness/core/composition';

/** Tolerance applies only to closed edges; an excluded endpoint stays excluded. */
export function containsProjectTime(range:ProjectTimeInterval,time:number,tolerance=0):boolean {
  return time >= range.start-tolerance && time <= range.end+tolerance
    && (range.startInclusive !== false || time > range.start)
    && (range.endInclusive !== false || time < range.end);
}

export function representativeTime(range:ProjectTimeInterval):number {
  return range.startInclusive === false ? (range.start+range.end)/2 : range.start;
}
