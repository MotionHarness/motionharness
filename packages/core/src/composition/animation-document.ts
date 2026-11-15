import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';

const snapshots = new WeakMap<CompositionDocument, { revision: number; schema: CompositionSchema; document: CompositionDocument }>();
const latest = new WeakMap<CompositionSchema, { signature: string; document: CompositionDocument }>();

/** Read-only animation indexes do not depend on annotation edits. Commands must
 * always use the original document and its current revision. Other fields,
 * including drafts, timing, names, assets and settings, remain dependencies. */
export function animationDocument(document: CompositionDocument, schema: CompositionSchema): CompositionDocument {
  if(!document.instances||!document.settings)return document;
  const hit = snapshots.get(document);
  if (hit?.revision === document.revision && hit.schema === schema) return hit.document;
  const { revision, timeMarkers, markerTypes, ...content } = document;
  // Version 2 adds annotations to version 1 without changing animation data.
  const signature = JSON.stringify({ ...content, version: content.version === 2 ? 1 : content.version }), previous = latest.get(schema);
  const result = previous?.signature === signature ? previous.document : document;
  latest.set(schema, { signature, document: result });
  snapshots.set(document, { revision, schema, document: result });
  return result;
}
