/** Optional types for Standard scenes. Plain JavaScript needs no SDK dependency. */
export interface StandardScene {
  /** Absolute project seconds; may be repeated, reversed or skipped. */
  prepareFrame(time: number): void | Promise<void>;
  dispose(): void | Promise<void>;
}
export interface StandardSceneContext {
  readonly root: HTMLElement;
  readonly width: number;
  readonly height: number;
  /** Requested output pixels per logical pixel. Use for Canvas/WebGL buffers. */
  readonly pixelRatio: number;
  readonly media: StandardMedia;
}
export type StandardSceneFactory = (context: StandardSceneContext) => StandardScene | Promise<StandardScene>;
export interface StandardAudioTrack {
  /** Assigned by Studio only when a user requests deletion of this reference.
   * Authors can omit it. Preserve it when editing/reordering an existing reference. */
  readonly referenceId?:string;
  /** Project-relative file in mh.json; the host resolves it for preview/export. */
  src:string; start?:number; duration?:number; offset?:number; stream?:number;
  /** Decibels; 0 preserves source volume. */
  volume?:number; pan?:number; fadeIn?:number; fadeOut?:number; loop?:boolean; muted?:boolean;
}
export interface StandardMedia {
  video(src:string):Promise<{element:HTMLVideoElement;prepareFrame(time:number):Promise<void>}>;
}
