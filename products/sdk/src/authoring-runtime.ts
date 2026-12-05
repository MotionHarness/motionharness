import {geometryStyle,isGeometryValue,type GeometryValue} from './geometry.js';
import type {GpuFrameSession,FrameScopePort} from "./host.js";
import { BASIC_AXES, basicTransformValue, basicTransformStyle, applyTransformOffset, type TransformOffset, type BasicProperty, type BasicTransformValue } from './basic-properties.js';
import type { FontDefinition } from "./fonts.js";
import { forwardRef, Children, createContext, createElement, useContext, useLayoutEffect, useRef } from "react";
import type { Ref, CSSProperties, DependencyList, ImgHTMLAttributes, ReactElement, ReactNode, VideoHTMLAttributes } from "react";
import type { GpuGraph, GpuGraphTexture, TextureOptions, AssetReference, CanvasDraw, CanvasFrameContext, FrameContext, InstanceReference, TransformValue } from "./authoring-types.js";

import { resolveVideoTime, type VideoTimeOptions } from "./video-time.js";
import { sequenceItemProgress, validateSequenceTiming, type SequenceTiming } from "./sequence.js";

/** Host port only. The private Runtime owns document evaluation and Scene lifetime. */
export interface AuthoringRuntime {
  time: number;
  renderer?: 'dom' | 'three';
  frameToken?:object;
  instanceId?: string;
  definitionId?: string;
  instanceEntry?: boolean;
  readonlyParameters?: readonly string[];
  sampleNumber?(parameter: string, localTime: number): number;
  parameterKinds?: Readonly<Record<string,import("./authoring-types.js").ParameterKind>>;
  numericAnimations?: Readonly<Record<string, { value: number; animated: boolean }>>;
  resources?: { url(reference: AssetReference): string; fontFamily(reference: AssetReference | FontDefinition): string; isAnimatedImage?(reference:AssetReference):boolean; imageFrame?(image:HTMLImageElement,reference:AssetReference,time:number,loop:boolean,signal:AbortSignal):Promise<void>; releaseImage?(image:HTMLImageElement):void };
  frames?: FrameScopePort;
  settings?: { width: number; height: number; fps: number; duration: number };
  pixelRatio?: number;
  readInstance?(reference:InstanceReference):import("./authoring-types.js").InstanceSnapshot;
  renderInstance(reference: InstanceReference, time: number, environment?: {renderer?:'dom'|'three';frames?:FrameScopePort}): ReactNode;
}
const RuntimeContext = createContext<AuthoringRuntime | null>(null);
export function RuntimeProvider({ value, children }: { value: AuthoringRuntime; children?: ReactNode }) {
  return createElement(RuntimeContext.Provider, { value }, children);
}
/** Only a Runtime-created instance claims the editable scope. A definition
 * used as ordinary JSX inherits time, but must not edit its parent's data. */
export function DefinitionBoundary({ id, children }: { id: string; children?: ReactNode }): ReactNode {
  const runtime = useContext(RuntimeContext);
  if (!runtime) return children;
  const ownsInstance = runtime.instanceEntry && runtime.definitionId === id;
  return createElement(RuntimeProvider, { value: { ...runtime, instanceEntry: false,
    instanceId: ownsInstance ? runtime.instanceId : undefined,
    numericAnimations: ownsInstance ? runtime.numericAnimations : undefined,
    sampleNumber: ownsInstance ? runtime.sampleNumber : undefined,
    readonlyParameters: ownsInstance ? runtime.readonlyParameters : undefined,
  } }, children);
}
function useRuntime(): AuthoringRuntime {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error("MotionHarness time and editable instances require a running Composition");
  return runtime;
}
/** For official renderer adapters. Not part of the root authoring entry. */
export const useAuthoringRuntime = useRuntime;
/** A sampler for this persistent instance's declared number parameter.
 * Pass it through ordinary React props/context when several components share motion. */
