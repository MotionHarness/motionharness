import { BASIC_AXES,basicTransformValue,type BasicProperty,type BasicTransformValue,type TransformOffset } from '@motionharness/sdk/basic-properties';
import type { CompositionSchema } from '@motionharness/sdk';
import { evaluateInstanceValues,instanceLocalTime,type CompositionDocument } from '@motionharness/core/composition';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
export function basicBindings(document:CompositionDocument,schema:CompositionSchema,id:string):Partial<Record<BasicProperty,string>>|undefined{
 const instance=document.instances[id];if(!instance)return;
 const mapping=Object.fromEntries(Object.entries(schema.components[instance.componentId].parameters).filter(([,field])=>field.basicProperty).map(([name,field])=>[field.basicProperty!,name]));
 return BASIC_AXES.every(axis=>mapping[axis])?mapping:undefined;
}
export function evaluatedBasicTransform(document:CompositionDocument,schema:CompositionSchema,id:string,time:number){
 const bindings=basicBindings(document,schema,id);if(!bindings)throw new Error('This component has no independent basic transform');
 return basicTransformValue(evaluateInstanceValues(document.instances[id],schema,instanceLocalTime(document,schema,id,time)),bindings);
}
/** Canvas gestures operate on the visible pose. Persist only changed base axes;
 * the presentation offset captured at pointer-down must never become a key. */
export function basicTransformEdits(instanceId:string,bindings:Partial<Record<BasicProperty,string>>,origin:BasicTransformValue,value:BasicTransformValue,time:number,offset:TransformOffset={}):CompositionOperation[]{
 return Object.entries(bindings).flatMap(([axis,parameter])=>{
  const next=value[axis as BasicProperty],previous=origin[axis as BasicProperty];
  if(next===undefined||next===previous)return [];
  const saved=typeof next==='number'&&(axis==='x'||axis==='y'||axis==='rotation')?next-(offset[axis]??0):next;
  return [{type:'edit' as const,instanceId,parameter,value:saved,time}];
 });
}

/** Resize the explicitly authored box; scaling remains a separate pair of tracks. */
export function basicSizeEdits(document:CompositionDocument,schema:CompositionSchema,id:string,parameter:string,value:unknown,time:number):CompositionOperation[]{
 const bindings=basicBindings(document,schema,id),axis=schema.components[document.instances[id].componentId].parameters[parameter].basicProperty;
 if(!bindings||!['width','height'].includes(axis??'')||typeof value!=='number')return [{type:'edit',instanceId:id,parameter,value:value as import('@motionharness/sdk').EditableValue,time}];
 const origin=evaluatedBasicTransform(document,schema,id,time);
 if(!origin.aspectLocked||!origin.width||!origin.height)return [{type:'edit',instanceId:id,parameter,value,time}];
 const next=axis==='width'?{...origin,width:value,height:origin.height*value/origin.width}:{...origin,height:value,width:origin.width*value/origin.height};
 return basicTransformEdits(id,bindings,origin,next,time);
}

/** Resolve the editable companion once for both linked edits and resets. */
function scaleCompanion(document:CompositionDocument,schema:CompositionSchema,id:string,parameter:string){
 const instance=document.instances[id],component=schema.components[instance.componentId];
 const axis=component.parameters[parameter].basicProperty;
 if(axis!=='scaleX'&&axis!=='scaleY')return undefined;
 const companion=Object.entries(component.parameters).find(([,field])=>field.basicProperty===(axis==='scaleX'?'scaleY':'scaleX'))?.[0];
 if(!companion||Object.values(component.outputs??{}).some(output=>output.parameter===companion)&&!instance.drivers?.[companion])return undefined;
 return companion;
}

/** Linked scale edits share one batch/undo and use the evaluated ratio at the playhead. */
export function basicParameterEdits(document:CompositionDocument,schema:CompositionSchema,id:string,parameter:string,value:unknown,time:number,scaleLinked=false):CompositionOperation[]{
 const edits=basicSizeEdits(document,schema,id,parameter,value,time);
 const companion=scaleLinked&&typeof value==='number'?scaleCompanion(document,schema,id,parameter):undefined;
 if(!companion||typeof value!=='number')return edits;
 const values=evaluateInstanceValues(document.instances[id],schema,instanceLocalTime(document,schema,id,time));
 const origin=Number(values[parameter]),other=Number(values[companion]);
 if(origin===0){
  if(value!==0)throw new Error('Cannot preserve a scale ratio from zero. Unlink the scale axes to edit them independently, or reset the scale.');
  return edits;
 }
 return [...edits,{type:'edit',instanceId:id,parameter:companion,value:other*value/origin,time}];
}

/** Reset linked axes to each channel's source default in a single reset operation. */
export function basicParameterResetTargets(document:CompositionDocument,schema:CompositionSchema,id:string,parameter:string,scaleLinked=false){
 const targets=[{instanceId:id,parameter}];
 const companion=scaleLinked?scaleCompanion(document,schema,id,parameter):undefined;
 if(companion)targets.push({instanceId:id,parameter:companion});
 return targets;
}
