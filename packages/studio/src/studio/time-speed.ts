import {evaluateTimeRemap,type CompositionSchema} from '@motionharness/sdk';
import {compositionTimeEditCapability,retimeCompositionTime,instanceTimeInputRange,type CompositionDocument} from '@motionharness/core/composition';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
/** A percentage is meaningful only for a constant local clock slope. */
export function constantTimeSpeed(document:CompositionDocument,schema:CompositionSchema,id:string):number|undefined{
 const keys=document.instances[id].timeRemap?.keyframes;
 if(!keys)return 1;if(keys.some(key=>key.curveSlice&&key.curveSlice.scale!==0))return undefined;if(keys.length<2||keys.every(key=>key.value===keys[0].value))return 0;
 const instance=document.instances[id],offset=instance.timing.offset??0;
 const span=instance.timing.duration??((instanceTimeInputRange(document,schema,id)?.end??NaN)-offset);
 if(!Number.isFinite(span)||span<=0||keys[0].time>offset+1e-9||keys.at(-1)!.time<offset+span-1e-9)return undefined;
 const slope=(keys[1].value-keys[0].value)/(keys[1].time-keys[0].time);
 if(!Number.isFinite(slope))return undefined;
 for(let i=0;i<keys.length-1;i++)if(keys[i].easing!=='linear'||Math.abs((keys[i+1].value-keys[i].value)/(keys[i+1].time-keys[i].time)-slope)>1e-9)return undefined;
 return slope;
}
export function timeSpeedOperations(document:CompositionDocument,schema:CompositionSchema,id:string,percent:number):CompositionOperation[]{
 if(!canAdjustTimeSpeed(document,schema,id))throw new Error('片段时间由组件固定，无法编辑时间或变速。');
 if(!Number.isFinite(percent)||percent===0)throw new Error('速度必须是非零百分比；定格请使用时间曲线。');
 const rate=constantTimeSpeed(document,schema,id);if(rate===undefined||rate===0)throw new Error('当前使用变速或定格曲线，请在时间曲线中调整。');
 const next=percent/100,instance=document.instances[id],offset=instance.timing.offset??0;
 const span=instance.timing.duration??((instanceTimeInputRange(document,schema,id)?.end??NaN)-offset);
 if(!Number.isFinite(span)||span<=0)throw new Error('当前片段没有可调整的有效时长。');
 const operations:CompositionOperation[]=[];
 if(Math.sign(rate)!==Math.sign(next)){
  const remap=instance.timeRemap??retimeCompositionTime(document,schema,{instanceId:id,operation:'ensure',expectedRevision:document.revision}).instances[id].timeRemap!;
  const total=evaluateTimeRemap(offset,remap)+evaluateTimeRemap(offset+span,remap);
  operations.push({type:'time-remap',instanceId:id,remap:{...remap,keyframes:remap.keyframes.map(key=>({...key,value:total-key.value}))}});
 }
 const factor=Math.abs(rate/next);
 if(Math.abs(factor-1)>1e-12)operations.push({type:'time-remap/stretch',instanceId:id,factor});
 return operations;
}

/** Declaration ownership, independent of whether the projected drag handles are editable. */
export function canAdjustTimeSpeed(document:CompositionDocument,schema:CompositionSchema,id:string):boolean{
 return compositionTimeEditCapability(document,schema,id).editable;
}
