import type {CanvasDraw,TextureOptions,TextureFrame,GpuGraphSource,GpuGraph} from './authoring-types.js';
export {RuntimeProvider,DefinitionBoundary,useAuthoringRuntime} from './authoring-runtime.js';
export type {AuthoringRuntime,Viewport3DHost} from './authoring-runtime.js';
export type {Vec3,Viewport3DPose,Viewport3DCameraReport} from './standard.js';
export interface CanvasFrameSession {
  draw(time: number, callback: CanvasDraw, signal: AbortSignal): Promise<void>;
  dispose(): Promise<void>;
}
export interface GpuFrameSession {
  draw(time:number,inputs:Readonly<Record<string,GpuGraphSource>>,graph:GpuGraph,signal:AbortSignal):Promise<void>;
  dispose():Promise<void>;
}

export interface FrameScopePort {
  readonly signal: AbortSignal;
  track(work: Promise<unknown>, signal?: AbortSignal, owner?:Element|null): void;
  bindRoot?(element:Element|null,options?:{time:number;token?:object;fontCss?:(families:readonly string[])=>Promise<string>}):void;
  cleanup(work: Promise<unknown>): void;
  canvas(element: HTMLCanvasElement, mode: "2d" | "webgl2", width: number, height: number, pixelRatio?: number, lifecycle?: {dispose():void|Promise<void>}): CanvasFrameSession;
  gpu(element:HTMLCanvasElement,width:number,height:number,pixelRatio?:number):GpuFrameSession;
  video(element: HTMLVideoElement, url: string, time: number, loop: boolean, signal: AbortSignal): Promise<void>;
  releaseVideo(element: HTMLVideoElement): Promise<void>;
}

export {AUDIO_COMPONENT_ID,audioContract} from './audio-contract.js';
export {TEXT_COMPONENT_ID,textContract} from './text-contract.js';
