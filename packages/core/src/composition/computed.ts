import { measureMetric } from "../performance.js";
declare const __MH_PERF__: boolean;
import type { ComponentDefinition, CompositionSchema } from '@motionharness/sdk';
import { evaluateInstanceNumber, evaluateInstanceValues, isComputedParameter, type CompositionInstance, type ParameterValue } from './document.js';
function freeze(value:unknown):void {if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}}
function retain<K,V>(cache:Map<K,V>,key:K,value:V,limit:number):V {
 if(cache.size>=limit)cache.delete(cache.keys().next().value!);
 cache.set(key,value);return value;
}
/** Host-owned evaluator for one immutable instance/schema/source snapshot.
 * Discard it when any input changes. Bounded caches only avoid repeated sampling;
 * a fresh evaluator and a warmed evaluator always describe the same trajectory. */
export function createComputedEvaluator(instance:CompositionInstance,schema:CompositionSchema,component:ComponentDefinition<any>,instanceId:string){
 const fields=schema.components[instance.componentId].parameters,declarations=schema.components[instance.componentId].outputs??{};
 const byParameter=new Map(Object.entries(declarations).map(([name,output])=>[output.parameter,name]));
 const bases=new Map<number,Record<string,ParameterValue>>(),numbers=new Map<string,Map<number,number>>(),visiting=new Set<string>();
 const baseAt=(time:number)=>{
  if(!Number.isFinite(time))throw new Error('Computed time must be finite');
  const found=bases.get(time);if(found)return found;
  const base=evaluateInstanceValues(instance,schema,time);freeze(base);return retain(bases,time,base,8);
 };
 function read(parameter:string,time:number,memo:Map<string,Map<number,ParameterValue>>):ParameterValue {
  if(!Number.isFinite(time)||!Object.hasOwn(fields,parameter))throw new Error(`Cannot sample parameter: ${parameter}`);
  const name=byParameter.get(parameter),active=name!==undefined&&isComputedParameter(instance,schema,parameter);
  // Static numeric fields need neither a full instance snapshot nor a cache.
  if(!active&&fields[parameter].kind==='number'&&!instance.tracks[parameter])return instance.values[parameter];
  const visited=memo.get(parameter);if(visited?.has(time))return visited.get(time)!;
  const cached=numbers.get(parameter);if(cached?.has(time))return cached.get(time)!;
  let value:ParameterValue;
  if(!active){value=fields[parameter].kind==='number'?evaluateInstanceNumber(instance,schema,parameter,time):baseAt(time)[parameter];}
  else {
   if(visiting.has(name))throw new Error(`Computed dependency cycle at ${name}`);
   visiting.add(name);
   try {
    const output=declarations[name],declared=component.definition.outputs?.[name];
    if(!declared||declared.parameter!==output.parameter)throw new Error(`Computed declaration changed: ${name}`);
    const input=structuredClone(baseAt(time)),dependencies=new Set(output.dependencies??[]);
    for(const dependency of dependencies)input[dependency]=structuredClone(read(dependency,time,memo));
    freeze(input);
    value=declared.evaluate(input,Object.freeze({instanceId,time,sampleNumber:(source:string,localTime:number)=>{
     if(!dependencies.has(source))throw new Error(`Computed ${name} must declare ${source} in dependencies before sampling it`);
     if(fields[source]?.kind!=='number')throw new Error(`Cannot sample numeric parameter: ${source}`);
     const sampled=read(source,localTime,memo);
     return sampled as number;
    }}));
    if(value&&typeof value==='object'){value=structuredClone(value);freeze(value);}
   } catch(error){throw new Error(`Computed ${name} failed: ${error instanceof Error?error.message:String(error)}`);}
   finally {visiting.delete(name);}
  }
  // All output types share dependency deduplication during one evaluation.
  // Keep the persistent cache intact while a response scans from its start:
  // evicting as we read would discard the very next samples in a long scan.
  const samples=visited??new Map<number,ParameterValue>();memo.set(parameter,samples);samples.set(time,value);
  return value;
 }
 return {
  values(time:number):Record<string,ParameterValue>{
   if(!Object.keys(declarations).length)return evaluateInstanceValues(instance,schema,time);
   const memo=new Map<string,Map<number,ParameterValue>>();
   const values=structuredClone(baseAt(time));
   for(const output of Object.values(declarations))if(isComputedParameter(instance,schema,output.parameter))values[output.parameter]=structuredClone(read(output.parameter,time,memo));
   // Only a successful complete evaluation publishes samples. Retained memory
   // remains bounded; temporary work is released when this evaluation returns.
   for(const [parameter,samples] of memo){
    let cache=numbers.get(parameter);
    for(const [sampleTime,value] of samples)if(typeof value==='number'){
     if(!cache){cache=new Map<number,number>();numbers.set(parameter,cache);}
     cache.set(sampleTime,value);
    }
    if(cache)while(cache.size>2048)cache.delete(cache.keys().next().value!);
   }
   return values;
  },
 };
}

/** One-shot evaluation for component inspection. Preview and bake retain an
 * evaluator for their immutable document snapshot, never across source/data edits. */
export function evaluateComputedValues(instance:CompositionInstance,schema:CompositionSchema,component:ComponentDefinition<any>,instanceId:string,time:number) {
 const evaluate=()=>createComputedEvaluator(instance,schema,component,instanceId).values(time);
 if(typeof __MH_PERF__!=="undefined"&&__MH_PERF__)return measureMetric("runtime.values",evaluate);
 return evaluate();
}
