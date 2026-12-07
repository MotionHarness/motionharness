import type { CompositionSchema } from '@motionharness/sdk';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';

export function staggerCompositionInstances(document: CompositionDocument, schema: CompositionSchema, request: {
  instanceIds: readonly string[]; start: number; step: number; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("stagger", document, schema, request);
}
