import type { CompositionSchema } from '@motionharness/sdk';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';

/** Set ordered instance starts in their containing group's local seconds.
 * Duration, keyframes and stable identities remain unchanged. */
export function staggerCompositionInstances(document: CompositionDocument, schema: CompositionSchema, request: {
  instanceIds: readonly string[]; start: number; step: number; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("stagger", document, schema, request);
}
