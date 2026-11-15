import type { Composition, CompositionSchema, EditableValue } from '@motionharness/sdk';
import { compositionDefinitions } from './definitions.js';
import { createComputedEvaluator } from './computed.js';
import { instanceLocalTime, isComputedParameter, validateCompositionDocument, type CompositionDocument } from './document.js';
export interface BakeRequest { targets: readonly {instanceId:string;output:string}[]; start:number;end:number;sampleRate?:number;expectedRevision:number }
export interface BakedSamples { instanceId:string;output:string;values:EditableValue[] }
export function planCompositionBake(document:CompositionDocument,schema:CompositionSchema,request:BakeRequest){
 validateCompositionDocument(document,schema);
 if(request.expectedRevision!==document.revision)throw new Error('Document changed; inspect before baking');
 const rate=request.sampleRate??60;
 if(!Array.isArray(request.targets)||!request.targets.length||request.targets.length>128||![request.start,request.end,rate].every(Number.isFinite)||request.start<0||request.end<=request.start||request.end>document.settings.duration||rate<=0)throw new Error('Invalid bake targets or sampling range');
 const identities=new Set<string>();
 for(const target of request.targets){
  const instance=target&&Object.hasOwn(document.instances,target.instanceId)?document.instances[target.instanceId]:undefined;
  const outputs=instance&&schema.components[instance.componentId].outputs;
  const output=outputs&&Object.hasOwn(outputs,target.output)?outputs[target.output]:undefined;
  const key=JSON.stringify([target?.instanceId,target?.output]);
  if(!instance||!output||identities.has(key)||!isComputedParameter(instance,schema,output.parameter))throw new Error('Bake requires unique active named outputs; reset independent outputs before rebaking');
  identities.add(key);
 }
 const steps=Math.ceil((request.end-request.start)*rate);
 if(!Number.isSafeInteger(steps)||(steps+1)*request.targets.length>100000)throw new Error('Bake exceeds 100000 candidate keys; reduce range or sample rate');
 const times=[request.start];for(let i=1;i<steps;i++)times.push(request.start+i/rate);times.push(request.end);
 if(times.some((time,index)=>!Number.isFinite(time)||index>0&&time<=times[index-1]))throw new Error('Bake sampling exceeds time precision');
 return times;
}
/** Invoked only inside the fixed-source Runtime realm, not during daemon persistence. */
export function sampleCompositionOutputs(composition:Composition<any>,schema:CompositionSchema,document:CompositionDocument,request:BakeRequest):BakedSamples[]{
 const times=planCompositionBake(document,schema,request),definitions=compositionDefinitions(composition);
 return request.targets.map(target=>{
  const instance=document.instances[target.instanceId],component=definitions.get(instance.componentId)!,parameter=schema.components[instance.componentId].outputs![target.output].parameter;
  const evaluator=createComputedEvaluator(instance,schema,component,target.instanceId);
  return {...target,values:times.map(time=>{
   const localTime=instanceLocalTime(document,schema,target.instanceId,time),values=evaluator.values(localTime);
   return structuredClone(values[parameter]) as EditableValue;
  })};
 });
}
/** Host checks the complete sample envelope and commits keys plus driver switch
 * as one candidate. Never modify source or infer a JSX expression. */