export function useNumberSampler(parameter: string): (localTime: number) => number {
  const runtime = useRuntime();
  if (!runtime.instanceId || !runtime.sampleNumber) throw new Error('Number sampling requires an editable component instance');
  runtime.sampleNumber(parameter, runtime.time);
  return localTime => runtime.sampleNumber!(parameter, localTime);
}
export function useTime(): number { return useRuntime().time; }
export function useCompositionSettings() {
  const settings = useRuntime().settings;
  if (!settings) throw new Error("Composition settings are unavailable");
  return settings;
}
export function useFrame(effect: (frame: FrameContext) => void | Promise<void>, dependencies?: DependencyList, owner?: {current:Element|null}) {
  const { time, frames, frameToken } = useRuntime();
  if (!frames) throw new Error("Asynchronous drawing requires a Scene frame scope");
  useLayoutEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, frames.signal]);
    const work = Promise.resolve().then(() => { signal.throwIfAborted(); return effect({ time, signal }); });
    frames.track(work, signal, owner?.current);
    return () => controller.abort();
  }, dependencies ? [time, frames, frameToken, ...dependencies] : undefined);
}
export function useAsset(reference: AssetReference): string {
  const resources = useRuntime().resources;
  if (!resources) throw new Error("This Scene has no prepared resource scope");
  return resources.url(reference);
}
export function useFont(reference: AssetReference | FontDefinition): string {
  const resources = useRuntime().resources;
  if (!resources) throw new Error("This Scene has no prepared resource scope");
  return resources.fontFamily(reference);
}
type ImageProps=Omit<import("react").ComponentPropsWithRef<"img">,"src"|"srcSet">&VideoTimeOptions&{asset:AssetReference;loop?:boolean};
function AnimatedImage({asset,url,startFrom=0,playbackRate=1,holdAt,loop=false,ref:forwarded,...props}:ImageProps&{url:string}):ReactElement{
 const element=useRef<HTMLImageElement>(null),runtime=useRuntime(),targetTime=resolveVideoTime(runtime.time,{startFrom,playbackRate,holdAt});
 useFrame(({signal})=>{if(!runtime.resources?.imageFrame)throw new Error('Animated images require a prepared image frame port');return runtime.resources.imageFrame(element.current!,asset,targetTime,loop,signal);},[url,targetTime,loop],element);
 useLayoutEffect(()=>{const image=element.current!;return()=>runtime.resources?.releaseImage?.(image);},[runtime.resources]);
 return createElement('img',{...props,ref:mergeRefs(element,forwarded),src:url,srcSet:undefined,loading:'eager','data-mh-asset':asset.$asset,'data-mh-gif-time':targetTime});
}
export function Image({asset,startFrom=0,playbackRate=1,holdAt,loop=false,...props}:ImageProps):ReactElement{
 if(asset.kind!=='image')throw new Error('Image requires an image asset');const runtime=useRuntime(),url=useAsset(asset);
 return runtime.resources?.isAnimatedImage?.(asset)?createElement(AnimatedImage,{...props,asset,url,startFrom,playbackRate,holdAt,loop}):createElement('img',{...props,src:url,srcSet:undefined,'data-mh-asset':asset.$asset});
}
export function Video({ asset, startFrom = 0, playbackRate = 1, holdAt, loop = false, ref:forwarded, ...props }: Omit<import("react").ComponentPropsWithRef<"video">, "src" | "autoPlay" | "controls" | "loop" | "muted"> & VideoTimeOptions & { asset: AssetReference; loop?: boolean }): ReactElement {
  const element = useRef<HTMLVideoElement>(null), runtime = useRuntime(), url = useAsset(asset);
  if (asset.kind !== "video") throw new Error("Video requires a video original");
  const targetTime = resolveVideoTime(runtime.time, { startFrom, playbackRate, holdAt });
  useFrame(({ signal }) => runtime.frames!.video(element.current!, url, targetTime, loop, signal), [url, targetTime, loop], element);
  useLayoutEffect(() => { const video = element.current!; return () => runtime.frames!.cleanup(runtime.frames!.releaseVideo(video)); }, [runtime.frames]);
  const attributes = props as typeof props & {'data-mh-native-video'?: string};
  const nativeVideo = playbackRate === 1 && holdAt === undefined && !loop ? attributes['data-mh-native-video'] : undefined;
  return createElement("video", { ...props, 'data-mh-native-video': nativeVideo, ref: mergeRefs(element,forwarded), muted: true, autoPlay: false, controls: false, loop: false, playsInline: true, preload: "auto", "data-mh-video": asset.$asset, "data-mh-video-time": targetTime });
}
export interface DrawingSurfaceOptions {
  /** Draw normally, but leave Studio selection and outlines to the editable objects. */
  renderOnly?: boolean;
}

