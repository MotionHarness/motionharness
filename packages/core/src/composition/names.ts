import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';
import { kernelCall } from './edit-kernel.js';

/** Read the same identity-stable names used by the native editing kernel. */
export function compositionInstanceNames(document: CompositionDocument, schema: CompositionSchema): Map<string, string> {
  return new Map(Object.entries(kernelCall<Record<string, string>>({ operation: 'names', document, schema })));
}
