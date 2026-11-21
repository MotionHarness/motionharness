import { randomUuid } from '../browser-crypto.js';
import type {TimeMarker} from './markers.js';
import type { KeyframeChannel } from './keyframe-selection.js';
import type { AnimationLoop,CompositionSchema,EditableValue,InstanceReference,InstanceTiming,ParameterEasing,TransformValue } from "@motionharness/sdk";
import { type EffectInstance } from "@motionharness/sdk/effects";
import { GEOMETRY_AXES,type GeometryValue } from "@motionharness/sdk/geometry";
import { mapAnimationTime } from "@motionharness/sdk/loop";
import { type AssetLibrary } from "./asset-library.js";
import { kernelCall,kernelEdit,kernelValidate } from './edit-kernel.js';
import { evaluateEffectStack } from "./effects.js";
import { evaluateKeyframes } from "./keyframes.js";
import { evaluateTimeRemap, type TimeRemap, type TimeRemapCurveSlice, type TimeRemapRetimeAction } from '@motionharness/sdk';
export type {TimeRemapRetimeAction} from '@motionharness/sdk';
export { compositionInstanceNames } from './names.js';
export { changeCompositionTimeRange,compositionTimeRanges,type InstanceTimeRange } from './timing.js';

import { TRANSFORM_AXES } from "@motionharness/sdk/values";

export type ParameterValue = EditableValue | InstanceReference | InstanceReference[];
export interface CompositionInstance {
  componentId: string;
  /** Saved layer name, independent of list position and rendered content. */
  name?: string;
  /** Scene and export visibility. Absent means visible; not an animation track. */
  visible?: boolean;
  drivers?: Record<string, "keyframes" | "static">;
  values: Record<string, ParameterValue>;
  tracks: Record<string, { keyframes: ParameterKeyframe[]; loop?: AnimationLoop }>;
  timing: InstanceTiming;
  timeRemap?: TimeRemap;
  /** Nonvisual child instances attached without author JSX changes. */
  sounds?:InstanceReference[];
  /** Host-rendered visual content. Only the composition root accepts these. */
  elements?:InstanceReference[];
  linkedVideo?:true;
  fadeWindow?:{start:number;end?:number};
}
export interface ParameterKeyframe { id: string; time: number; value: EditableValue; easing: ParameterEasing; }
export interface CompositionDocument {
  timeMarkers?:Record<string,TimeMarker>;
  /** Project-wide color to marker type names. */
  markerTypes?:Record<string,string>;
  /** User-facing project name; independent of source identities. */
  title?: string;
  cameraInstanceId?:string;
  /** Front-to-back instance display order; ownership and transforms stay in values. */
  layerOrder?: string[];
  assetLibrary?: AssetLibrary;
  version: 1 | 2 | 3 | 4;
  compositionId: string;
  rootInstanceId: string;
  revision: number;
  settings: CompositionSchema["settings"];
  instances: Record<string, CompositionInstance>;
}
export function isComputedParameter(instance: CompositionInstance, schema: CompositionSchema, parameter: string): boolean {
  return Object.values(schema.components[instance.componentId].outputs ?? {}).some(output=>output.parameter===parameter) && !Object.hasOwn(instance.drivers ?? {},parameter);
}
export function createCompositionDocument(schema: CompositionSchema, allocateId: () => string = randomUuid, rootProps: Record<string, unknown> = {}): CompositionDocument {
  return kernelCall<CompositionDocument>({operation:'create',schema,initial:rootProps},allocateId);
}
export function validateCompositionDocument(document: CompositionDocument, schema: CompositionSchema): void {
  kernelValidate(document,schema);
}
export function editCompositionParameter(document: CompositionDocument, schema: CompositionSchema, edit: {
  instanceId: string; parameter: string; value: unknown; expectedRevision: number; time?: number;
}): CompositionDocument {
  return kernelEdit("edit", document, schema, edit);
}

