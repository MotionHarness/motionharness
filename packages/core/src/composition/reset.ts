import type { CompositionSchema } from '@motionharness/sdk';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';
export interface CompositionResetRequest {
  parameters?: readonly { instanceId: string; parameter: string }[];
  settings?: readonly (keyof CompositionSchema['settings'])[];
  timings?: readonly string[];
  expectedRevision: number;
}
/** Explicitly restore selected current source defaults, including default keys.
 * No historical/default change is applied unless this operation is requested. */
export function resetCompositionDefaults(document: CompositionDocument, schema: CompositionSchema, request: CompositionResetRequest): CompositionDocument {
  return kernelEdit("reset", document, schema, request);
}
