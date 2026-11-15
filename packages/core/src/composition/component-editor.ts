import {attachedInstanceReferences} from './document.js';
import { evaluateTimeRemap } from "@motionharness/sdk";
import {resolveCompositionKeyframeSelection} from "./keyframe-selection.js";
import {createElement} from 'react';
import type {Composition,CompositionSchema,ComponentCommand,InstanceReference,ParameterSchema,EditableValue,ControlFieldOptions} from '@motionharness/sdk';
import {compositionDefinitions} from './definitions.js';
import {evaluateComputedValues} from './computed.js';
import {isComputedParameter,instanceLocalTime,validateCompositionDocument,type CompositionDocument} from './document.js';
import type {CompositionOperation} from './batch.js';
export interface ComponentEditorRequest {instanceId:string;time:number;expectedRevision:number}
export interface ComponentActionRequest extends ComponentEditorRequest {action:string}
export interface ComponentControlRequest extends ComponentEditorRequest {control:string}
export interface BoundControlRequest extends ComponentControlRequest {expectedBuildId:string}
function freeze(value:unknown):void{if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}}
function editorScope(document:CompositionDocument,schema:CompositionSchema,request:ComponentEditorRequest,bindings?:readonly string[]){
 validateCompositionDocument(document,schema);
 if(request.expectedRevision!==document.revision)throw new Error('Component edit version changed');
 if(!Number.isFinite(request.time)||request.time<0||request.time>document.settings.duration||!Object.hasOwn(document.instances,request.instanceId))throw new Error('Invalid component edit target/time');
 const parents=new Map<string,string|undefined>();
 function visit(id:string,parent?:string){parents.set(id,parent);const instance=document.instances[id];for(const [name,field] of Object.entries(schema.components[instance.componentId].parameters)){
  if(id===request.instanceId&&bindings&&!bindings.includes(name))continue;
  const refs=field.kind==='component'?[instance.values[name] as InstanceReference]:field.kind==='component-list'?instance.values[name] as InstanceReference[]:[];for(const ref of refs)visit(ref.$instance,id);
 }if(id!==request.instanceId||!bindings)for(const ref of attachedInstanceReferences(instance))visit(ref.$instance,id);
 }visit(request.instanceId);
 // Commands need ownership checks only. Author reads resolve each scoped clock
 // once, sharing ancestor results without searching the whole scene per child.
 let times:Map<string,number>|undefined;
 function localTime(id:string):number{
  times??=new Map<string,number>();const cached=times.get(id);if(cached!==undefined)return cached;
  const parent=parents.get(id),timing=document.instances[id].timing;
  const time=parent===undefined?instanceLocalTime(document,schema,id,request.time):evaluateTimeRemap(localTime(parent)-timing.start+(timing.offset??0),document.instances[id].timeRemap);
  times.set(id,time);return time;
 }
 return {localTime,check(id:unknown,parameter?:unknown){if(typeof id!=='string'||!parents.has(id))throw new Error('Component operation escapes its owned scope');if(parameter!==undefined&&(typeof parameter!=='string'||id===request.instanceId&&bindings&&!bindings.includes(parameter)))throw new Error('Control operation targets an unbound parameter');}};
}
export function normalizeComponentCommands(document:CompositionDocument,schema:CompositionSchema,request:ComponentEditorRequest,commands:readonly ComponentCommand[],bindings?:readonly string[]):CompositionOperation[]{
 const scope=editorScope(document,schema,request,bindings);
 if(!Array.isArray(commands)||commands.length>128)throw new Error('Component must return at most 128 semantic operations');
 return commands.map(command=>{
  if(!command||typeof command!=='object'||Object.hasOwn(command,'expectedRevision')||Object.hasOwn(command,'expectedBuildId')||Object.hasOwn(command,'origin'))throw new Error('Invalid component operation/version override');
  const op=structuredClone(command) as Record<string,any>;
  if(['edit','keyframe/set','keyframe/remove','keyframe/edit','keyframe/loop','geometry','effects','table','sequence'].includes(op.type)){
   op.instanceId??=request.instanceId;if(op.channel==='time-remap'&&bindings&&op.instanceId===request.instanceId)throw new Error('A parameter control cannot change its own instance timing');scope.check(op.instanceId,op.parameter);if(op.time===undefined&&['edit','keyframe/set','keyframe/remove','geometry','effects'].includes(op.type))op.time=request.time;
  }else if(op.type==='keyframes/selection'){const targets=op.operation==='paste'?op.keyframes:resolveCompositionKeyframeSelection(document,{...op,keys:op.keys},schema);if(!Array.isArray(targets)||!targets.length)throw new Error('Select or paste at least one keyframe');for(const key of targets){if(key.channel==='time-remap'&&bindings&&key.instanceId===request.instanceId)throw new Error('A parameter control cannot change its own instance timing');scope.check(key.instanceId,key.parameter);}if(op.time===undefined&&op.operation!=='paste')op.time=request.time;}else if(op.type==='list'){op.ownerId??=request.instanceId;scope.check(op.ownerId,op.parameter);}
  else if(op.type==='timing'||op.type==='time-remap'||op.type==='time-remap/stretch'||op.type==='time-remap/retime'){scope.check(op.instanceId);if(bindings&&op.instanceId===request.instanceId)throw new Error('A parameter control cannot change its own instance timing');}
  else if(op.type==='stagger'){if(!Array.isArray(op.instanceIds))throw new Error('Stagger requires instance IDs');for(const id of op.instanceIds){scope.check(id);if(bindings&&id===request.instanceId)throw new Error('Control timing scope violation');}}
  else if(op.type==='reset'){
   if(op.settings!==undefined)throw new Error('Component edits cannot reset project settings');
   if(op.parameters!==undefined){if(!Array.isArray(op.parameters))throw new Error('Invalid reset targets');for(const target of op.parameters){target.instanceId??=request.instanceId;scope.check(target.instanceId,target.parameter);}}
   if(op.timings!==undefined){if(!Array.isArray(op.timings))throw new Error('Invalid reset timing targets');for(const id of op.timings){scope.check(id);if(bindings&&id===request.instanceId)throw new Error('Control timing scope violation');}}
  }else throw new Error(`Unsupported component operation: ${op.type}`);
  return op as CompositionOperation;
 });
}
function contextFor(composition:Composition<any>,schema:CompositionSchema,document:CompositionDocument,request:ComponentEditorRequest,bindings?:readonly string[]){
 const scope=editorScope(document,schema,request,bindings),definitions=compositionDefinitions(composition),snapshots=new Map<string,Record<string,unknown>>();
 const read=(reference:InstanceReference)=>{
  scope.check(reference?.$instance);const cached=snapshots.get(reference.$instance);if(cached)return cached;const instance=document.instances[reference.$instance],component=definitions.get(instance.componentId)!;
  const time=scope.localTime(reference.$instance),values=evaluateComputedValues(instance,schema,component,reference.$instance,time);
  freeze(values);snapshots.set(reference.$instance,values);return values;
 };
 const values=read({$instance:request.instanceId}),time=scope.localTime(request.instanceId);
 return {scope,values,context:Object.freeze({instanceId:request.instanceId,time,projectTime:request.time,read}),component:definitions.get(document.instances[request.instanceId].componentId)!};
}
export function evaluateComponentAction(composition:Composition<any>,schema:CompositionSchema,document:CompositionDocument,request:ComponentActionRequest):CompositionOperation[]{
 const {values,context,component}=contextFor(composition,schema,document,request);
 const actions=component.definition.actions;
 if(!actions||!Object.hasOwn(actions,request.action)||!Object.hasOwn(schema.components[component.definition.id].actions??{},request.action))throw new Error('Unknown component action');
 return normalizeComponentCommands(document,schema,request,actions[request.action].run(values,context));
}
/** Resolve a view-only destination using the control's existing parameter scope. */
export function resolveControlProTarget(document:CompositionDocument,schema:CompositionSchema,request:BoundControlRequest,reference:InstanceReference,parameter?:string) {
 const instance=document.instances[request.instanceId],control=instance&&schema.components[instance.componentId].controls?.[request.control];
 if(!control)throw new Error('Control navigation is no longer available');
 const scope=editorScope(document,schema,request,control.parameters);
 scope.check(reference?.$instance,parameter);
 if(parameter!==undefined&&!Object.hasOwn(schema.components[document.instances[reference.$instance].componentId].parameters,parameter))throw new Error(`Unknown field: ${parameter}`);
 return {instanceId:reference.$instance,parameter};
}
/** Backend binding for future UI placement. Rendering and writes use separate
 * ports; the host must apply the bound revision/schema checks before persistence. */
