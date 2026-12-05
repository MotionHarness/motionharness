import { createDomTextureCache } from './dom-texture-cache.js';
import type {GpuFrameSession,CanvasFrameSession,FrameScopePort} from "@motionharness/sdk/host";
import { planGpuGraph } from './gpu-graph.js';
import { beginMetric, endMetric } from "../performance.js";
declare const __MH_PERF__: boolean;
import { createSceneGpu, type GpuInput, type GpuStats } from "./gpu.js";
import { rasterizeDomTexture } from "./dom-texture.js";
import type { TextureOptions, TextureFrame, CanvasDraw, CanvasFrameContext,  } from "@motionharness/sdk";
import { preparePreviewVideo, stopNativeVideoPreview } from "../runtime/native-video-preview.js";

export interface CompositionFrameScope extends FrameScopePort {
  bindRoot?(element: Element | null, options?: FrameRootOptions): void;
  stopNativeVideo?(): void;
  gpuDiagnostics():GpuStats|null;
  wait(options?: { signal?: AbortSignal; timeoutMs?: number; mode?: "preview" | "capture" | "screenshot" }): Promise<void>;
  dispose(): Promise<void>;
}
interface FrameRootOptions {time: number; token?: object; fontCss?:(families:readonly string[])=>Promise<string>; nativeVideoPlaying?: boolean}

const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
function canvasSession(element: HTMLCanvasElement, mode: "2d" | "webgl2", width: number, height: number, pixelRatio = 1, texture:(element:Element|null,options:TextureOptions,signal:AbortSignal,pixelRatio:number)=>Promise<TextureFrame>, lifecycle?:{dispose():void|Promise<void>}): CanvasFrameSession {
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("Canvas dimensions must be positive integers");
  if (!Number.isFinite(pixelRatio) || pixelRatio <= 0) throw new Error("Canvas pixel ratio must be positive");
  const pixelWidth = Math.ceil(width * pixelRatio), pixelHeight = Math.ceil(height * pixelRatio);
  element.width = pixelWidth; element.height = pixelHeight;
  if (!element.style.width) element.style.width = `${width}px`; if (!element.style.height) element.style.height = `${height}px`;
  let buffer = document.createElement("canvas"); buffer.width = pixelWidth; buffer.height = pixelHeight;
  let context = mode === "webgl2" ? buffer.getContext("webgl2", { preserveDrawingBuffer: true, alpha: true }) : buffer.getContext("2d");
  const output = element.getContext("2d");
  if (!context || !output) throw new Error(`Canvas context unavailable: ${mode}`);
  let chain = Promise.resolve(), disposed = false, disposal: Promise<void> | undefined;
  const controller = new AbortController();
  return {
    draw(time, callback, signal) {
      if (disposed) return Promise.reject(new Error("Canvas is disposed"));
      const combined = AbortSignal.any([signal, controller.signal]);
      const work = chain.catch(() => {}).then(async () => {
        for(let attempt=0;;attempt++){
        combined.throwIfAborted();
        const borrowed:TextureFrame[]=[];
        try {
        if(mode === "webgl2" && (context as WebGL2RenderingContext).isContextLost()) throw new Error("WebGL context was lost before frame preparation");
        if (mode === "2d") { (context as CanvasRenderingContext2D).reset(); (context as CanvasRenderingContext2D).scale(pixelRatio, pixelRatio); }
        else { const gl = context as WebGL2RenderingContext; gl.viewport(0, 0, pixelWidth, pixelHeight); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
        const drawMetric = typeof __MH_PERF__ !== "undefined" && __MH_PERF__ ? beginMetric() : undefined;
        try {
        await (callback as (frame: CanvasFrameContext<CanvasRenderingContext2D | WebGL2RenderingContext>) => void | Promise<void>)({ output:element,context:context!, width, height, pixelWidth, pixelHeight, pixelRatio, time, signal: combined, texture:async(element,options={})=>{const frame=await texture(element,options,combined,pixelRatio);borrowed.push(frame);return {...frame,lifetime:'frame' as const,snapshot:async()=>{combined.throwIfAborted();if(!frame.source.width)throw new Error('Frame texture has expired; await snapshot() inside draw');return createImageBitmap(frame.source);}};} });
        } finally { if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) endMetric(drawMetric, "runtime.canvas-draw"); }
        combined.throwIfAborted();
        if (mode === "webgl2") {
          const gl = context as WebGL2RenderingContext;
          if (gl.isContextLost()) throw new Error("WebGL context was lost during frame preparation");
          gl.finish();
          if(gl.isContextLost()) throw new Error("WebGL context was lost before presentation");
        }
        combined.throwIfAborted();
        output.clearRect(0, 0, pixelWidth, pixelHeight); output.drawImage(buffer, 0, 0);
        element.dataset.mhPreparedTime = String(time);
        return;
        } catch(error) {
          combined.throwIfAborted();
          if(mode !== "webgl2" || !(context as WebGL2RenderingContext).isContextLost()) throw error;
          if(attempt>=2) throw new Error("WebGL recovery failed after two retries",{cause:error});
          buffer.width=buffer.height=0;buffer=document.createElement("canvas");buffer.width=pixelWidth;buffer.height=pixelHeight;
          const replacement=buffer.getContext("webgl2",{preserveDrawingBuffer:true,alpha:true});
          if(!replacement) throw new Error("WebGL recovery context unavailable",{cause:error});
          context=replacement;
        } finally { for(const frame of borrowed){frame.source.width=0;frame.source.height=0;} }
        }
      });
      chain = work; return work;
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true; controller.abort();
      disposal = chain.catch(() => {}).then(async () => { try { await lifecycle?.dispose(); } finally { if (mode === "webgl2") (context as WebGL2RenderingContext).getExtension("WEBGL_lose_context")?.loseContext(); buffer.width = 0; buffer.height = 0; } });
      return disposal;
    },
  };
}