type CanvasBase = Omit<import("react").ComponentPropsWithRef<"canvas">,"width"|"height"> & DrawingSurfaceOptions & { width: number; height: number };
export function Canvas(props: CanvasBase & { mode?: "2d"; draw(frame: CanvasFrameContext<CanvasRenderingContext2D>): void | Promise<void> }): ReactElement;
export function Canvas(props: CanvasBase & { mode: "webgl2"; draw(frame: CanvasFrameContext<WebGL2RenderingContext>): void | Promise<void> }): ReactElement;
export function Canvas({ width, height, mode = "2d", draw, ref: forwarded, renderOnly, ...props }: CanvasBase & { mode?: "2d" | "webgl2"; draw: CanvasDraw }): ReactElement {
  const element = useRef<HTMLCanvasElement>(null), runtime = useRuntime();
  const session = useRef<ReturnType<FrameScopePort["canvas"]> | null>(null);
  if (!runtime.frames) throw new Error("Canvas requires a Scene frame scope");
  useLayoutEffect(() => {
    const owned = runtime.frames!.canvas(element.current!, mode, width, height, runtime.pixelRatio); session.current = owned;
    return () => { session.current = null; runtime.frames!.cleanup(owned.dispose()); };
  }, [mode, width, height, runtime.frames, runtime.pixelRatio]);
  useFrame(({ time, signal }) => session.current!.draw(time, draw, signal), [draw, width, height, mode, runtime.pixelRatio], element);
  return createElement("canvas", { ...props, style: { width, height, ...props.style }, width, height, ref: (node: HTMLCanvasElement | null) => { element.current = node; if (typeof forwarded === "function") return forwarded(node); else if (forwarded) forwarded.current = node; }, "data-mh-canvas": mode, "data-mh-owner": runtime.instanceId, "data-mh-render-only": renderOnly ? '' : undefined });
}
/** Read an immutable referenced instance at the same project frame. */
export function useInstance<S extends import('./authoring-types.js').ParameterMap>(reference:InstanceReference<S>):import('./authoring-types.js').InstanceSnapshot<S>{
 const runtime=useRuntime();if(!runtime.readInstance)throw new Error('Instance snapshots require a running Scene');
 return runtime.readInstance(reference) as import('./authoring-types.js').InstanceSnapshot<S>;
}
export function Instance({ value }: { value: InstanceReference }) {
  const runtime = useRuntime();
  return runtime.renderInstance(value, runtime.time, {renderer:runtime.renderer,frames:runtime.frames});
}
/** Independent number tracks mapped to one React layout boundary. */
type LayerProps = ({value:Partial<BasicTransformValue>&{unit?:never};bindings?:"parameters"|Partial<Record<BasicProperty,string>>;binding?:never;offset?:TransformOffset}
 | {value:GeometryValue|TransformValue;binding?:string;bindings?:never;offset?:never}) & {children?:ReactNode;style?:CSSProperties;className?:string;editable?:boolean} & import("react").ComponentPropsWithRef<"div">;
/** Explicit bindings identify editing ownership; values are never compared to guess it. */
export function Layer({value,binding,bindings,offset,children,style,className,editable=true,...attributes}:LayerProps):ReactElement{
 const runtime=useContext(RuntimeContext);
 if(runtime?.renderer==='three')throw new Error('Layer renders DOM. Place Layer outside ThreeCanvas; use a Three.js group for 3D transforms.');
 const geometry='unit' in value;
 if(geometry||binding!==undefined){
  if(geometry&&!isGeometryValue(value))throw new Error('Invalid geometry Layer value');
  if(binding!==undefined&&runtime?.instanceId&&runtime.parameterKinds?.[binding]!== (geometry?'geometry':'transform'))throw new Error(`Layer binding ${binding} requires a declared ${geometry?'geometry':'transform'} parameter`);
  if(geometry&&(value as GeometryValue).unit==='composition-percent'&&!runtime?.settings)throw new Error('Composition-percent geometry requires a Scene');
  const direct=Boolean(runtime?.instanceId&&binding&&editable&&!runtime.readonlyParameters?.includes(binding));
  const css=geometry?geometryStyle(value as GeometryValue,runtime?.settings??{width:1,height:1}):basicTransformStyle(basicTransformValue(value as unknown as Record<string,unknown>));
  return createElement('div',{...attributes,className,...(geometry?{'data-mh-geometry':runtime?.instanceId??'readonly','data-mh-geometry-editable':direct}:{'data-mh-layer':runtime?.instanceId??'readonly'}),'data-mh-parameter':runtime?.instanceId?binding:undefined,'data-mh-readonly':direct?undefined:'computed-or-readonly-transform',style:{...style,...css}},children);
 }
 const basic=basicTransformValue(value as unknown as Record<string,unknown>);
 const axes=[...BASIC_AXES,...(basic.width!==undefined?['width'] as const:[]),...(basic.height!==undefined?['height'] as const:[])];
 const mapping:Record<string,string>=Object.fromEntries(axes.map(axis=>[axis,bindings==='parameters'?axis:bindings?.[axis]]).filter(([,name])=>name!==undefined));
 const direct=Boolean(runtime?.instanceId&&editable&&bindings&&!Object.values(mapping).some(name=>runtime.readonlyParameters?.includes(name)));
 if(direct)for(const name of Object.values(mapping))if(!runtime!.numericAnimations?.[name!])throw new Error(`Layer binding ${name} is missing or computed; omit bindings for computed presentation`);
 const css=basicTransformStyle(applyTransformOffset(basic,offset));
 return createElement('div',{...attributes,className,'data-mh-owner':runtime?.instanceId,'data-mh-layer':direct?runtime?.instanceId:undefined,'data-mh-parameter':direct?mapping.x:undefined,'data-mh-basic':JSON.stringify(mapping),'data-mh-transform-offset':offset?JSON.stringify({x:offset.x??0,y:offset.y??0,rotation:offset.rotation??0}):undefined,'data-mh-anchor-x':basic.anchorX,'data-mh-anchor-y':basic.anchorY,'data-mh-readonly':runtime?.instanceId&&!direct?'computed-or-readonly-transform':undefined,style:{...css,...style,transform:css.transform,transformOrigin:css.transformOrigin,opacity:css.opacity,...(basic.width!==undefined?{width:basic.width}:{}),...(basic.height!==undefined?{height:basic.height}:{})}},children);
}

