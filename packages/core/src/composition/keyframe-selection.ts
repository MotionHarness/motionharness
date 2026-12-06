import type { AnimationLoop, CompositionSchema, CopiedKeyframe, EditableValue, ParameterEasing,TimeRemapCurveSlice } from '@motionharness/sdk';
export type { CopiedKeyframe } from '@motionharness/sdk';
import { measureMetric } from '../performance.js';
import type { CompositionDocument, ProjectTimeInterval } from './document.js';
import { kernelCall, kernelEdit } from './edit-kernel.js';
declare const __MH_PERF__: boolean;
export type KeyframeChannel = {channel?:'parameter';parameter:string;effectId?:string;name?:string}|{channel:'time-remap';parameter?:never;effectId?:never;name?:never};
export type KeyframeReference = KeyframeChannel & {instanceId:string;keyframeId:string;occurrenceTime?:number};
export interface KeyframeSelection { keys: readonly KeyframeReference[] }
export type ListedKeyframe = KeyframeReference & { localTime: number; time: number|null; occurrences?:ProjectTimeInterval[]; value: EditableValue; easing: ParameterEasing; loop?: AnimationLoop;curveSlice?:TimeRemapCurveSlice }
export interface CompositionKeyframeListing { keys: ListedKeyframe[] }
export function resolveCompositionKeyframeSelection(document: CompositionDocument, selection: KeyframeSelection, schema: CompositionSchema): KeyframeReference[] {
  return kernelCall({ operation: 'selection', document, schema, request: selection });
}
export function editCompositionKeyframeSelection(document: CompositionDocument, schema: CompositionSchema, request: { expectedRevision: number; time?: number; timeSpace?:'project'|'local' } & (
  { operation: 'paste'; keyframes: readonly CopiedKeyframe[]; time: number; keys?:never } |
  (KeyframeSelection & (
    { operation: 'scale'; anchor: number; factor: number; scaleLoopRanges?: boolean } |
    { operation: 'move' | 'copy' | 'easing' | 'remove'; delta?: number; easing?: ParameterEasing }
  ))
)): CompositionDocument {
  return kernelEdit('keyframes/selection', document, schema, request);
}
export function listCompositionKeyframes(document: CompositionDocument, schema: CompositionSchema): ListedKeyframe[] {
  return listCompositionKeyframeData(document, schema).keys;
}
/** One validated kernel response contains keys. Callers own the
 * result; immutable Studio snapshots may retain it in their derived index. */
export function listCompositionKeyframeData(document: CompositionDocument, schema: CompositionSchema): CompositionKeyframeListing {
  const list = () => kernelCall<CompositionKeyframeListing>({ operation: 'keyframes', document, schema });
  return typeof __MH_PERF__ !== 'undefined' && __MH_PERF__ ? measureMetric('studio.keyframe-list', list) : list();
}

/** Apply with transient occurrence targets from the same kernel transaction. */
export function editCompositionWithReceipt(document:CompositionDocument,schema:CompositionSchema,command:string,request:Record<string,unknown>):{document:CompositionDocument;keyframeOccurrences:KeyframeReference[]} {
  return kernelCall({operation:'mutateWithReceipt',document,schema,command,request});
}
