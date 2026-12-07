import type { CompositionSchema } from '@motionharness/sdk';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';
export interface CompositionResetRequest {
  parameters?: readonly { instanceId: string; parameter: string }[];
  settings?: readonly (keyof CompositionSchema['settings'])[];
  timings?: readonly string[];
  expectedRevision: number;
}
export function resetCompositionDefaults(document: CompositionDocument, schema: CompositionSchema, request: CompositionResetRequest): CompositionDocument {
  return kernelEdit("reset", document, schema, request);
}
