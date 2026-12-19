import {audioUnit,numberPresentation} from '../lib/parameter-labels.js';
import {containsProjectTime} from './project-time-interval.js';
import type {CompositionSchema,ParameterEasing} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {listCompositionKeyframes,resolveCompositionKeyframeSelection,type CopiedKeyframe,type KeyframeReference,type ListedKeyframe} from '@motionharness/core/composition-keyframes';
import {keyframeIdentity,keyframeTrackIdentity} from './keyframe-index.js';

export interface KeyframeClipboardLocal {instanceId:string;input:boolean}
export interface KeyframeClipboardSnapshot {
 readonly rootInstanceId:string;
 readonly schemaId:string;
 readonly timeSpace:'project'|'local';
 readonly local?:KeyframeClipboardLocal;
 readonly keyframes:readonly CopiedKeyframe[];
}

export function uniqueKeyframeReferences(keys:readonly KeyframeReference[]):KeyframeReference[]{
 const unique=new Map<string,KeyframeReference>();
 for(const key of keys)if(!unique.has(keyframeIdentity(key)))unique.set(keyframeIdentity(key),key);
 return [...unique.values()];
}

export function resolveClipboardKeys(document:CompositionDocument,schema:CompositionSchema,keys:readonly KeyframeReference[]):KeyframeReference[]{
 return resolveCompositionKeyframeSelection(document,{keys:uniqueKeyframeReferences(keys)},schema);
}

function intervals(list:readonly ListedKeyframe[],keys:readonly KeyframeReference[]){
 const first=keys[0];
 if(!first)return [];
 const track=keyframeTrackIdentity(first);
 if(keys.some(k=>keyframeTrackIdentity(k)!==track))return [];
 const frames=list.filter(k=>keyframeTrackIdentity(k)===track).sort((a,b)=>a.localTime-b.localTime);
 const selected=new Set(keys.map(k=>k.keyframeId));
 return frames.slice(0,-1).filter((k,i)=>{
  const left=selected.has(k.keyframeId),right=selected.has(frames[i+1].keyframeId);
  if(left)return right||!i||!selected.has(frames[i-1].keyframeId);
  return right&&i===frames.length-2;
 });
}

function retarget(document:CompositionDocument,schema:CompositionSchema,keys:readonly CopiedKeyframe[],targets:readonly KeyframeReference[]):readonly CopiedKeyframe[]{
 if(!targets.length)return keys;
 const tracks=new Set(keys.map(keyframeTrackIdentity));
 const destinations=new Set(targets.map(keyframeTrackIdentity));
 if(tracks.size===destinations.size&&[...tracks].every(id=>destinations.has(id)))return keys;
 if(tracks.size!==1||destinations.size!==1)throw new Error('跨曲线粘贴时请选择一条来源曲线和一条目标曲线。');
 const target=targets[0];
 const units=(key:CopiedKeyframe|KeyframeReference)=>{
  if(key.channel==='time-remap')return 'time-remap';
  if(key.effectId)return undefined;
  const instance=document.instances[key.instanceId];
  const component=instance&&schema.components[instance.componentId];
  const field=component?.parameters[key.parameter];
  if(field?.kind!=='number')return undefined;
  const {factor,displayUnit}=numberPresentation(field.basicProperty,audioUnit(component,key.parameter));
  return factor+':'+(displayUnit??'');
 };
 const unit=units(target);
 if(!unit||unit!==units(keys[0]))throw new Error('单位不同，请用 Shift 仅粘贴缓动');
 return keys.map(key=>{
  if(key.channel==='time-remap')return {...key,instanceId:target.instanceId};
  if(target.channel==='time-remap')throw new Error('单位不同，请用 Shift 仅粘贴缓动');
  return {...key,instanceId:target.instanceId,parameter:target.parameter};
 });
}

export function createKeyframeClipboard(){
 let snapshot:KeyframeClipboardSnapshot|undefined;
 let easings:(ParameterEasing|null)[]=[];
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
  clear(){snapshot=undefined;easings=[];publish();},
  canPaste:compatible,
  copy(document:CompositionDocument,schema:CompositionSchema,keys:readonly KeyframeReference[],local?:KeyframeClipboardLocal){
   const selected=resolveClipboardKeys(document,schema,keys);
   if(local&&selected.some(key=>key.instanceId!==local.instanceId||(key.channel==='time-remap')!==local.input))throw new Error('局部关键帧复制需要同一对象、同一时间空间。');
   const listed=listCompositionKeyframes(document,schema);
   const index=new Map(listed.map(k=>[keyframeIdentity(k),k]));
   const values=selected.map(reference=>{
    const key=index.get(keyframeIdentity(reference));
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
   easings=structuredClone(intervals(listed,selected).map(k=>k.curveSlice?null:k.easing));
   publish();
  },
  pasteEasing(document:CompositionDocument,schema:CompositionSchema,keys:readonly KeyframeReference[]):CompositionOperation[]{
   if(!compatible(document,schema)||!keys.length||!easings.length)throw new Error('请在同一工程中复制和选择单条曲线的区间。');
   const selected=resolveClipboardKeys(document,schema,keys);
   const targets=intervals(listCompositionKeyframes(document,schema),selected);
   if(!targets.length)throw new Error('请在同一工程中复制和选择单条曲线的区间。');
   if(easings.length!==1&&easings.length!==targets.length)throw new Error('请选取与复制时相同数量的缓动区间。');
   const groups=new Map<string,{easing:ParameterEasing;keys:KeyframeReference[]}>();
   for(const [i,target] of targets.entries()){
    const easing=easings[i%easings.length];
    if(!easing)throw new Error('该切分曲线依赖原来的数值，无法单独粘贴缓动。');
    const id=JSON.stringify(easing),group=groups.get(id)??{easing,keys:[] as KeyframeReference[]};
    const {instanceId,keyframeId,parameter,channel,effectId,name}=target;
    group.keys.push(channel==='time-remap'?{instanceId,keyframeId,channel}:{instanceId,keyframeId,parameter,...(effectId?{effectId,name}:{})});
    groups.set(id,group);
   }
   return [...groups.values()].map(group=>({type:'keyframes/selection',operation:'easing',...group}));
  },
  pasteOperations(document:CompositionDocument,schema:CompositionSchema,time:number,local?:KeyframeClipboardLocal,targets:readonly KeyframeReference[]=[]):CompositionOperation[]{
   if(!compatible(document,schema,local))throw new Error('剪贴板中没有属于当前工程和时间空间的关键帧。');
   if(!local&&(time<0||snapshot!.keyframes.some(k=>time+k.offset>document.settings.duration+1e-9)))throw new Error('粘贴范围超出动效时长。');
   return [{type:'keyframes/selection',operation:'paste',time,timeSpace:local?'local':'project',keyframes:structuredClone(retarget(document,schema,snapshot!.keyframes,targets))}];
  },
 };
}

export const keyframeClipboard=createKeyframeClipboard();
