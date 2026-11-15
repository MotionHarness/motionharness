import type { CompositionSchema } from '@motionharness/sdk';
import { type SequenceTiming } from '@motionharness/sdk/sequence';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';
export interface SequenceGenerationRequest {
  instanceId: string; parameter: string; progress: string; itemProgress: string;
  timing: SequenceTiming;
  modeParameter?: string;
  start: number; end: number; sampleRate?: number;
  expectedRevision: number;
}
/** Generate only missing per-instance tracks. Sample the current global driver
 * at explicit project seconds; existing tracks, identities and timing survive. */
export function generateCompositionSequence(document: CompositionDocument, schema: CompositionSchema, request: SequenceGenerationRequest): CompositionDocument {
  return kernelEdit("sequence", document, schema, request);
}
