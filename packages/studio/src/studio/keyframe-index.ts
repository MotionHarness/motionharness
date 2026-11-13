import {representativeTime} from './project-time-interval.js';
import {animationDocument} from './animation-document.js';
import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from '@motionharness/core/composition';
import { listCompositionKeyframeData, type ListedKeyframe,type KeyframeReference } from '@motionharness/core/composition-keyframes';

// Studio documents are immutable snapshots. Identity also distinguishes drafts
// with the same revision, undo/redo snapshots and replacement schemas.
export type DisplayKeyframe=ListedKeyframe & {time:number;occurrenceStart?:number;occurrenceEnd?:number;occurrenceStartInclusive?:boolean;occurrenceEndInclusive?:boolean;occurrenceId:string};
export interface StudioKeyframeTrack {sourceKeys:ListedKeyframe[];keys:DisplayKeyframe[]}
export interface StudioKeyframeIndex {sourceKeys:ListedKeyframe[];keys:DisplayKeyframe[];tracks:ReadonlyMap<string,StudioKeyframeTrack>}
const cache = new WeakMap<CompositionDocument, WeakMap<CompositionSchema, { revision: number; index: StudioKeyframeIndex }>>();
const latest = new WeakMap<CompositionSchema, { signature: string; index: StudioKeyframeIndex }>();
export function keyframeTrackIdentity(key:KeyframeReference):string{return JSON.stringify([key.instanceId,key.channel??'parameter',key.parameter,key.effectId,key.name]);}
export function studioKeyframeIndex(document: CompositionDocument, schema: CompositionSchema):StudioKeyframeIndex {
  document=animationDocument(document,schema);
  let schemas = cache.get(document);
  if (!schemas) { schemas = new WeakMap(); cache.set(document, schemas); }
  const hit = schemas.get(schema);
  if (hit?.revision === document.revision) return hit.index;
  // Listings include inactive keys. Trimming a window does not move its clock:
  // only start - offset affects projection, including nested remapped clocks.
  const signature = JSON.stringify([document.rootInstanceId, document.cameraInstanceId, document.settings.duration,
    Object.entries(document.instances).map(([id, { timing, ...instance }]) => [id, instance, timing.start - (timing.offset ?? 0)])]);
  const previous = latest.get(schema);
  if (previous?.signature === signature) {
    schemas.set(schema, { revision: document.revision, index: previous.index });
    return previous.index;
  }
  const {keys:sourceKeys}=listCompositionKeyframeData(document,schema);
  const keys:DisplayKeyframe[] = sourceKeys.flatMap(key=>{
    if(key.occurrences)return key.occurrences.map((range,index)=>{
      const time=representativeTime(range);
      return {...key,time,occurrenceTime:time,occurrenceStart:range.start,occurrenceEnd:range.end,occurrenceStartInclusive:range.startInclusive,occurrenceEndInclusive:range.endInclusive,occurrenceId:`${key.keyframeId}:${index}`};
    });
    return key.time===null?[]:[{...key,time:key.time,occurrenceId:key.keyframeId}];
  });
  const tracks=new Map<string,StudioKeyframeTrack>();
  for(const key of sourceKeys){const identity=keyframeTrackIdentity(key);let track=tracks.get(identity);if(!track){track={sourceKeys:[],keys:[]};tracks.set(identity,track);}track.sourceKeys.push(key);}
  for(const key of keys)tracks.get(keyframeTrackIdentity(key))!.keys.push(key);
  const index={sourceKeys,keys,tracks};schemas.set(schema, { revision: document.revision, index });
  latest.set(schema, { signature, index });
  return index;
}
export function studioKeyframes(document:CompositionDocument,schema:CompositionSchema){return studioKeyframeIndex(document,schema).keys;}

export function localKeyframes(document:CompositionDocument,schema:CompositionSchema,instanceId:string,input=false):DisplayKeyframe[]{
 return studioKeyframeIndex(document,schema).sourceKeys.filter(key=>key.instanceId===instanceId&&(key.channel==='time-remap')===input).map(key=>({...key,time:key.localTime,occurrenceTime:undefined,occurrenceId:key.keyframeId}));
}

export function keyframeIdentity(key:KeyframeReference):string{return JSON.stringify([key.instanceId,key.channel??'parameter',key.parameter,key.effectId,key.name,key.keyframeId]);}
export function sameKeyframe(a:KeyframeReference,b:KeyframeReference):boolean{return keyframeIdentity(a)===keyframeIdentity(b);}
export function occurrenceContains(key:DisplayKeyframe,time:number):boolean{
 const start=key.occurrenceStart??key.time,end=key.occurrenceEnd??key.time;
 return time>=start-1e-9&&time<=end+1e-9&&(key.occurrenceStartInclusive!==false||time>start)&&(key.occurrenceEndInclusive!==false||time<end);
}
export function selectedKeyframeOccurrence(keys:readonly DisplayKeyframe[],reference:KeyframeReference):DisplayKeyframe|undefined{
 const candidates=keys.filter(key=>sameKeyframe(key,reference));
 const key=reference.occurrenceTime===undefined?(candidates.length===1?candidates[0]:undefined):candidates.find(key=>occurrenceContains(key,reference.occurrenceTime!));
 return key&&reference.occurrenceTime!==undefined?{...key,time:reference.occurrenceTime,occurrenceTime:reference.occurrenceTime}:key;
}
