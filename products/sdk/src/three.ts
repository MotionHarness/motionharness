/// <reference types="@webgpu/types" preserve="true" />
import { Component, Suspense, createElement, useEffect, useLayoutEffect, useRef } from 'react';
import type { ComponentPropsWithRef, Context, ReactNode } from 'react';
import { FiberProvider, useContextMap } from 'its-fine';
import { createRoot, extend, flushSync, unmountComponentAtNode } from '@react-three/fiber';
import type { Catalogue, ReconcilerRoot, RenderProps } from '@react-three/fiber';
import * as THREE from 'three';
import { RuntimeProvider, useAuthoringRuntime, useFrame, type DrawingSurfaceOptions } from './authoring-runtime.js';
import type { CanvasFrameSession, FrameScopePort } from './host.js';
import type { CanvasFrameContext } from './authoring-types.js';
import { colorChannels } from './color.js';

// Register the ordinary R3F catalogue once, only when the optional entry is used.
extend(THREE as unknown as Catalogue);

/** Three.Color stores RGB only and does not accept CSS #RGBA/#RRGGBBAA.
 * Preserve a MotionHarness color's alpha explicitly using ordinary material properties. */
export function materialColor(value:string):{color:string;opacity:number;transparent:boolean} {
  const [r,g,b,a]=colorChannels(value);
  return {color:'#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join(''),opacity:a/255,transparent:a<255};
}

export type ThreeCanvasProps = Omit<ComponentPropsWithRef<'canvas'>, 'children'|'width'|'height'> & DrawingSurfaceOptions &
  Pick<RenderProps<HTMLCanvasElement>, 'camera'|'orthographic'|'shadows'|'linear'|'flat'> & {
    children?: ReactNode;
    /** Logical CSS pixels. Defaults to the composition dimensions. */
    width?: number;
    height?: number;
  };

/** R3F content driven by MotionHarness seconds and its shared frame preparation barrier.
 * Geometry, materials, lights, camera units and R3F hooks retain their semantics.
 * Renderer, DPR and frame-loop ownership belong to the host. */
export function ThreeCanvas(props: ThreeCanvasProps) {
  return createElement(FiberProvider, null, createElement(ThreeCanvasImpl, props));
}

class SceneErrorBoundary extends Component<{children?:ReactNode; reject(error:unknown):void}, {failed:boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  componentDidCatch(error:unknown) { this.props.reject(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

function Committed({ready,children}:{ready():void;children?:ReactNode}) {
  // The parent passive effect runs after descendants' layout and passive setup.
  useEffect(ready, [ready]);
  return children;
}

/** Snapshot values rather than retaining a live context map across asynchronous frames. */
function ContextSnapshot({entries,children}:{entries:readonly [Context<unknown>,unknown][];children?:ReactNode}):ReactNode {
  return entries.reduceRight((node,[context,value])=>createElement(context.Provider,{value},node),children);
}

function abortable<T>(work:Promise<T>, signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    work.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
    if(signal.aborted)abort();
  });
}

function ThreeCanvasImpl(props:ThreeCanvasProps) {
  const runtime=useAuthoringRuntime();
  if(runtime.renderer==='three')throw new Error('ThreeCanvas renders a DOM canvas. Use group to compose 3D objects inside an existing ThreeCanvas.');
  if(!runtime.frames)throw new Error('ThreeCanvas requires a MotionHarness Scene frame scope.');
  for(const key of ['frameloop','gl','dpr','size','onCreated','events','performance']) {
    if(Object.hasOwn(props,key))throw new Error(`ThreeCanvas ${key} is managed by MotionHarness. Use camera/shadows and standard R3F components; the host prepares each frame.`);
  }
  const {children,width=runtime.settings?.width,height=runtime.settings?.height,camera,orthographic,shadows,linear,flat,ref:forwarded,style,renderOnly,...attributes}=props;
  if(typeof width!=='number'||typeof height!=='number'||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0)throw new Error('ThreeCanvas needs positive integer width/height or composition dimensions.');
  const element=useRef<HTMLCanvasElement>(null);
  const session=useRef<{surface:CanvasFrameSession;root?:ReconcilerRoot<HTMLCanvasElement>;canvas?:HTMLCanvasElement;previousTime?:number;failed?:unknown}>(null);
  const entries=Array.from(useContextMap().entries());
  const frames=runtime.frames, ratio=runtime.pixelRatio??1;

  useLayoutEffect(()=>{
    const owned:NonNullable<typeof session.current>={surface:undefined!};
    const release=async()=>{
      const canvas=owned.canvas;
      owned.root=undefined;owned.canvas=undefined;owned.previousTime=undefined;owned.failed=undefined;
      if(canvas)await new Promise<void>(resolve=>unmountComponentAtNode(canvas,()=>resolve()));
    };
    owned.surface=frames.canvas(element.current!,'webgl2',width,height,ratio,{dispose:release});
    // The surface may supply a replacement context after device loss.
    session.current=owned;
    return()=>{session.current=null;frames.cleanup(owned.surface.dispose());};
  },[frames,width,height,ratio]);

  useFrame(async({time,signal})=>{
    const owned=session.current;
    if(!owned)throw new Error('ThreeCanvas has no active surface.');
    try { await owned.surface.draw(time,async (frame:CanvasFrameContext<WebGL2RenderingContext>)=>{
      const gl=frame.context as WebGL2RenderingContext;
      const canvas=gl.canvas as HTMLCanvasElement;
      const bounded=AbortSignal.any([frame.signal,AbortSignal.timeout(20000)]);
      if(owned.failed&&owned.canvas){
        // A fixed parameter/source must be able to recover from a failed tree.
        // R3F releases its old context on unmount; the host then replaces it.
        await new Promise<void>(resolve=>unmountComponentAtNode(owned.canvas!,()=>resolve()));
        owned.root=undefined;owned.canvas=undefined;owned.failed=undefined;owned.previousTime=undefined;
        throw new Error('Rebuilding ThreeCanvas after a failed frame.');
      }
      if(owned.canvas!==canvas){
        if(owned.canvas)await new Promise<void>(resolve=>unmountComponentAtNode(owned.canvas!,()=>resolve()));
        owned.root=undefined;owned.canvas=undefined;owned.previousTime=undefined;owned.failed=undefined;
        bounded.throwIfAborted();
        owned.root=createRoot(canvas);owned.canvas=canvas;
        await owned.root.configure({gl:()=>{
          const renderer=new THREE.WebGLRenderer({canvas,context:gl,alpha:true,preserveDrawingBuffer:true});
          renderer.debug.onShaderError=(context,program,vertex,fragment)=>{
            throw new Error(`ThreeCanvas shader compilation failed. ${context.getProgramInfoLog(program)}\nVertex: ${context.getShaderInfoLog(vertex)}\nFragment: ${context.getShaderInfoLog(fragment)}`);
          };
          return renderer;
        },frameloop:'never',dpr:ratio,size:{width,height,top:0,left:0}});
      }
      if(owned.failed)throw owned.failed;
      const root=owned.root!;
      await root.configure({camera,orthographic,shadows,linear,flat,frameloop:'never',dpr:ratio,size:{width,height,top:0,left:0}});
      bounded.throwIfAborted();

      // Only work produced by this 3D tree precedes its draw. Waiting on the
      // enclosing scope would include this surface's own promise and deadlock.
      const pending=new Set<Promise<unknown>>();
      const localFrames:FrameScopePort={...frames,signal:bounded,track(work,childSignal,owner){
        const guarded=childSignal?work.catch(error=>{if(!childSignal.aborted)throw error;}):work;
        pending.add(guarded);
        // Consume rejections immediately; the pre-draw drain below rethrows them.
        void guarded.catch(()=>{});
      }};
      let ready!:()=>void,reject!:(error:unknown)=>void;
      const committed=new Promise<void>((resolve,fail)=>{ready=resolve;reject=fail;});
      const rejectScene=(error:unknown)=>{owned.failed=error;reject(error);};
      const content=createElement(ContextSnapshot,{entries},
        createElement(RuntimeProvider,{value:{...runtime,renderer:'three',frames:localFrames}},
          createElement(SceneErrorBoundary,{reject:rejectScene},
            createElement(Suspense,{fallback:null},createElement(Committed,{ready},children)))));
      const state=flushSync(()=>root.render(content)).getState();
      await abortable(committed,bounded);
      // Drain work queued by the completed commit before drawing.
      await Promise.resolve();
      while(pending.size){const batch=[...pending];pending.clear();await abortable(Promise.all(batch),bounded);}
      bounded.throwIfAborted();
      // The R3F clock must not resume wall time if a component calls getElapsedTime.
      state.clock.autoStart=false;state.clock.running=false;
      state.clock.elapsedTime=owned.previousTime??time;
      state.gl.resetState?.();
      state.advance(time,false);
      bounded.throwIfAborted();
      if(gl.isContextLost())throw new Error('ThreeCanvas WebGL context was lost during rendering.');
      owned.previousTime=time;
    },signal); } catch(error) {
      if(signal.aborted)throw error;
      owned.failed=error;
      throw new Error(`ThreeCanvas ${runtime.instanceId??runtime.definitionId??'scene'} at ${time}s: ${error instanceof Error?error.message:String(error)}`,{cause:error});
    }
  },undefined,element);

  return createElement('canvas',{...attributes,'data-mh-canvas':'three','data-mh-owner':runtime.instanceId,'data-mh-render-only':renderOnly?'':undefined,style:{...style,width,height},width,height,
    ref:(node:HTMLCanvasElement|null)=>{element.current=node;if(typeof forwarded==='function')return forwarded(node);if(forwarded)forwarded.current=node;}});
}
