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
export function generateCompositionSequence(document: CompositionDocument, schema: CompositionSchema, request: SequenceGenerationRequest): CompositionDocument {
  return kernelEdit("sequence", document, schema, request);
}
