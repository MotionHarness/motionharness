import {containsProjectTime} from './project-time-interval.js';
import { studioKeyframes,studioKeyframeIndex } from "./keyframe-index.js";
import { mapAnimationTime, type CompositionSchema, type CubicBezierEasing, type EditableValue, type ParameterEasing } from '@motionharness/sdk';
import { cubicBezier, evaluateEasing } from '@motionharness/sdk/easing';
import { effectParameter, type EffectInstance } from '@motionharness/sdk/effects';
import {sampleCurveRates,instanceLocalTime,instanceTimeBreakpoints,compositionInstanceOwners,projectTimeIntervals,compositionRetimeModel,type CompositionDocument,type ProjectTimeInterval,type RetimeModel} from '@motionharness/core/composition';
import {evaluateTimeRemap} from '@motionharness/sdk';
import {listCompositionKeyframes,resolveCompositionKeyframeSelection} from '@motionharness/core/composition-keyframes';
import {applyCompositionBatch,type CompositionOperation} from '@motionharness/core/composition-commands';
import {  type KeyframeReference } from "@motionharness/core/composition-keyframes";

type ListedKey = ReturnType<typeof studioKeyframes>[number];
export type GraphKey = ListedKey & { scalar: number };
export interface ValueCurve {
 id: string; instanceId: string; label: string; axis?: string; color: string;
 rates?(times:readonly number[]): (number|null)[]; unit?:string;
 keys: GraphKey[]; sourceKeys?:GraphKey[]; sample?(time:number):number; clock?(time:number):number;clockBreaks?():readonly number[];
 project?(start:number,end?:number):ProjectTimeInterval[];projected?:boolean;retime?:RetimeModel;move?(key:KeyframeReference,time:number):CompositionOperation[];min?: number; max?: number;
}
const palette=['light-dark(#914514,#df9c69)','light-dark(#166676,#7ebbc9)','light-dark(#406628,#a4be79)',
 'light-dark(#8b436b,#cb8eae)','light-dark(#6e591c,#c9b96c)','light-dark(#585296,#9e9bd2)'];
