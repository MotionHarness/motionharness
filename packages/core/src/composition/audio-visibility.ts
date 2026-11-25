import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';
import { compositionInstanceOwners } from './instance-tree.js';

/** Saved visibility applies to the complete owned subtree, including sounds. */
export function visibleAudioInstanceIds(document: CompositionDocument, schema: CompositionSchema, owners = compositionInstanceOwners(document, schema)): string[] {
  return Object.entries(document.instances).filter(([id, instance]) => {
    if (!schema.components[instance.componentId].audio) return false;
    for (let at: string | undefined = id; at; at = owners.get(at)) if (document.instances[at].visible === false) return false;
    return true;
  }).map(([id]) => id);
}

/** Does not initialize the mixer, device or edit kernel. */
export function hasCompositionAudio(document: CompositionDocument, schema: CompositionSchema): boolean {
  return visibleAudioInstanceIds(document, schema).length > 0;
}