export function instanceLocalTime(document: CompositionDocument, schema: CompositionSchema, instanceId: string, projectTime: number): number {
  if (!Number.isFinite(projectTime)) throw new Error("Project time must be finite");
  function visit(id: string, parentTime: number): number | undefined {
    const instance = document.instances[id], time = evaluateTimeRemap(parentTime - instance.timing.start + (instance.timing.offset ?? 0), instance.timeRemap);
    if (id === instanceId) return time;
    for(const reference of attachedInstanceReferences(instance)){const found=visit(reference.$instance,time);if(found!==undefined)return found;}
    for (const [name, parameter] of Object.entries(schema.components[instance.componentId].parameters)) {
      const references = parameter.kind === "component" ? [instance.values[name] as InstanceReference] : parameter.kind === "component-list" ? instance.values[name] as InstanceReference[] : [];
      for (const reference of references) {
        const found = visit(reference.$instance, time);
        if (found !== undefined) return found;
      }
    }
  }
  if(instanceId===document.cameraInstanceId)return evaluateTimeRemap(projectTime,document.instances[instanceId].timeRemap);
  const result = visit(document.rootInstanceId, projectTime);
  if (result === undefined) throw new Error(`Unknown instance: ${instanceId}`);
  return result;
}
/** Read only one base numeric track; computed dependencies are resolved by Core. */
export function evaluateInstanceNumber(instance: CompositionInstance, schema: CompositionSchema, parameter: string, localTime: number): number {
  const fields = schema.components[instance.componentId].parameters;
  if (!Number.isFinite(localTime) || !Object.hasOwn(fields, parameter) || fields[parameter].kind !== 'number') throw new Error(`Cannot sample numeric parameter: ${parameter}`);
  const track = instance.tracks[parameter];
  return track ? evaluateKeyframes(track.keyframes.map(frame => ({ ...frame, value: frame.value as number })), mapAnimationTime(localTime, track.loop)) as number : instance.values[parameter] as number;
}
export function evaluateInstanceValues(instance: CompositionInstance, schema: CompositionSchema, localTime: number): Record<string, ParameterValue> {
  const values = structuredClone(instance.values);
  for(const [name,parameter] of Object.entries(schema.components[instance.componentId].parameters))if(parameter.kind==="effects")values[name]=evaluateEffectStack(instance.values[name] as EffectInstance[],localTime);
  for (const [name, track] of Object.entries(instance.tracks)) {
    const kind = schema.components[instance.componentId].parameters[name].kind;
    const time = mapAnimationTime(localTime, track.loop);
    values[name] = kind === "geometry"
      ? { ...(instance.values[name] as GeometryValue), ...Object.fromEntries(GEOMETRY_AXES.map(axis => [axis,evaluateKeyframes(track.keyframes.map(frame=>({...frame,value:(frame.value as GeometryValue)[axis]})),time)])) }
      : kind === "transform"
      ? Object.fromEntries(TRANSFORM_AXES.map(axis => [axis, evaluateKeyframes(track.keyframes.map(frame => ({ ...frame, value: (frame.value as TransformValue)[axis] })), time)])) as unknown as TransformValue
      : kind === "number" ? evaluateInstanceNumber(instance, schema, name, localTime)
      : kind === "color"
      ? evaluateKeyframes(track.keyframes.map(frame => ({ ...frame, value: frame.value as string | number | boolean })), time) as ParameterValue
      : structuredClone((track.keyframes.findLast(frame => frame.time <= time) ?? track.keyframes[0]).value);
  }
  return values;
}
export function setCompositionKeyframe(document: CompositionDocument, schema: CompositionSchema, request: KeyframeChannel & {
  instanceId: string; timeSpace?:'project'|'local'; time: number; value?: unknown; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("keyframe/set", document, schema, request);
}
export function removeCompositionKeyframe(document: CompositionDocument, schema: CompositionSchema, request: KeyframeChannel & {
  instanceId: string; timeSpace?:'project'|'local'; keyframeId: string; time: number; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("keyframe/remove", document, schema, request);
}

export function editCompositionKeyframe(document: CompositionDocument, schema: CompositionSchema, request: KeyframeChannel & {
  instanceId: string; timeSpace?:'project'|'local'; keyframeId: string; time?: number; easing?: ParameterEasing; value?: EditableValue; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("keyframe/edit", document, schema, request);
}

export function editCompositionTiming(document: CompositionDocument, schema: CompositionSchema, request: {
  instanceId: string; expectedRevision: number;
} & ({timing:InstanceTiming;time?:never;edge?:never;timeSpace?:never}|{timing?:never;time:number;edge:'start'|'end';timeSpace:'project'|'parent'})): CompositionDocument {
  return kernelEdit("timing", document, schema, request);
}
export function editCompositionTimeRemap(document: CompositionDocument, schema: CompositionSchema, request: {
  timeSpace?:'local';
  instanceId: string; remap: { keyframes: readonly { id?: string; time: number; value: number; easing?: ParameterEasing; curveSlice?:TimeRemapCurveSlice }[] } | null; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit('time-remap', document, schema, request);
}
export function stretchCompositionTime(document:CompositionDocument,schema:CompositionSchema,request:{instanceId:string;factor:number;expectedRevision:number}):CompositionDocument {
  return kernelEdit('time-remap/stretch',document,schema,request);
}
export function retimeCompositionTime(document:CompositionDocument,schema:CompositionSchema,request:TimeRemapRetimeAction&{instanceId:string;expectedRevision:number}):CompositionDocument{
  return kernelEdit('time-remap/retime',document,schema,request);
}
export function compositionTimeEditCapability(document:CompositionDocument,schema:CompositionSchema,instanceId:string):{editable:boolean;readOnlyReason?:string}{
  return kernelCall({operation:'timeEditCapability',document,schema,instanceId});
}
export interface AudioReparentCapabilities {reason:null|'video-binding'|'source-owned';destinations:Record<string,{allowed:boolean;reason:null|'video-binding'|'source-owned'|'time-relation'}>}
/** Same project-time preflight used by the audio reparent command. */
export function compositionAudioReparentCapabilities(document:CompositionDocument,schema:CompositionSchema,instanceId:string):AudioReparentCapabilities {
  return kernelCall({operation:'audioReparentCapabilities',document,schema,instanceId});
}
export interface RetimePoint {keyId?:string;inputTime:number;contentTime:number;occurrences:ProjectTimeInterval[];boundary:boolean;movable:boolean;removable:boolean}
export interface RetimeSegment {startKeyId?:string;endKeyId?:string;inputStart:number;inputEnd:number;contentStart:number;contentEnd:number;projectDuration:number;percent:number;constant:boolean;easing:ParameterEasing;curveSlice?:TimeRemapCurveSlice;occurrences:ProjectTimeInterval[];editable:boolean;readOnlyReason?:string}
export interface RetimeModel {points:RetimePoint[];segments:RetimeSegment[];ranges:ProjectTimeInterval[];readOnlyReason?:string}
export function compositionRetimeModel(document:CompositionDocument,schema:CompositionSchema,instanceId:string):RetimeModel{
  return kernelCall({operation:'retimeModel',document,schema,instanceId});
}
export interface ProjectTimeInterval { start: number; end: number; startInclusive?:boolean; endInclusive?:boolean }
export function instanceTimeInputRange(document:CompositionDocument,schema:CompositionSchema,instanceId:string):ProjectTimeInterval|null {
  return kernelCall({operation:'timeRemapInputRange',document,schema,instanceId});
}
/** A source instant may have several occurrences or a held interval. */
export function projectTimeIntervals(document: CompositionDocument, schema: CompositionSchema, instanceId: string, start: number, end = start, inputSpace = false, includeInactive=false): ProjectTimeInterval[] {
  return kernelCall({ operation: 'projectTimeIntervals', document, schema, instanceId, start, end, inputSpace, includeInactive });
}
/** Stateless projections in request order, sharing one parse and owner index. */
export function projectTimeIntervalsBatch(document: CompositionDocument, schema: CompositionSchema, requests: readonly {
  instanceId: string; start: number; end?: number; inputSpace?: boolean; includeInactive?: boolean;
}[]): ProjectTimeInterval[][] {
  return kernelCall({ operation: 'projectTimeIntervalsBatch', document, schema, requests: requests.map(request => ({ ...request, end: request.end ?? request.start })) });
}
export function editCompositionSettings(document: CompositionDocument, schema: CompositionSchema, request: {
  settings: Partial<CompositionDocument["settings"]>; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("settings", document, schema, request);
}

export function editCompositionList(document: CompositionDocument, schema: CompositionSchema, request: {
  ownerId: string; parameter: string; operation: "add" | "remove" | "duplicate" | "move";
  instanceId?: string; index?: number; preset?: string; initialProps?: Record<string, unknown>; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("list", document, schema, request);
}

export function editCompositionLoop(document: CompositionDocument, schema: CompositionSchema, request: {
  instanceId: string; parameter: string; loop: AnimationLoop | null; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("keyframe/loop", document, schema, request);
}
export function renameComposition(document: CompositionDocument, schema: CompositionSchema, request: { title: string; expectedRevision: number }): CompositionDocument {
  return kernelEdit("rename", document, schema, request);
}

export function renameCompositionInstance(document: CompositionDocument, schema: CompositionSchema, request: { instanceId: string; name: string; expectedRevision: number }): CompositionDocument {
  return kernelEdit("instance/rename", document, schema, request);
}

/** Visibility uses the same document transaction as all other user edits. */
export function editCompositionVisibility(document: CompositionDocument, schema: CompositionSchema, request: {
  instanceId: string; visible: boolean; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("visibility", document, schema, request);
}

export function compositionInstanceOwners(document: CompositionDocument, schema: CompositionSchema): Map<string, string> {
  const owners = new Map<string,string>();
  for(const [id,instance] of Object.entries(document.instances)) for(const [name,field] of Object.entries(schema.components[instance.componentId].parameters)) {
    if(field.kind==='component') owners.set((instance.values[name] as InstanceReference).$instance,id);
    if(field.kind==='component-list') for(const child of instance.values[name] as InstanceReference[]) owners.set(child.$instance,id);
  }
  for(const [id,instance] of Object.entries(document.instances))for(const child of attachedInstanceReferences(instance))owners.set(child.$instance,id);
  return owners;
}
export function editCompositionLayerOrder(document: CompositionDocument, schema: CompositionSchema, request: {
  instanceId: string; targetId: string; expectedRevision: number;
}): CompositionDocument {
  return kernelEdit("layer-order", document, schema, request);
}

export function editCompositionAudio(document:CompositionDocument,schema:CompositionSchema,request:{expectedRevision:number}&(
 {operation:'add';ownerId:string;asset:import('@motionharness/sdk').AssetReference<'audio'|'video'>|string;start?:number;duration?:number;stream?:number;name?:string;timeSpace?:'project'|'parent'}|
 {operation:'remove'|'duplicate'|'unlink-video';instanceId:string}|
 {operation:'link-video';instanceId:string;stream?:number}|
 {operation:'reparent';instanceId:string;ownerId:string;preserve?:'content'|'project'}
)):CompositionDocument{return kernelEdit('audio',document,schema,request);}

export function instanceTimeBreakpoints(document:CompositionDocument,schema:CompositionSchema,instanceId:string):number[]{
 return kernelCall({operation:'timeBreakpoints',document,schema,instanceId});
}

/** Shared traversal of native content, including legacy sound ownership. */
export function attachedInstanceReferences(instance: Pick<CompositionInstance,'sounds'|'elements'>): InstanceReference[] {
  return [...instance.sounds??[], ...instance.elements??[]];
}
export function editCompositionElements(document:CompositionDocument,schema:CompositionSchema,request:{expectedRevision:number}&(
 {operation:'add';componentId?:'mh.text';ownerId?:string;initialProps?:Record<string,unknown>;start?:number;duration?:number;name?:string;timeSpace?:'project'|'parent'}|
 {operation:'remove'|'duplicate';instanceId:string}
)):CompositionDocument{return kernelEdit('elements',document,schema,request);}
