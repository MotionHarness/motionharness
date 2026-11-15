import {containsProjectTime} from './project-time-interval.js';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {listCompositionKeyframes,resolveCompositionKeyframeSelection,type CopiedKeyframe,type KeyframeReference} from '@motionharness/core/composition-keyframes';
import {keyframeIdentity,sameKeyframe} from './keyframe-index.js';

export interface KeyframeClipboardLocal {instanceId:string;input:boolean}
export interface KeyframeClipboardSnapshot {
 readonly rootInstanceId:string;
 readonly schemaId:string;
 readonly timeSpace:'project'|'local';
 readonly local?:KeyframeClipboardLocal;
 readonly keyframes:readonly CopiedKeyframe[];
}

/** A projected key can appear repeatedly; the first selected occurrence owns
 * the clipboard position, while its source data is copied only once. */
export function uniqueKeyframeReferences(keys:readonly KeyframeReference[]):KeyframeReference[]{
 const unique=new Map<string,KeyframeReference>();
 for(const key of keys)if(!unique.has(keyframeIdentity(key)))unique.set(keyframeIdentity(key),key);
 return [...unique.values()];
}

/** Copy each source key once, preserving the first chosen occurrence. */
export function resolveClipboardKeys(document:CompositionDocument,schema:CompositionSchema,keys:readonly KeyframeReference[]):KeyframeReference[]{
 return resolveCompositionKeyframeSelection(document,{keys:uniqueKeyframeReferences(keys)},schema);
}

export function createKeyframeClipboard(){
 let snapshot:KeyframeClipboardSnapshot|undefined;
 const listeners=new Set<()=>void>();
 const publish=()=>{for(const listener of listeners)listener();};
 const compatible=(document:CompositionDocument,schema:CompositionSchema,local?:KeyframeClipboardLocal)=>Boolean(
  snapshot&&snapshot.rootInstanceId===document.rootInstanceId&&snapshot.schemaId===schema.id
  &&snapshot.timeSpace===(local?'local':'project')
  &&(!local||snapshot.local?.instanceId===local.instanceId&&snapshot.local.input===local.input)
  &&snapshot.keyframes.every(key=>Boolean(document.instances[key.instanceId]))
 );
 return {
  read:()=>snapshot,
  subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
  clear(){snapshot=undefined;publish();},
  canPaste:compatible,
  copy(document:CompositionDocument,schema:CompositionSchema,keys:readonly KeyframeReference[],local?:KeyframeClipboardLocal){
   const selected=resolveClipboardKeys(document,schema,keys);
   if(local&&selected.some(key=>key.instanceId!==local.instanceId||(key.channel==='time-remap')!==local.input))throw new Error('局部关键帧复制需要同一对象、同一时间空间。');
   const listed=listCompositionKeyframes(document,schema);
   const values=selected.map(reference=>{
    const key=listed.find(item=>sameKeyframe(item,reference));
    if(!key)throw new Error('选中关键帧已变化，请重新选择。');
    const time=local?key.localTime:key.occurrences?reference.occurrenceTime??key.time:key.time;
    if(time===null||!Number.isFinite(time))throw new Error('请选择关键帧在工程时间线上的一次出现后复制。');
    if(!local&&reference.occurrenceTime!==undefined&&key.occurrences&&!key.occurrences.some(hit=>containsProjectTime(hit,time,1e-9)))throw new Error('选中的关键帧出现位置已变化，请重新选择。');
    return {key,time};
   });
   const first=Math.min(...values.map(item=>item.time));
   const keyframes:CopiedKeyframe[]=values.map(({key,time})=>{
    const position={instanceId:key.instanceId,offset:time-first,easing:key.easing};
    if(key.channel==='time-remap'){
     if(typeof key.value!=='number')throw new Error('时间重映射关键帧必须使用数值。');
     return {...position,channel:'time-remap' as const,value:key.value,...(key.curveSlice?{curveSlice:key.curveSlice}:{})};
    }
    return {...position,parameter:key.parameter,...(key.effectId?{effectId:key.effectId,name:key.name}:{}),value:key.value,
     ...(key.loop?{loop:key.loop}:{})};
   });
   snapshot=structuredClone({rootInstanceId:document.rootInstanceId,schemaId:schema.id,timeSpace:local?'local' as const:'project' as const,...(local?{local}:{}),keyframes});
   publish();
  },
  pasteOperations(document:CompositionDocument,schema:CompositionSchema,time:number,local?:KeyframeClipboardLocal):CompositionOperation[]{
   if(!compatible(document,schema,local))throw new Error('剪贴板中没有属于当前工程和时间空间的关键帧。');
   return [{type:'keyframes/selection',operation:'paste',time,timeSpace:local?'local':'project',keyframes:structuredClone(snapshot!.keyframes)}];
  },
 };
}

/** Menus and workspace shortcuts share the same in-app clipboard. */
export const keyframeClipboard=createKeyframeClipboard();