/** Scene-owned work barrier shared by preview, trial rendering and export. */
export function createCompositionFrameScope(): CompositionFrameScope {
  const pending = new Set<Promise<unknown>>(), cleanup = new Set<Promise<unknown>>(), canvases = new Set<CanvasFrameSession|GpuFrameSession>();
  const videos = new Map<HTMLVideoElement, Promise<unknown>>();
  const owners=new Map<Promise<unknown>,{owner?:Element|null;signal?:AbortSignal}>();
  const edges=new Map<Element,Map<Element,number>>();
  let root: ({element:Element} & FrameRootOptions) | undefined;
  const failures: unknown[] = [], cleanupFailures: unknown[] = [];
  const controller = new AbortController();
  let gpu:ReturnType<typeof createSceneGpu>|undefined;
  const textureCache=createDomTextureCache();
  let textureVersion=0;
  let version = 0, disposed = false, disposal: Promise<void> | undefined;
  const active = () => { if (disposed) throw new Error("Frame scope is disposed"); };
  function texture(consumer:Element,element:Element|null,options:TextureOptions,signal:AbortSignal,pixelRatio:number,preferGpu:true):Promise<TextureFrame|GpuInput>;
  function texture(consumer:Element,element:Element|null,options:TextureOptions,signal:AbortSignal,pixelRatio:number,preferGpu?:false):Promise<TextureFrame>;
  async function texture(consumer:Element,element:Element|null,options:TextureOptions,signal:AbortSignal,pixelRatio:number,preferGpu=false):Promise<TextureFrame|GpuInput>{
    active();await Promise.resolve();const binding=root;
    if(!binding||!element||!binding.element.contains(element)||!binding.element.contains(consumer)||element.ownerDocument!==consumer.ownerDocument)throw new Error('Texture inputs must belong to the current Scene');
    const excluded=options.exclude??[];if(excluded.some(value=>!(value instanceof Element)||!element.contains(value)||value===element))throw new Error('Invalid texture exclusion');
    const hidden=(value:Element)=>excluded.some(exclude=>exclude===value||exclude.contains(value));
    if(element.contains(consumer)&&!hidden(consumer))throw new Error('Texture feedback: exclude the output layer from its input');
    const timeout=AbortSignal.timeout(15000),combined=AbortSignal.any([signal,controller.signal,timeout]);
    const dependencies=[...owners].filter(([,record])=>!record.signal?.aborted&&(!record.owner||element.contains(record.owner)&&!hidden(record.owner)));
    const producers=[...new Set(dependencies.flatMap(([,record])=>record.owner?[record.owner]:[]))];
    const reaches=(from:Element,target:Element,seen=new Set<Element>()):boolean=>{if(from===target)return true;if(seen.has(from))return false;seen.add(from);return [...(edges.get(from)?.keys()??[])].some(next=>reaches(next,target,seen));};
    if(producers.some(producer=>reaches(producer,consumer)))throw new Error('Texture dependency cycle');
    const counts=edges.get(consumer)??new Map<Element,number>();edges.set(consumer,counts);for(const producer of producers)counts.set(producer,(counts.get(producer)??0)+1);
    let cancel:()=>void=()=>{};
    try{
      const aborted=new Promise<never>((_,reject)=>{cancel=()=>reject(combined.reason);combined.addEventListener('abort',cancel,{once:true});if(combined.aborted)cancel();});
      const seen=new Set<Promise<unknown>>();let current=dependencies;
      for(;;){
        await Promise.race([Promise.all(current.map(async([work,record])=>{seen.add(work);try{await work;}catch(error){if(!record.signal?.aborted)throw error;}})),aborted]);combined.throwIfAborted();
        current=[...owners].filter(([work,record])=>!seen.has(work)&&!record.signal?.aborted&&(!record.owner||element.contains(record.owner)&&!hidden(record.owner)));
        if(!current.length)break;
        for(const [,record] of current)if(record.owner&&!producers.includes(record.owner)){
          if(reaches(record.owner,consumer))throw new Error('Texture dependency cycle');producers.push(record.owner);counts.set(record.owner,(counts.get(record.owner)??0)+1);
        }
      }
      if(root?.element!==binding.element||root?.token!==binding.token)throw new Error('Texture Scene changed during preparation');
      if (options.source !== undefined && options.source !== "dom" && options.source !== "bitmap") throw new Error("Unknown texture source mode; use dom for CSS capture or bitmap for intrinsic pixels");
      if (options.source === "bitmap") {
        if (!(element instanceof HTMLCanvasElement || element instanceof HTMLImageElement || element instanceof HTMLVideoElement)) throw new Error("Bitmap texture input must be an image, video or canvas element");
        if (options.region !== undefined || options.width !== undefined || options.height !== undefined || options.pixelRatio !== undefined || options.exclude !== undefined) throw new Error("Bitmap texture input does not accept DOM crop, resize or exclusion options");
        if (element instanceof HTMLImageElement && (!element.complete || !element.naturalWidth)) await Promise.race([element.decode(),aborted]);
        if (element instanceof HTMLVideoElement && (!element.paused || element.seeking || element.readyState < 2)) throw new Error("Video texture input must be prepared by MotionHarness time");
        const pixelWidth=element instanceof HTMLImageElement?element.naturalWidth:element instanceof HTMLVideoElement?element.videoWidth:element.width;
        const pixelHeight=element instanceof HTMLImageElement?element.naturalHeight:element instanceof HTMLVideoElement?element.videoHeight:element.height;
        if (![pixelWidth, pixelHeight].every(value => Number.isSafeInteger(value) && value > 0 && value <= 32767)) throw new Error("Bitmap texture dimensions are invalid");
        combined.throwIfAborted();
        if(root?.element!==binding.element||root?.token!==binding.token)throw new Error('Texture Scene changed during preparation');
        if(preferGpu&&gpu&&element instanceof HTMLCanvasElement){const direct=gpu.input(element,binding.token);if(direct)return direct;}
        // Snapshot the completed bitmap before another frame can mutate it. The
        // caller owns this copy; it must never clear the author's source canvas.
        const metric = typeof __MH_PERF__ !== "undefined" && __MH_PERF__ ? beginMetric() : undefined;
        const snapshot = document.createElement("canvas");
        try {
          snapshot.width = pixelWidth; snapshot.height = pixelHeight;
          const context = snapshot.getContext("2d");
          if (!context) throw new Error("Canvas texture context unavailable");
          context.drawImage(element, 0, 0);
          combined.throwIfAborted();
          return Object.freeze({ version: ++textureVersion, source: snapshot, width: pixelWidth, height: pixelHeight, pixelWidth, pixelHeight, pixelRatio:1, time: binding.time, colorSpace: "srgb" as const, origin: Object.freeze({ x: 0, y: 0 }) });
        } catch (error) { snapshot.width = snapshot.height = 0; throw error; }
        finally { if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) endMetric(metric, "runtime.bitmap-texture"); }
      }
      let changed=false;const observer=new MutationObserver(records=>{if(records.some(record=>!excluded.some(exclude=>exclude===record.target||exclude.contains(record.target))))changed=true;});
      observer.observe(element,{subtree:true,attributes:true,childList:true,characterData:true});
      const textureMetric = typeof __MH_PERF__ !== "undefined" && __MH_PERF__ ? beginMetric() : undefined;
      try{
        const result=await rasterizeDomTexture(element,options,{version:++textureVersion,time:binding.time,pixelRatio,signal:combined,fontCss:binding.fontCss,sceneRoot:binding.element,cache:textureCache,isCurrent:()=>!changed&&root?.element===binding.element&&root?.token===binding.token});
        if(changed||combined.aborted||root?.element!==binding.element||root?.token!==binding.token){result.source.width=result.source.height=0;combined.throwIfAborted();throw new Error('Texture input changed during capture');}
        return result;
      }finally{observer.disconnect();if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) endMetric(textureMetric, "runtime.dom-texture");}
    }catch(error){if(timeout.aborted&&!signal.aborted&&!controller.signal.aborted)throw new Error('Texture input preparation timed out');throw error;}
    finally{combined.removeEventListener('abort',cancel);for(const producer of producers){const remaining=(counts.get(producer)??1)-1;if(remaining)counts.set(producer,remaining);else counts.delete(producer);}if(!counts.size)edges.delete(consumer);}
  }
  function createGraphSession(element:HTMLCanvasElement,width:number,height:number,pixelRatio=1):GpuFrameSession {
    active();if(![width,height,pixelRatio].every(value=>Number.isFinite(value)&&value>0))throw new Error('Invalid GPU canvas dimensions');
    const pixels=[Math.ceil(width*pixelRatio),Math.ceil(height*pixelRatio)];
    if(!pixels.every(value=>Number.isSafeInteger(value)&&value>0&&value<=32767))throw new Error('GPU dimensions exceed canvas limits');
    element.width=pixels[0];element.height=pixels[1];
    const device=gpu??=createSceneGpu(),abort=new AbortController();let chain=Promise.resolve(),closed=false,disposal:Promise<void>|undefined;
    const session:GpuFrameSession={
      draw(time,sources,graph,signal){
        if(closed)return Promise.reject(new Error('GPU surface is disposed'));
        const captured=structuredClone(graph),plan=planGpuGraph(captured,Object.keys(sources)),combined=AbortSignal.any([signal,abort.signal,controller.signal]);
        const binding=root;
        const inputSources=Object.fromEntries(plan.inputs.map(name=>{const source=sources[name],options=source.options;return [name,{element:source.element,options:options?.source==='bitmap'?{...options}:options?{...options,region:options.region?{...options.region}:undefined,exclude:options.exclude?[...options.exclude]:undefined}:undefined}];}));
        const work=chain.catch(()=>{}).then(async()=>{
          combined.throwIfAborted();const inputs:Record<string,TextureFrame|GpuInput>={};
          const gpuMetric=typeof __MH_PERF__ !== 'undefined'&&__MH_PERF__?beginMetric():undefined;
          try{
            for(const name of plan.inputs){
              if(root?.element!==binding?.element||root?.token!==binding?.token)throw new Error('GPU frame changed before input preparation');
              const source=inputSources[name];inputs[name]=await texture(element,source.element,source.options??{},combined,pixelRatio,true);
            }
            combined.throwIfAborted();await device.renderGraph(element,inputs,captured,{width,height,pixelRatio,time,token:binding?.token,signal:combined,isCurrent:()=>root?.element===binding?.element&&root?.token===binding?.token});
          }finally{
            if(typeof __MH_PERF__ !== 'undefined'&&__MH_PERF__)endMetric(gpuMetric,'runtime.gpu-submit');
            for(const input of Object.values(inputs))if('target' in input)input.release();else input.source.width=input.source.height=0;
          }
        });chain=work;return work;
      },
      dispose(){if(disposal)return disposal;closed=true;abort.abort();disposal=chain.catch(()=>{}).then(()=>{device.releaseOutput(element);canvases.delete(session);});return disposal;},
    };
    canvases.add(session);return session;
  }
  return {
    signal: controller.signal,
    bindRoot(element,options){
      if(!element){root=undefined;return;}
      active();
      if (!options?.nativeVideoPlaying) for (const video of videos.keys()) stopNativeVideoPreview(video);
      root=options?{element,...options}:undefined;
    },
    stopNativeVideo(){for (const video of videos.keys()) stopNativeVideoPreview(video);},
    track(work, signal, owner) {
      active(); version++; owners.set(work,{owner,signal});
      const guarded = work.catch(error => { if (!signal?.aborted && !controller.signal.aborted) failures.push(error); });
      pending.add(guarded); void guarded.finally(() => {pending.delete(guarded);owners.delete(work);});
    },
    cleanup(work) {
      const guarded = work.catch(error => { cleanupFailures.push(error); });
      cleanup.add(guarded); void guarded.finally(() => cleanup.delete(guarded));
    },
    canvas(element, mode, width, height, pixelRatio, lifecycle) {
      active(); const owned = canvasSession(element, mode, width, height, pixelRatio,(source,options,signal,ratio)=>texture(element,source,options,signal,ratio),lifecycle);
      const session = { draw: owned.draw, async dispose() { try { await owned.dispose(); } finally { canvases.delete(session); } } };
      canvases.add(session); return session;
    },
    gpuDiagnostics(){return gpu?.read()??null;},
    gpu: createGraphSession,
    video(element, url, time, loop, signal) {
      active();
      const combined = AbortSignal.any([signal, controller.signal]);
      const work = (videos.get(element) ?? Promise.resolve()).catch(() => {}).then(async () => {
        combined.throwIfAborted();
        if (element.getAttribute("src") !== url) { stopNativeVideoPreview(element); element.src = url; element.load(); }
        const prepared = await preparePreviewVideo(element, time, root?.nativeVideoPlaying ? root.time : undefined, { loop, signal: combined, timeoutMs: 15000, isCurrent: () => !combined.aborted });
        combined.throwIfAborted();
        if (prepared === undefined) delete element.dataset.mhPreparedTime;
        else element.dataset.mhPreparedTime = String(prepared);
      });
      videos.set(element, work); return work;
    },
    async releaseVideo(element) {
      const work = videos.get(element); stopNativeVideoPreview(element); element.pause(); element.removeAttribute("src"); element.load();
      await work?.catch(() => {}); if (videos.get(element) === work) videos.delete(element);
    },
    async wait({ signal, timeoutMs = 20000, mode = "capture" } = {}) {
      active();
      const budget = new AbortController();
      const combined = AbortSignal.any([controller.signal, budget.signal, ...(signal ? [signal] : [])]);
      let rejectAbort: (reason: unknown) => void = () => {};
      const abort = () => rejectAbort(combined.reason);
      const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; combined.addEventListener("abort", abort, { once: true }); if (combined.aborted) abort(); });
      const timer = setTimeout(() => budget.abort(new Error("Frame preparation timed out")), timeoutMs);
      try {
        for (;;) {
          combined.throwIfAborted(); const epoch = version;
          await Promise.race([Promise.all([...pending]), aborted]);
          // Screenshots force a compositor capture after completed work. Only
          // live display capture needs two paint ticks before sampling.
          if (mode === "capture") await Promise.race([paint(), aborted]);
          else await Promise.resolve();
          combined.throwIfAborted();
          if (failures.length) { const errors = failures.splice(0); throw new AggregateError(errors, `Frame preparation failed: ${errors.map(error => error instanceof Error ? error.message : String(error)).join('; ')}`); }
          if (!pending.size && epoch === version) return;
        }
      } finally { clearTimeout(timer); combined.removeEventListener("abort", abort); }
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true; controller.abort();
      for (const video of videos.keys()) { stopNativeVideoPreview(video); video.pause(); video.removeAttribute("src"); video.load(); }
      disposal = (async () => {
        const releases = [...canvases].map(canvas => canvas.dispose());
        const results = await Promise.allSettled(releases);
        await Promise.allSettled([...pending, ...videos.values(), ...cleanup]);
        for (const result of results) if (result.status === "rejected") cleanupFailures.push(result.reason);
        try { await gpu?.dispose(); } catch (error) { cleanupFailures.push(error); }
        textureCache.dispose();canvases.clear(); videos.clear(); failures.length = 0;
        if (cleanupFailures.length) throw new AggregateError(cleanupFailures, "Frame cleanup failed");
      })();
      return disposal;
    },
  };
}
