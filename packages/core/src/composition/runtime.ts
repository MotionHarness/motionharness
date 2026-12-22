import {attachedInstanceReferences} from './document.js';
import { measureMetric } from "../performance.js";
declare const __MH_PERF__: boolean;
import { CompositionStackingBoundary } from "./stacking.js";
import {evaluateCompositionCamera,cameraStyle} from "./camera.js";
import type { GeometryValue } from "@motionharness/sdk/geometry";
import { createComputedEvaluator } from "./computed.js";
import { createElement, useMemo, memo } from "react";
import type { ReactNode } from "react";
import { compositionDefinitions } from "./definitions.js";
import { RuntimeProvider } from "@motionharness/sdk/host";
import { evaluateTimeRemap } from "@motionharness/sdk";
import type { ComponentDefinition, Composition, CompositionSchema, InstanceSnapshot, InstanceReference, TransformValue } from "@motionharness/sdk";
import type { AuthoringRuntime, Viewport3DHost } from '@motionharness/sdk/host';
import { isComputedParameter, validateCompositionDocument, type CompositionDocument } from "./document.js";
import type { CompositionFrameScope } from "./frames.js";
import { useMhRenderPixelRatio } from "../graphics/resolution.js";
import type { CompositionResources } from "./resources.js";

function CompositionViewImpl({ composition, schema, document, time, resources, frames, nativeVideoPlaying, viewport3d }: {
  composition: Composition<any>; schema: CompositionSchema; document: CompositionDocument; time: number; resources?: CompositionResources; frames?: CompositionFrameScope; nativeVideoPlaying?: boolean; viewport3d?: Viewport3DHost;
}) {
  const pixelRatio = useMhRenderPixelRatio() ?? 1;
  const uninterruptedClock = useMemo(() => !Object.values(document.instances).some(instance => instance.timeRemap), [document]);
  const frameToken=useMemo(()=>({}),[composition,schema,document,time,pixelRatio,nativeVideoPlaying]);
  if (!Number.isFinite(time)) throw new Error("MotionHarness time must be finite");
  if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) measureMetric("runtime.validate", () => validateCompositionDocument(document, schema));
  else validateCompositionDocument(document, schema);
  const definitions = typeof __MH_PERF__ !== "undefined" && __MH_PERF__
    ? measureMetric("runtime.definitions", () => compositionDefinitions(composition))
    : compositionDefinitions(composition);
  const evaluators=useMemo(()=>new Map<string,ReturnType<typeof createComputedEvaluator>>(),[composition,schema,document]);
  const valuesAt=(id:string,localTime:number)=>{
    let evaluator=evaluators.get(id);
    if(!evaluator){evaluator=createComputedEvaluator(document.instances[id],schema,definitions.get(document.instances[id].componentId)!,id);evaluators.set(id,evaluator);}
    if(typeof __MH_PERF__!=="undefined"&&__MH_PERF__)return measureMetric("runtime.values",()=>evaluator.values(localTime));
    return evaluator.values(localTime);
  };
  const snapshots=new Map<string,InstanceSnapshot>(),clocks=new Map<string,{time:number;visible:boolean}>();
  function readInstance(reference:InstanceReference):InstanceSnapshot {
    if(!reference||!Object.hasOwn(document.instances,reference.$instance))throw new Error('Instance reference does not belong to this Scene');
    if(!clocks.size){
      const visit=(id:string,parentTime:number,parentVisible:boolean)=>{
        const instance=document.instances[id],elapsed=parentTime-instance.timing.start,localTime=evaluateTimeRemap(elapsed+(instance.timing.offset??0),instance.timeRemap);
        const visible=parentVisible&&instance.visible!==false&&elapsed>=0&&(instance.timing.duration===undefined||elapsed<instance.timing.duration);
        clocks.set(id,{time:localTime,visible});
        for(const child of attachedInstanceReferences(instance))visit(child.$instance,localTime,visible);
        for(const [name,field]of Object.entries(schema.components[instance.componentId].parameters)){
          const refs=field.kind==='component'?[instance.values[name] as InstanceReference]:field.kind==='component-list'?instance.values[name] as InstanceReference[]:[];
          for(const child of refs)visit(child.$instance,localTime,visible);
        }
      };visit(document.rootInstanceId,time,true);
    }
    const cached=snapshots.get(reference.$instance);if(cached)return cached;
    const clock=clocks.get(reference.$instance),instance=document.instances[reference.$instance],component=definitions.get(instance.componentId);
    if(!clock||!component)throw new Error('Only declared component instances have readable snapshots');
    const values=valuesAt(reference.$instance,clock.time);
    const freeze=(value:unknown):void=>{if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}};freeze(values);
    const snapshot=Object.freeze({...clock,values});snapshots.set(reference.$instance,snapshot);return snapshot;
  }
  function renderInstance(reference: InstanceReference, parentTime: number, environment?:Parameters<AuthoringRuntime['renderInstance']>[2]): ReactNode {
    const instance = document.instances[reference.$instance];
    if (!instance) throw new Error(`Unknown instance: ${reference.$instance}`);
    if (instance.visible === false) return null;
    const elapsed = parentTime - instance.timing.start, localTime = evaluateTimeRemap(elapsed + (instance.timing.offset ?? 0), instance.timeRemap);
    if (elapsed < 0 || instance.timing.duration !== undefined && elapsed >= instance.timing.duration) return null;
    const component = definitions.get(instance.componentId);
    if (!component) throw new Error(`Unknown component: ${instance.componentId}`);
    const values = valuesAt(reference.$instance,localTime);
    const sampleNumber = (parameter: string, time: number) => {
      const parameters = schema.components[instance.componentId].parameters;
      if (!Number.isFinite(time) || !Object.hasOwn(parameters,parameter) || parameters[parameter].kind !== 'number') throw new Error(`Cannot sample numeric parameter: ${parameter}`);
      const sampled = valuesAt(reference.$instance,time);
      return sampled[parameter] as number;
    };
    const numericAnimations = Object.fromEntries(Object.entries(schema.components[instance.componentId].parameters).filter(([, field]) => field.kind === "number" && field.animatable).map(([name]) => [name, { value: values[name] as number, animated: Boolean(instance.tracks[name]) }]));
    const authored = createElement(component, values);
    const content = instance.elements?.length ? createElement('div', {
      'data-mh-canvas-content':'', style:{position:'relative',width:document.settings.width,height:document.settings.height,overflow:'hidden',isolation:'isolate'},
    }, createElement('div',{style:{position:'absolute',inset:0,zIndex:0}},authored),
    createElement('div',{'data-mh-canvas-elements':'',style:{position:'absolute',inset:0,zIndex:1,pointerEvents:'none'}},
      ...instance.elements.map(child=>renderInstance(child,localTime)))) : authored;
    const layerIndex = document.layerOrder?.indexOf(reference.$instance) ?? -1;
    return createElement(RuntimeProvider, { value: { time: localTime, frameToken, renderInstance, readInstance, renderer:environment?.renderer, instanceId: reference.$instance, definitionId: instance.componentId, instanceEntry: true, readonlyParameters: Object.keys(schema.components[instance.componentId].parameters).filter(name=>isComputedParameter(instance,schema,name)), numericAnimations, parameterKinds:Object.fromEntries(Object.entries(schema.components[instance.componentId].parameters).map(([name,field])=>[name,field.kind])), sampleNumber, resources, frames:environment?.frames??frames, viewport3d, settings: document.settings, pixelRatio }, key: reference.$instance }, layerIndex < 0 || environment?.renderer==='three' ? content : createElement(CompositionStackingBoundary, {order: document.layerOrder!.length-layerIndex, children: content}));
  }
  const authored = renderInstance({ $instance: document.rootInstanceId }, time);
  const content=document.cameraInstanceId?createElement('div',{'data-mh-output-frame':'',style:{position:'relative',width:document.settings.width,height:document.settings.height,overflow:'hidden'}},createElement('div',{'data-mh-camera':document.cameraInstanceId,style:{position:'absolute',inset:0,...cameraStyle(evaluateCompositionCamera(document,schema,time))}},authored)):authored;
  const variables = schema.fonts?.some(font=>font.cssVariable) ? resources?.fontVariables(schema.fonts) : undefined;
  if (schema.fonts?.some(font=>font.cssVariable) && !variables) throw new Error("Declared font CSS bindings require prepared resources");
  return variables || frames ? createElement("div", { "data-mh-scene":"", ref:(element:HTMLDivElement|null)=>frames?.bindRoot?.(element,{time,token:frameToken,fontCss:resources?.fontCss,nativeVideoPlaying: nativeVideoPlaying && uninterruptedClock}),style: { display:"contents", ...variables } }, content) : content;
}

export const CompositionView = memo(CompositionViewImpl);
