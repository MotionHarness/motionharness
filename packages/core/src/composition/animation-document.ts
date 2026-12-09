import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';

const snapshots = new WeakMap<CompositionDocument, { revision: number; schema: CompositionSchema; document: CompositionDocument }>();
const latest = new WeakMap<CompositionSchema, { signature: string; document: CompositionDocument }>();

export function animationDocument(document: CompositionDocument, schema: CompositionSchema): CompositionDocument {
  if(!document.instances||!document.settings)return document;
  const hit = snapshots.get(document);
  if (hit?.revision === document.revision && hit.schema === schema) return hit.document;
  const { revision, timeMarkers, markerTypes, recordMarkerHistory, markerHistory, ...content } = document;
  const signature = JSON.stringify({ ...content, version: content.version === 2 ? 1 : content.version }), previous = latest.get(schema);
  const result = previous?.signature === signature ? previous.document : document;
  latest.set(schema, { signature, document: result });
  snapshots.set(document, { revision, schema, document: result });
  return result;
}
