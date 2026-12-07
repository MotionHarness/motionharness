export interface StandardScene {
  prepareFrame(time: number): void | Promise<void>;
  dispose(): void | Promise<void>;
}
export interface StandardSceneContext {
  readonly root: HTMLElement;
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly media: StandardMedia;
}
export type StandardSceneFactory = (context: StandardSceneContext) => StandardScene | Promise<StandardScene>;
export interface StandardAudioTrack {
  readonly referenceId?:string;
  src:string; start?:number; duration?:number; offset?:number; stream?:number;
  volume?:number; pan?:number; fadeIn?:number; fadeOut?:number; loop?:boolean; muted?:boolean;
}
export interface StandardMedia {
  video(src:string):Promise<{element:HTMLVideoElement;prepareFrame(time:number):Promise<void>}>;
}
