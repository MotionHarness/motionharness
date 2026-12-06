import type { CompositionSchema, InstanceReference } from '@motionharness/sdk';
import { compositionTimeRanges, type CompositionDocument } from '@motionharness/core/composition';
import { animationDocument } from './animation-document.js';

type Ranges = ReturnType<typeof compositionTimeRanges>;
const snapshots = new WeakMap<CompositionDocument, WeakMap<CompositionSchema, { revision: number; ranges: Ranges }>>();
const latest = new WeakMap<CompositionSchema, { signature: string; ranges: Ranges }>();

/** Only the host's declared containment and clocks are read by time ranges.
 * Author JavaScript and parameter animation are not evaluated here. Schema
 * replacement always invalidates; commands still use the complete document. */
export function studioTimeRanges(document: CompositionDocument, schema: CompositionSchema): Ranges {
  document = animationDocument(document, schema);
  let schemas = snapshots.get(document);
  if (!schemas) { schemas = new WeakMap(); snapshots.set(document, schemas); }
  const hit = schemas.get(schema);
  if (hit?.revision === document.revision) return hit.ranges;
  const instances = Object.entries(document.instances).map(([id, instance]) => {
    const references = Object.entries(schema.components[instance.componentId].parameters).flatMap(([name, field]) => {
      if (field.kind === 'component') return [[name, (instance.values[name] as InstanceReference).$instance]];
      if (field.kind === 'component-list') return [[name, ...(instance.values[name] as InstanceReference[]).map(reference => reference.$instance)]];
      return [];
    });
    return [id, instance.componentId, instance.timing, instance.timeRemap, instance.linkedVideo, instance.sounds, instance.elements, references];
  });
  const signature = JSON.stringify([document.rootInstanceId, document.cameraInstanceId, document.settings.duration, instances]);
  const previous = latest.get(schema);
  const ranges = previous?.signature === signature ? previous.ranges : compositionTimeRanges(document, schema);
  latest.set(schema, { signature, ranges });
  schemas.set(schema, { revision: document.revision, ranges });
  return ranges;
}
