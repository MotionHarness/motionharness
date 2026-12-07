import type {AssetReference} from './authoring-types.js';
export type MarkerTarget =
 | {kind:'instance';instanceId:string}
 | {kind:'component';componentId:string}
 | {kind:'timing';instanceId:string;channel:'timing'|'time-remap'}
 | {kind:'parameter';instanceId:string;parameter:string;effectId?:string;name?:string;rowId?:string;column?:string};
export type MarkerContext={documentRevision:number;name:string;componentId?:string;value?:unknown;field?:unknown};
export type MarkerAttachment = AssetReference | {readonly $asset:string;readonly kind:'file';readonly name:string};
export type ProEditIntent = {kind:'pro-edit'; controls?:readonly ('content'|'transform'|'appearance'|'animation')[]};
export type MarkerAnchor={x:number;y:number}&({width?:never;height?:never}|{width:number;height:number});
export type MarkerSketchPoint=readonly [number,number];
export type MarkerSketchItem=
 | {kind:'pen';color:string;strokeWidth:number;points:readonly MarkerSketchPoint[]}
 | {kind:'line';color:string;strokeWidth:number;from:MarkerSketchPoint;to:MarkerSketchPoint}
 | {kind:'arrow';color:string;strokeWidth:number;from:MarkerSketchPoint;to:MarkerSketchPoint}
 | {kind:'rect';color:string;strokeWidth:number;x:number;y:number;width:number;height:number}
 | {kind:'ellipse';color:string;strokeWidth:number;x:number;y:number;width:number;height:number}
 | {kind:'text';color:string;fontSize:number;x:number;y:number;text:string};
export type MarkerSketch={items:readonly MarkerSketchItem[]};
export type MarkerCloudSource={commentId:string;buildNumber:number};
export type TimeMarker = {
 id: string;
 readonly number?: number;
 label: string;
 notes?: string;
 attachments?: readonly MarkerAttachment[];
 screenshot?: AssetReference<'image'>;
 color?: string;
 kind?: string;
 origin?: string;
 lineageId?: string;
 target?:MarkerTarget;
 anchor?:MarkerAnchor;
 sketch?:MarkerSketch;
 readonly requestVersion?:number;
 readonly context?:MarkerContext;
 readonly intent?:{kind:'delete-instance';restoreVisible:boolean}|{kind:'delete-standard-audio';reference:{id:string;index:number;clip:Record<string,unknown>};restoreMuted:boolean|null}|ProEditIntent;
 onResolve?:'keep'|'delete';
 readonly agentComment?:string;
 readonly completion?:{requestVersion:number;summary?:string};
 cloud?:MarkerCloudSource;
} & (
 {timeSpace: 'project';start:number;end?:number; source?: never} |
 {timeSpace: 'source';start:number;end?:number; source: {instanceId: string; asset: AssetReference<'audio'|'video'>; stream: number; duration: number}} |
 {timeSpace:'object';target:MarkerTarget;start?:never;end?:never;source?:never;anchor?:never;sketch?:never} |
 {timeSpace:'none';start?:never;end?:never;source?:never;anchor?:never;sketch?:never;target?:never;context?:never;screenshot?:never;intent?:never}
);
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
