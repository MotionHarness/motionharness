import type {AssetReference} from './authoring-types.js';
/** Stable semantic location; coordinates alone never identify an object. */
export type MarkerTarget =
 | {kind:'instance';instanceId:string}
 | {kind:'component';componentId:string}
 | {kind:'timing';instanceId:string;channel:'timing'|'time-remap'}
 | {kind:'parameter';instanceId:string;parameter:string;effectId?:string;name?:string;rowId?:string;column?:string};
export type MarkerContext={documentRevision:number;name:string;componentId?:string;value?:unknown;field?:unknown};
/** Attachments belong to the annotation, not the authored animation. */
export type MarkerAttachment = AssetReference | {readonly $asset:string;readonly kind:'file';readonly name:string};
/** User intent only. These shortcuts describe desired edits, not a layer schema. */
export type ProEditIntent = {kind:'pro-edit'; controls?:readonly ('content'|'transform'|'appearance'|'animation')[]};
/** A point, or a rectangular pixel region. Region x/y are its top-left; sizes are positive. */
export type MarkerAnchor={x:number;y:number}&({width?:never;height?:never}|{width:number;height:number});
/** Composition-pixel coordinate pair used inside canvas sketches. */
export type MarkerSketchPoint=readonly [number,number];
/** One vector annotation element drawn on the monitor in composition pixels. */
export type MarkerSketchItem=
 | {kind:'pen';color:string;strokeWidth:number;points:readonly MarkerSketchPoint[]}
 | {kind:'line';color:string;strokeWidth:number;from:MarkerSketchPoint;to:MarkerSketchPoint}
 | {kind:'arrow';color:string;strokeWidth:number;from:MarkerSketchPoint;to:MarkerSketchPoint}
 | {kind:'rect';color:string;strokeWidth:number;x:number;y:number;width:number;height:number}
 | {kind:'ellipse';color:string;strokeWidth:number;x:number;y:number;width:number;height:number}
 | {kind:'text';color:string;fontSize:number;x:number;y:number;text:string};
/** Vector canvas annotations attached to a project-time marker. */
export type MarkerSketch={items:readonly MarkerSketchItem[]};
/** Comment IDs use letters, digits and "-" (at most 64); buildNumber is a positive integer. */
export type MarkerCloudSource={commentId:string;buildNumber:number};
/** Editable timing annotations. Interpretation and animation decisions belong to the Agent. */
export type TimeMarker = {
 id: string;
 /** Kernel-owned display number ("#7"), issued once per project and never reused. */
 readonly number?: number;
 label: string;
 notes?: string;
 /** User-added reference files, numbered from 1 in the comment UI and Agent context. */
 attachments?: readonly MarkerAttachment[];
 /** Host-captured frame for Agent context; hidden in Studio and separate from user attachments. */
 screenshot?: AssetReference<'image'>;
 /** An sRGB color in #RRGGBB notation; omitted markers use the Studio default. */
 color?: string;
 /** Resolved from the project color/type palette when listed. */
 kind?: string;
 /** Studio shows "agent" annotations compactly until a user edits them ("user").
  * Hosts infer "agent" on creation; other source labels remain supported. */
 origin?: string;
 lineageId?: string;
 target?:MarkerTarget;
 /** Global composition pixels, independent of the hit object's transform.
  * A point locates the arrow tip; a region locates the pixels inside its rectangle.
  * Region x/y are its top-left and width/height are positive pixel sizes.
  * For canvas annotations, time, anchor, annotated screenshot and notes
  * are primary; an optionally associated target and its context are hints.
  * Studio monitor annotations require the user to opt in before saving a target. */
 anchor?:MarkerAnchor;
 /** Optional vector drawings and canvas text labels in composition pixels.
  * Studio renders these live on the monitor and composites them into `screenshot`. */
 sketch?:MarkerSketch;
 /** Kernel-owned version of the instruction, independent of document revision. */
 readonly requestVersion?:number;
 readonly context?:MarkerContext;
 /** Created by layer deletion. Removing this request cancels deletion and
  * restores visibility; completing it requires the instance to be absent. */
 readonly intent?:{kind:'delete-instance';restoreVisible:boolean}|{kind:'delete-standard-audio';reference:{id:string;index:number;clip:Record<string,unknown>};restoreMuted:boolean|null}|ProEditIntent;
 onResolve?:'keep'|'delete';
 /** Latest Agent update for a request that is still pending. */
 readonly agentComment?:string;
 readonly completion?:{requestVersion:number;summary?:string};
 /** Set when the request came from a cloud review comment: the comment and the cloud build it was written on. */
 cloud?:MarkerCloudSource;
} & (
 {timeSpace: 'project';start:number;end?:number; source?: never} |
 {timeSpace: 'source';start:number;end?:number; source: {instanceId: string; asset: AssetReference<'audio'|'video'>; stream: number; duration: number}} |
 {timeSpace:'object';target:MarkerTarget;start?:never;end?:never;source?:never;anchor?:never;sketch?:never} |
 {timeSpace:'none';start?:never;end?:never;source?:never;anchor?:never;sketch?:never;target?:never;context?:never;screenshot?:never;intent?:never}
);
/** Omitted fields retain saved values; null removes an optional field. */
export type MarkerUpdate = {
 intent?:ProEditIntent|null;
 id?: string; start?: number; end?: number|null; label?: string;
 notes?: string|null; color?: string|null;
 attachments?: readonly MarkerAttachment[]|null;
 screenshot?: AssetReference<'image'>|null;
 origin?: string|null;
 timeSpace?: 'project'|'source'|'object'|'none'; source?: (Omit<Extract<TimeMarker, {timeSpace:'source'}>['source'],'asset'>&{asset:AssetReference<'audio'|'video'>|string})|null;
 target?:MarkerTarget|null;anchor?:MarkerAnchor|null;sketch?:MarkerSketch|null;
 onResolve?:'keep'|'delete';completion?:null;
 cloud?:MarkerCloudSource|null;
};
export type MarkerCompletion={id:string;requestVersion:number;summary?:string;decision?:'keep'|'delete'};