const SequenceContext = createContext<number | null>(null);
/** Direct children are the ordered sequence items. Adds no DOM wrappers. */
export function Sequence({ progress, timing, children }: { progress: number; timing: SequenceTiming; children?: ReactNode }): ReactNode {
  validateSequenceTiming(timing);
  if (!Number.isFinite(progress)) throw new Error('Sequence progress must be finite');
  const items = Children.toArray(children);
  return items.map((child, index) => createElement(SequenceContext.Provider, {
    key: typeof child === 'object' && child !== null && 'key' in child ? child.key : index,
    value: sequenceItemProgress(progress, index, items.length, timing),
  }, child));
}
/** Explicit progress composition; adding tracks never changes this operation. */
export function useSequenceProgress(options: { mode: 'inherit' } | { mode: 'scale' | 'override'; value: number } = { mode: 'inherit' }): number {
  const inherited = useContext(SequenceContext);
  if (inherited === null) throw new Error('Sequence progress requires a Sequence parent');
  if (options.mode === 'inherit') return inherited;
  if (!Number.isFinite(options.value)) throw new Error('Sequence progress value must be finite');
  return options.mode === 'override' ? options.value : inherited * options.value;
}

/** A declarative multi-input render graph on the Scene's managed GPU device. */
export const GpuCanvas = forwardRef<HTMLCanvasElement, {
  width: number; height: number; inputs: Readonly<Record<string, GpuGraphTexture>>;
  graph: GpuGraph; textureOptions?: Readonly<Record<string, TextureOptions>>;
  className?: string;
} & DrawingSurfaceOptions & Omit<import("react").ComponentPropsWithoutRef<"canvas">,"width"|"height">>(function GpuCanvas({ width, height, inputs, graph, textureOptions, className, style, renderOnly, ...attributes }, forwarded) {
  const element = useRef<HTMLCanvasElement>(null), runtime = useRuntime();
  const session = useRef<GpuFrameSession | null>(null);
  if (!runtime.frames) throw new Error('GpuCanvas requires a Scene frame scope');
  useLayoutEffect(() => {
    const owned = runtime.frames!.gpu(element.current!, width, height, runtime.pixelRatio);
    session.current = owned;
    return () => { session.current = null; runtime.frames!.cleanup(owned.dispose()); };
  }, [width, height, runtime.frames, runtime.pixelRatio]);
  useFrame(({ time, signal }) => session.current!.draw(time,
    Object.fromEntries(Object.entries(inputs).map(([name, ref]) => [name, { element: ref.current, options: textureOptions?.[name] }])),
    graph, signal), [inputs, graph, textureOptions, width, height, runtime.pixelRatio], element);
  return createElement('canvas', { ...attributes,className, ref: (node: HTMLCanvasElement | null) => {
    element.current = node; if (typeof forwarded === 'function') return forwarded(node); else if (forwarded) forwarded.current = node;
  }, style: { ...style,width, height }, 'data-mh-canvas': 'managed-gpu-graph', 'data-mh-owner': runtime.instanceId, 'data-mh-render-only': renderOnly ? '' : undefined });
});

function mergeRefs<T>(internal:{current:T|null},forwarded:Ref<T>|undefined):Ref<T>{
 return node=>{internal.current=node;if(typeof forwarded==='function')return forwarded(node);else if(forwarded)forwarded.current=node;};
}
