import {evaluateTimeRemap,resolveVideoTime,type VideoBinding,type AssetReference,type AudioBinding,type Composition,type CompositionSchema} from '@motionharness/sdk';
import {mapAnimationTime} from '@motionharness/sdk/loop';
import {evaluateKeyframes} from './keyframes.js';
import {compositionInstanceOwners,evaluateInstanceValues,isComputedParameter,type CompositionDocument,type CompositionInstance} from './document.js';
import {compositionDefinitions} from './definitions.js';
import {createComputedEvaluator} from './computed.js';
export interface InstanceClock{time:number;input:number;elapsed:number;active:boolean}
export function compileInstanceClock(document:CompositionDocument,schema:CompositionSchema,id:string,owners=compositionInstanceOwners(document,schema)){
 const chain:CompositionInstance[]=[];
 for(let at:string|undefined=id;at;at=owners.get(at))chain.unshift(document.instances[at]);
 return (project:number):InstanceClock=>{let time=project,input=time,elapsed=time,active=true;
  for(const instance of chain){elapsed=time-instance.timing.start;input=elapsed+(instance.timing.offset??0);active=active&&elapsed>=0&&(instance.timing.duration===undefined||elapsed<instance.timing.duration);time=evaluateTimeRemap(input,instance.timeRemap);}
  return {time,input,elapsed,active};
 };
}
export function parameterValueReader(document:CompositionDocument,schema:CompositionSchema,id:string,binding:AudioBinding|VideoBinding,composition?:Composition<any>){
 const instance=document.instances[id];
 const computed=Object.values(binding).some(field=>isComputedParameter(instance,schema,field));
 const definition=computed&&composition?compositionDefinitions(composition).get(instance.componentId):undefined;
 if(computed&&!definition)throw new Error('Audio computed parameters require the composition definitions');
 const evaluator=definition?createComputedEvaluator(instance,schema,definition,id):undefined;
 // Audio readers sample immutable tracks many thousands of times. Prepare the
 // numeric key list once, rather than copying every key for every PCM sample.
 const numbers=new Map(Object.entries(instance.tracks).filter(([field])=>schema.components[instance.componentId].parameters[field].kind==='number').map(([field,track])=>[field,track.keyframes.map(key=>({...key,value:key.value as number}))]));
 let cachedTime=NaN,cachedValues:Record<string,unknown>={};
 return (field:string,time:number):unknown=>{
  if(evaluator){if(time!==cachedTime){cachedValues=evaluator.values(time);cachedTime=time;}return cachedValues[field];}
  const track=instance.tracks[field];if(!track)return instance.values[field];
  if(numbers.has(field))return evaluateKeyframes(numbers.get(field)!,mapAnimationTime(time,track.loop));
  if(time!==cachedTime){cachedValues=evaluateInstanceValues(instance,schema,time);cachedTime=time;}return cachedValues[field];
 };
}
export function createAudioSourceClock(document:CompositionDocument,schema:CompositionSchema,id:string,composition?:Composition<any>){
 const instance=document.instances[id],binding=schema.components[instance.componentId].audio;
 if(!binding)throw new Error('Expected an audio instance');
 const instanceClock=compileInstanceClock(document,schema,id),value=parameterValueReader(document,schema,id,binding,composition);
 const mediaId=instance.linkedVideo?compositionInstanceOwners(document,schema).get(id)!:id;
 const mediaInstance=document.instances[mediaId],mediaBinding=instance.linkedVideo?schema.components[mediaInstance.componentId].video!:binding;
 const mediaValue=instance.linkedVideo?parameterValueReader(document,schema,mediaId,mediaBinding,composition):value;
 const mediaClock=instance.linkedVideo?compileInstanceClock(document,schema,mediaId):instanceClock;
 const clock=instance.linkedVideo?mediaClock:instanceClock;
 const reference=mediaInstance.values[mediaBinding.asset] as AssetReference;
 const parametersAt=(time:number)=>{const local=mediaClock(time).time;const read=(role:keyof VideoBinding,fallback:unknown)=>mediaBinding[role]?mediaValue(mediaBinding[role]!,local):fallback;
  return {local,startFrom:read('startFrom',0) as number,playbackRate:read('playbackRate',1) as number,holdAt:read('hold',false)?read('holdAt',0) as number:undefined,loop:read('loop',false)===true};
 };
 const unloopedSourceTime=(time:number)=>{const params=parametersAt(time);
  const position=reference.kind==='video'?resolveVideoTime(params.local,params):params.holdAt??(params.startFrom+params.local*params.playbackRate);
  if(!Number.isFinite(position))throw new Error('Audio source time must be finite');return position;
 };
 return {clock,value,binding,reference,mediaId,mediaBinding,mediaInstance,parametersAt,unloopedSourceTime,stream:binding.stream?instance.values[binding.stream] as number:0,
  sourceTime(time:number,duration?:number){const params=parametersAt(time),position=unloopedSourceTime(time);
   if(params.loop){if(!duration||!Number.isFinite(duration))throw new Error('Looped sound requires its original media duration');const remainder=position%duration;return remainder<0?remainder+duration:remainder;}
   return position;
  },
 };
}

export {isAudioSourceHeld} from './audio-mixer.js';
