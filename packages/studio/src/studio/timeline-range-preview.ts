import type { CompositionSchema } from '@motionharness/sdk';
import { compositionInstanceOwners, isComputedParameter, type CompositionDocument, type InstanceTimeRange } from '@motionharness/core/composition';

/** A gesture-local display snapshot. Editing and monitor rendering still use
 * the real draft document; nothing here changes authored times or samples. */
export interface TimelineRangeMove {
  document: CompositionDocument;
  schema: CompositionSchema;
  instances: ReadonlySet<string>;
  delta: number;
  originalRanges: ReadonlyMap<string, InstanceTimeRange>;
  ranges: ReadonlyMap<string, InstanceTimeRange>;
  waveforms: ReadonlySet<string>;
}

/** Decide once at pointer-down. Mapped clocks keep the existing projection
 * path, including mappings inside the moved subtree. */
export function prepareTimelineRangeMove(document: CompositionDocument, schema: CompositionSchema, id: string,
  originalRanges: ReadonlyMap<string, InstanceTimeRange>): ((delta: number) => TimelineRangeMove) | undefined {
  if (originalRanges.get(id)?.origin == null) return;
  const owners = compositionInstanceOwners(document, schema), children = new Map<string, string[]>();
  for (const [child, owner] of owners) {
    const siblings = children.get(owner) ?? [];
    siblings.push(child); children.set(owner, siblings);
  }
  const instances = new Set<string>();
  const visit = (child: string) => { instances.add(child); children.get(child)?.forEach(visit); };
  visit(id);
  if ([...instances].some(child => document.instances[child].timeRemap)) return;
  const waveforms = new Set([...instances].filter(child => {
    const instance = document.instances[child], binding = schema.components[instance.componentId].audio;
    if (!binding) return false;
    const media = instance.linkedVideo ? document.instances[owners.get(child)!] : instance;
    const mediaBinding = instance.linkedVideo ? schema.components[media.componentId].video! : binding;
    return !Object.values(binding).some(field => field && isComputedParameter(instance, schema, field)) &&
      !Object.values(mediaBinding).some(field => field && isComputedParameter(media, schema, field));
  }));
  return delta => {
    const ranges = new Map(originalRanges);
    // Keep the same contents and offsets. Reclip against the current parent,
    // so dragging across a parent/project boundary can reveal hidden content.
    for (const child of instances) {
      const before = originalRanges.get(child)!, owner = ranges.get(owners.get(child)!);
      if (document.instances[child].linkedVideo && owner) {
        ranges.set(child, { ...owner, editable: false });
      } else {
        const start = before.start + delta, end = before.end + delta;
        ranges.set(child, { ...before, start, end, origin: before.origin! + delta,
          ownerOrigin: child === id ? before.ownerOrigin : before.ownerOrigin! + delta,
          visibleStart: Math.max(start, owner?.visibleStart ?? 0),
          visibleEnd: Math.min(end, owner?.visibleEnd ?? document.settings.duration) });
      }
    }
    return { document, schema, instances, delta, originalRanges, ranges, waveforms };
  };
}

/** Reuse a waveform only while its sampled window translates unchanged.
 * Newly revealed audio and computed author parameters use the normal reader. */
export function timelineWaveformShift(move: TimelineRangeMove, id: string): number | undefined {
  if (!move.instances.has(id)) return 0;
  if (!move.waveforms.has(id)) return;
  const before = move.originalRanges.get(id)!, after = move.ranges.get(id)!;
  if (Math.abs(before.visibleStart + move.delta - after.visibleStart) < 1e-9 &&
      Math.abs(before.visibleEnd + move.delta - after.visibleEnd) < 1e-9) return move.delta;
}