const axisLabels:Record<string,string>={x:'水平位置',y:'垂直位置',scaleX:'水平缩放',scaleY:'垂直缩放',rotation:'旋转',width:'宽度',height:'高度',anchorX:'锚点 X',anchorY:'锚点 Y'};
export function graphReference(key:KeyframeReference):KeyframeReference {
 return {instanceId:key.instanceId,keyframeId:key.keyframeId,...(key.occurrenceTime===undefined?{}:{occurrenceTime:key.occurrenceTime}),...(key.channel==='time-remap'?{channel:'time-remap' as const}:{parameter:key.parameter,...(key.effectId?{effectId:key.effectId,name:key.name}: {})})};
}
export function projectKeyframeMoveOperations(document:CompositionDocument,schema:CompositionSchema,references:readonly KeyframeReference[],delta:number):CompositionOperation[]{
 const keys=resolveCompositionKeyframeSelection(document,{keys:references},schema),native=keys.filter(key=>key.channel==='time-remap');
 if(!native.length)return [{type:'keyframes/selection',operation:'move',keys,delta}];
 if(native.length!==keys.length)throw new Error('请分别选择变速关键帧和画面关键帧后移动。');
 const listed=listCompositionKeyframes(document,schema),owners=compositionInstanceOwners(document,schema);
 const moves=keys.map(key=>{
  const point=compositionRetimeModel(document,schema,key.instanceId).points.find(point=>point.keyId===key.keyframeId);
  if(!point?.movable)throw new Error('此片段的速度点不能移动。');
  const at=key.occurrenceTime??listed.find(item=>item.instanceId===key.instanceId&&item.channel==='time-remap'&&item.keyframeId===key.keyframeId)?.time;
  if(at===undefined||at===null)throw new Error('请选择关键帧在工程时间线上的一次出现。');
  return {key,at};
 });
 const shift=delta;
 const depth=(id:string)=>{let count=0,parent=owners.get(id);while(parent){count++;parent=owners.get(parent);}return count;};
 const ids=[...new Set(moves.map(move=>move.key.instanceId))].sort((a,b)=>depth(a)-depth(b));
 let candidate=document;const operations:CompositionOperation[]=[];
 for(const id of ids){
  const ordered=moves.filter(move=>move.key.instanceId===id).sort((a,b)=>{
   const source=document.instances[id].timeRemap!.keyframes;
   return source.find(key=>key.id===a.key.keyframeId)!.time-source.find(key=>key.id===b.key.keyframeId)!.time;
  });
  for(const move of ordered){
   const operation:CompositionOperation={type:'time-remap/retime',instanceId:id,operation:'move',keyframeId:move.key.keyframeId,time:move.at+shift,timeSpace:'project'};
   candidate=applyCompositionBatch(candidate,schema,{operations:[operation],expectedRevision:candidate.revision});operations.push(operation);
  }
 }
 return operations;
}
export function projectKeyframeRemoveOperations(document:CompositionDocument,schema:CompositionSchema,references:readonly KeyframeReference[],time:number):CompositionOperation[]{
 const keys=resolveCompositionKeyframeSelection(document,{keys:references},schema),native=keys.filter(key=>key.channel==='time-remap'),ordinary=keys.filter(key=>key.channel!=='time-remap');
 for(const key of native){if(!compositionRetimeModel(document,schema,key.instanceId).points.some(point=>point.keyId===key.keyframeId&&point.removable))throw new Error('变速区间端点不能删除，请调整区间速度。');}
 return [...native.map(key=>({type:'time-remap/retime' as const,operation:'remove' as const,instanceId:key.instanceId,keyframeId:key.keyframeId})),...(ordinary.length?[{type:'keyframes/selection' as const,operation:'remove' as const,keys:ordinary,time}]:[])];
}
export function valueCurves(document:CompositionDocument,schema:CompositionSchema):ValueCurve[]{
 const index=studioKeyframeIndex(document,schema),owners=compositionInstanceOwners(document,schema);
 const curves:ValueCurve[]=[],clockBreaks=new Map<string,number[]>();
 for(const [id,track] of index.tracks){
  const sourceKeys=[...track.sourceKeys].sort((a,b)=>a.localTime-b.localTime),first=sourceKeys[0];
  const keys=[...track.keys].sort((a,b)=>a.time-b.time);
  const parameter=first.channel==='time-remap'?{kind:'number' as const,label:'时间重映射',min:undefined,max:undefined}:schema.components[document.instances[first.instanceId].componentId].parameters[first.parameter];
  let min=parameter.min,max=parameter.max;
  if(first.effectId){const effect=(document.instances[first.instanceId].values[first.parameter] as EffectInstance[]).find(e=>e.id===first.effectId);if(effect){const field=effectParameter(effect.type,first.name!);min=field.min;max=field.max;}}
  const axes=typeof first.value==='number'?[undefined]:first.value&&typeof first.value==='object'?Object.keys(first.value).filter(axis=>typeof (first.value as unknown as Record<string,unknown>)[axis]==='number'):[];
  for(const axis of axes){
   const scalar=(key:{value:EditableValue})=>axis===undefined?key.value:(key.value as unknown as Record<string,unknown>)?.[axis];
   if(!sourceKeys.every(key=>typeof scalar(key)==='number'&&Number.isFinite(scalar(key))))continue;
   const curveId=id+':'+(axis??'value');let hash=0;for(const c of curveId)hash=(hash*31+c.charCodeAt(0))>>>0;
   const projected=sourceKeys.some(key=>key.occurrences!==undefined);
   const raw=sourceKeys.map(key=>({...key,time:key.localTime,occurrenceId:key.keyframeId,scalar:scalar(key) as number}));
   const source:ValueCurve={id:curveId,instanceId:first.instanceId,label:'',color:'',keys:raw};
   const clock=(time:number)=>{
    const instance=document.instances[first.instanceId],owner=owners.get(first.instanceId);
    return first.channel==='time-remap'?(owner?instanceLocalTime(document,schema,owner,time):time)-instance.timing.start+(instance.timing.offset??0):instanceLocalTime(document,schema,first.instanceId,time);
   };
   const sample=first.channel==='time-remap'?(time:number)=>evaluateTimeRemap(clock(time),document.instances[first.instanceId].timeRemap):projected||!keys.length?(time:number)=>graphValue(source,clock(time)):undefined;
   const clockId=first.channel==='time-remap'?owners.get(first.instanceId):first.instanceId;
   const rates=(times:readonly number[])=>{
    const clocks:Parameters<typeof sampleCurveRates>[0]['clocks'][number][]=[];
    for(let id:string|undefined=first.instanceId;id;id=owners.get(id)){
     const {timing,timeRemap}=document.instances[id];
     clocks.push({offset:id===document.cameraInstanceId?0:timing.start-(timing.offset??0),timeRemap:id===first.instanceId&&first.channel==='time-remap'?undefined:timeRemap});
    }
    return sampleCurveRates({clocks:clocks.reverse(),keys:raw.map(k=>({time:k.localTime,value:k.scalar,easing:k.easing,curveSlice:k.curveSlice})),loop:first.loop,times});
   };
   const unit=first.channel==='time-remap'?'s':axis==='rotation'?'°':axis==='scaleX'||axis==='scaleY'?'×':
    axis&&['x','y','width','height','anchorX','anchorY'].includes(axis)?(['x','y','width','height'].includes(axis)&&(first.value as {unit?:string}).unit==='composition-percent'?'%':'px'):'';
   curves.push({id:curveId,instanceId:first.instanceId,sourceKeys:raw,clock,rates,unit,clockBreaks:()=>{
    if(!clockId)return [];
    let points=clockBreaks.get(clockId);if(!points){points=instanceTimeBreakpoints(document,schema,clockId);clockBreaks.set(clockId,points);}return points;
   },project:(start,end=start)=>projectTimeIntervals(document,schema,first.instanceId,start,end,first.channel==='time-remap',true),projected,sample,
    ...(first.channel==='time-remap'?{retime:compositionRetimeModel(document,schema,first.instanceId),move:(key:KeyframeReference,time:number)=>projectKeyframeMoveOperations(document,schema,[graphReference(key)],time-(key.occurrenceTime??keys.find(item=>item.keyframeId===key.keyframeId)?.time??0))}:{}),
    label:parameter.label+(first.name?' · '+first.name:'')+(axis?' · '+(axisLabels[axis]??axis):''),axis,color:palette[hash%palette.length],
    min:axis?(['width','height'].includes(axis)?1e-6:undefined):min,
    max:axis?undefined:max,
    keys:keys.map(key=>({...key,scalar:scalar(key) as number}))});
  }
 }
 return curves;
}
export function graphValue(curve:ValueCurve,time:number):number {
 if(curve.sample)return curve.sample(time);
 const keys=curve.keys,offset=keys[0].time-keys[0].localTime;
 time=mapAnimationTime(time-offset,keys[0].loop)+offset;
 if(time<keys[0].time)return keys[0].scalar;
 const index=keys.findIndex(key=>key.time>time);
 if(index<0)return keys.at(-1)!.scalar;
 const a=keys[index-1],b=keys[index];
 return a.scalar+(b.scalar-a.scalar)*evaluateEasing(a.easing??'linear',(time-a.time)/(b.time-a.time));
}
export function graphSegment(curve:ValueCurve,time:number):number {
 if(curve.projected){const index=curve.keys.findIndex(key=>key.time>=time);return Math.max(1,index<0?curve.keys.length-1:index);}
 const offset=curve.keys[0].time-curve.keys[0].localTime;
 const mapped=mapAnimationTime(time-offset,curve.keys[0].loop)+offset;
 const index=curve.keys.findIndex(key=>key.time>=mapped);
 return Math.max(1,index<0?curve.keys.length-1:index);
}
export interface GraphSourceSegment {start:GraphKey;end:GraphKey;range?:ProjectTimeInterval}
export function graphSourceSegment(curve:ValueCurve,time:number,startKeyId?:string):GraphSourceSegment|undefined{
 const keys=curve.sourceKeys??curve.keys;if(keys.length<2)return undefined;
 const clock=mapAnimationTime(curve.clock?.(time)??time-(keys[0].time-keys[0].localTime),keys[0].loop);
 let index=startKeyId===undefined?keys.findIndex(key=>key.localTime>=clock)-1:keys.findIndex(key=>key.keyframeId===startKeyId);
 if(startKeyId===undefined){if(clock<keys[0].localTime||clock>keys.at(-1)!.localTime)return undefined;if(index<0)index=clock===keys[0].localTime?0:keys.length-2;}
 const start=keys[index],end=keys[index+1];if(!start||!end)return undefined;
 const ranges=curve.project?.(start.localTime,end.localTime)??[{start:start.time,end:end.time}];
 const range=ranges.find(range=>containsProjectTime(range,time,1e-9))??ranges.reduce<ProjectTimeInterval|undefined>((best,range)=>!best||Math.min(Math.abs(range.start-time),Math.abs(range.end-time))<Math.min(Math.abs(best.start-time),Math.abs(best.end-time))?range:best,undefined);
 return {start,end,range};
}
export function graphBezier(easing:ParameterEasing|undefined):CubicBezierEasing {
 if(easing&&typeof easing==='object')return easing;
 if(!easing||easing==='linear')return cubicBezier(1/3,1/3,2/3,2/3);
 if(easing==='ease-in')return cubicBezier(.42,0,1,1);
 if(easing==='quad-in')return cubicBezier(1/3,0,2/3,1/3);
 if(easing==='ease-out')return cubicBezier(0,0,.58,1);
 if(easing==='ease-in-out')return cubicBezier(.42,0,.58,1);
 if(easing==='ease')return cubicBezier(.25,.1,.25,1);
 if(easing==='quad-out')return cubicBezier(1/3,2/3,2/3,1);
 if(easing==='sine-in-out')return cubicBezier(.364,0,.636,1);
 if(easing==='power2-in-out')return cubicBezier(.445,0,.555,1);
 if(easing==='power4-in')return cubicBezier(.496,0,.75,0);
 if(easing==='power4-out')return cubicBezier(.25,1,.504,1);
 if(easing==='power4-in-out')return cubicBezier(.7685,0,.2315,1);
 if(easing==='expo-in-out')return cubicBezier(.899,0,.101,1);
 return cubicBezier(1/3,0,2/3,1);
}
export interface GraphBezierSegment {
 start:GraphKey;end:GraphKey;startTime:number;endTime:number;
 controls:CubicBezierEasing;approximate:boolean;
}
export function graphBezierSegment(curve:ValueCurve,left:GraphKey,right:GraphKey):GraphBezierSegment|undefined {
 const keys=curve.sourceKeys??curve.keys;
 const a=left.localTime<right.localTime?left:right,b=a===left?right:left;
 const index=keys.findIndex(key=>key.keyframeId===a.keyframeId);
 const start=keys[index],end=keys[index+1];
 if(!start||!end||end.keyframeId!==b.keyframeId||start.curveSlice||start.easing==='step-start'||start.easing==='step-end'||Math.abs(b.time-a.time)<1e-9)return undefined;
 if(curve.projected&&curve.clock){
  const from=Math.min(a.time,b.time),to=Math.max(a.time,b.time);
  const points=[from,...(curve.clockBreaks?.()??[]).filter(time=>time>from&&time<to),to];
  for(let i=1;i<points.length;i++)for(const fraction of [.125,.25,.5,.75,.875]){
   const time=points[i-1]+(points[i]-points[i-1])*fraction;
   const expected=start.localTime+(end.localTime-start.localTime)*(time-a.time)/(b.time-a.time);
   const actual=mapAnimationTime(curve.clock(time),start.loop);
   if(Math.abs(actual-expected)>1e-7*Math.max(1,Math.abs(expected)))return undefined;
  }
 }
 return {start,end,startTime:a.time,endTime:b.time,controls:graphBezier(start.easing),approximate:typeof start.easing==='string'&&['sine-in-out','power2-in-out','power4-in','power4-out','power4-in-out','expo-in-out'].includes(start.easing)};
}
export function graphEasingOperation(key:GraphKey,easing:ParameterEasing):CompositionOperation {
 const ref=graphReference(key);
 return ref.effectId?{type:'effects',...ref,operation:'keyframe-edit',easing}:{type:'keyframe/edit',...ref,easing};
}
export function graphGroupOperations(curve:ValueCurve,keys:readonly GraphKey[],delta:number,valueDelta:number):CompositionOperation[]{
 if(curve.retime){
  const movable=new Set(curve.retime.points.filter(p=>p.movable).map(p=>p.keyId));
  if(keys.some(k=>!movable.has(k.keyframeId)))delta=0;
 }
 const lower=keys.reduce((bound,k)=>Math.max(bound,(curve.min??-Infinity)-k.scalar),-Infinity);
 const upper=keys.reduce((bound,k)=>Math.min(bound,(curve.max??Infinity)-k.scalar),Infinity);
 const dv=Math.max(lower,Math.min(upper,valueDelta));
 if(Math.abs(delta)<1e-9&&Math.abs(dv)<1e-9)return [];
 const refs=keys.map(graphReference);
 if(curve.axis===undefined)return [{type:'keyframes/selection',operation:'move',keys:refs,delta,valueDelta:dv}];
 const operations:CompositionOperation[]=delta?[{type:'keyframes/selection',operation:'move',keys:refs,delta}]:[];
 if(dv)for(const k of keys)operations.push(...graphKeyOperations(curve,k,k.occurrenceTime??k.time,k.scalar+dv));
 return operations;
}
export function graphKeyOperations(curve:ValueCurve,key:GraphKey,time:number,value:number):CompositionOperation[]{
 const operations:CompositionOperation[]=[];
 const origin=key.occurrenceTime??key.time;
 if(Math.abs(time-origin)>1e-9){
  if(key.channel==='time-remap'){if(curve.retime?.points.some(point=>point.keyId===key.keyframeId&&point.movable))operations.push(...curve.move?.(key,time)??[]);}
  else operations.push({type:'keyframes/selection',operation:'move',keys:[graphReference(key)],delta:time-origin});
 }
 const bounded=Math.max(curve.min??-Infinity,Math.min(curve.max??Infinity,value));
 if(Math.abs(bounded-key.scalar)>1e-9){
  const next=curve.axis===undefined?bounded:Array.isArray(key.value)?Object.assign([...key.value],{[curve.axis]:bounded}):{...(key.value as object),[curve.axis]:bounded};
  const ref=graphReference(key);operations.push(ref.effectId?{type:'effects',...ref,operation:'keyframe-edit',value:next as number}:{type:'keyframe/edit',...ref,value:next as EditableValue});
 }
 return operations;
}
export function graphRange(curves:ValueCurve[],duration:number){
 const values=curves.flatMap(curve=>[...(curve.sourceKeys??curve.keys).flatMap((k,i,keys)=>{const a=keys[i-1];return a&&a.easing&&typeof a.easing==='object'?[k.scalar,a.scalar+(k.scalar-a.scalar)*a.easing.y1,a.scalar+(k.scalar-a.scalar)*a.easing.y2]:[k.scalar];}),...Array.from({length:129},(_,i)=>graphValue(curve,duration*i/128))]);
 if(!values.length)return {min:0,max:1};
 const min=values.reduce((a,b)=>Math.min(a,b),Infinity),max=values.reduce((a,b)=>Math.max(a,b),-Infinity),pad=(max-min||Math.max(Math.abs(max)*.1,1))*.15;
 return {min:min-pad,max:max+pad};
}
