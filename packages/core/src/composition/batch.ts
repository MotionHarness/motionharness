import {editCompositionElements} from './document.js';
import {editCompositionMarkers} from './markers.js';
import type { CompositionSchema } from '@motionharness/sdk';
import { editCompositionAssetLibrary } from "./asset-library.js";
import { editCompositionCamera } from "./camera.js";
import { editCompositionKeyframe,editCompositionLayerOrder,editCompositionList,editCompositionLoop,editCompositionParameter,editCompositionSettings,editCompositionTiming,editCompositionVisibility,removeCompositionKeyframe,renameComposition,renameCompositionInstance,setCompositionKeyframe,type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';
import {retimeCompositionTime,stretchCompositionTime,editCompositionAudio, editCompositionTimeRemap } from './document.js';
import { editCompositionEffects } from "./effects.js";
import { editCompositionGeometry } from "./geometry.js";
import { editCompositionKeyframeSelection } from "./keyframe-selection.js";
import { resetCompositionDefaults } from './reset.js';
import { generateCompositionSequence } from './sequence.js';
import { staggerCompositionInstances } from './stagger.js';
import { importCompositionTable } from './table.js';
export { parseDelimitedTable } from './table.js';
export const compositionMutations = Object.freeze({
  'time-remap': editCompositionTimeRemap,
  'time-remap/stretch': stretchCompositionTime,
  'time-remap/retime': retimeCompositionTime,
  audio:editCompositionAudio,
  elements:editCompositionElements,
  markers:editCompositionMarkers,
  'instances/delete':deleteCompositionInstances,
  rename: renameComposition,
  'instance/rename': renameCompositionInstance,
  visibility: editCompositionVisibility,
  "layer-order": editCompositionLayerOrder,
  camera:editCompositionCamera,
  stagger: staggerCompositionInstances,
  table: importCompositionTable,
  sequence: generateCompositionSequence,
  reset: resetCompositionDefaults,
  effects: editCompositionEffects,
  geometry: editCompositionGeometry,
  library: editCompositionAssetLibrary,
  edit: editCompositionParameter,
  "keyframes/selection": editCompositionKeyframeSelection,
  'keyframe/loop': editCompositionLoop,
  'keyframe/set': setCompositionKeyframe,
  'keyframe/remove': removeCompositionKeyframe,
  'keyframe/edit': editCompositionKeyframe,
  timing: editCompositionTiming,
  settings: editCompositionSettings,
  list: editCompositionList,
});
type MutationMap = typeof compositionMutations;
// Distribute over discriminated requests so scale keeps required anchor/factor
// while move retains delta, rather than collapsing to only their shared fields.
type WithoutRevision<T> = T extends unknown ? Omit<T, 'expectedRevision'> : never;
export type CompositionOperation = { [K in keyof MutationMap]: { type: K } & WithoutRevision<Parameters<MutationMap[K]>[2]> }[keyof MutationMap];
/** The shared kernel decides between immediate removal and a pending source edit. */
export function deleteCompositionInstances(document:CompositionDocument,schema:CompositionSchema,request:{expectedRevision:number;instanceIds:readonly string[]}):CompositionDocument {
  return kernelEdit('instances/delete',document,schema,request);
}
/** No persistence or author callback occurs here. The host validates the complete
 * candidate through Runtime, then publishes it once under the same write lock. */
export function applyCompositionBatch(document: CompositionDocument, schema: CompositionSchema, request: {
  expectedRevision: number; operations: readonly CompositionOperation[];
}): CompositionDocument {
  return kernelEdit("batch", document, schema, request);
}
