import type { AnimationLoop,CompositionSchema,ParameterEasing } from '@motionharness/sdk';
import { effectParameter,type EffectTrack,type EffectInstance,type EffectSpec,type EffectValue } from '@motionharness/sdk/effects';
import { mapAnimationTime } from '@motionharness/sdk/loop';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';
import { evaluateKeyframes } from './keyframes.js';
export function evaluateEffectStack(effects:readonly EffectInstance[],time:number):EffectInstance[]{
 const result=structuredClone(effects) as EffectInstance[];
 for(const effect of result)for(const [name,track] of Object.entries(effect.tracks??{}) as [string,EffectTrack][]){
  const parameter=effectParameter(effect.type,name),t=mapAnimationTime(time,track.loop);
  const value=parameter.kind==='number'||parameter.kind==='color'?evaluateKeyframes(track.keyframes,t):(track.keyframes.findLast(key=>key.time<=t)??track.keyframes[0]).value;
  if(name==='enabled')effect.enabled=value as boolean;else if(name==='intensity'&&effect.type!=='blend-mode')effect.intensity=value as number;else (effect.params as Record<string,EffectValue>)[name]=value as EffectValue;
 }
 return result;
}
export interface EffectEditRequest{
 instanceId:string;parameter:string;effectId?:string;
 operation:'add'|'duplicate'|'remove'|'move'|'set'|'keyframe-set'|'keyframe-remove'|'keyframe-edit'|'loop';
 effect?:EffectSpec;index?:number;name?:string;value?:EffectValue;time?:number;keyframeId?:string;easing?:ParameterEasing;loop?:AnimationLoop|null;
 expectedRevision:number;
}
export function editCompositionEffects(document:CompositionDocument,schema:CompositionSchema,request:EffectEditRequest):CompositionDocument{
  return kernelEdit("effects", document, schema, request);
}