/** Studio services a bound control may call. */
export interface ComponentControlPort {locale?:string;openPro?(request:BoundControlRequest,target:{instanceId:string;parameter?:string}):Promise<void>;renderField?(reference:InstanceReference,name:string,parameter:ParameterSchema,value:unknown,readonly:boolean,onChange:(value:EditableValue)=>Promise<void>,targets:readonly {instanceId:string;parameter:string}[]):import("react").ReactNode;onError?(error:unknown):void;commit(request:BoundControlRequest,commands:readonly ComponentCommand[]):Promise<void>;invoke(request:ComponentActionRequest & {expectedBuildId:string}):Promise<void>}
export function createComponentControl(composition:Composition<any>,schema:CompositionSchema,document:CompositionDocument,request:BoundControlRequest,port:ComponentControlPort){
 const instance=document.instances[request.instanceId],controls=instance&&schema.components[instance.componentId].controls,metadata=controls&&Object.hasOwn(controls,request.control)?controls[request.control]:undefined;if(!metadata)throw new Error('Unknown component control');
 const {scope,values,context,component}=contextFor(composition,schema,document,request,metadata.parameters),control=component.definition.controls?.[request.control];if(!control)throw new Error('Control implementation is unavailable');
 const fixed=Object.freeze({...request});
 return createElement(control.component,{...context,values,locale:port.locale,readonlyParameters:Object.keys(schema.components[instance.componentId].parameters).filter(name=>isComputedParameter(instance,schema,name)),
  renderField:(reference:InstanceReference,name:string,options:ControlFieldOptions={})=>{
   const bindings=[{reference,parameter:name},...(options.linked??[])];
   const targets=[...new Map(bindings.map(binding=>{
    scope.check(binding.reference?.$instance,binding.parameter);
    const id=binding.reference.$instance,target=document.instances[id],fields=schema.components[target.componentId].parameters;
    if(!Object.hasOwn(fields,binding.parameter))throw new Error(`Unknown field: ${binding.parameter}`);
    return [JSON.stringify([id,binding.parameter]),{instanceId:id,parameter:binding.parameter}];
   })).values()];
   const field=schema.components[document.instances[reference.$instance].componentId].parameters[name];
   const readonly=targets.some(target=>isComputedParameter(document.instances[target.instanceId],schema,target.parameter));
   if(!port.renderField)throw new Error('This host does not provide native parameter fields');
   return port.renderField(reference,name,options.label===undefined?field:{...field,label:options.label,labelTranslations:undefined},context.read(reference)[name],readonly,async value=>{
    const normalized=normalizeComponentCommands(document,schema,fixed,targets.map(target=>({type:'edit',...target,value})),metadata.parameters);
    await port.commit(fixed,normalized as ComponentCommand[]);
   },targets);
  },
  openPro:async(reference:InstanceReference,parameter?:string)=>{
   if(!port.openPro)throw new Error('This host does not provide PRO navigation');
   const target=resolveControlProTarget(document,schema,fixed,reference,parameter);
   await port.openPro(fixed,target);
  },
  commit:async(commands:readonly ComponentCommand[])=>{try{const normalized=normalizeComponentCommands(document,schema,fixed,commands,metadata.parameters);await port.commit(fixed,normalized as ComponentCommand[]);}catch(error){port.onError?.(error);throw error;}},
  invoke:async(action:string)=>{try{if(!Object.hasOwn(schema.components[instance.componentId].actions??{},action))throw new Error('Unknown component action');await port.invoke({...fixed,action});}catch(error){port.onError?.(error);throw error;}},
 });
}
