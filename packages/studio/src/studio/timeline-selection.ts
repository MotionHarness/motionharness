import type {KeyframeReference} from '@motionharness/core/composition-keyframes';
import type {MarkerSelection} from './session.js';
import {keyframeIdentity} from './keyframe-index.js';
export interface SelectionRect {x:number;y:number;width:number;height:number}
export type TimelineSelection={instances:string[];markers:MarkerSelection[];keys:KeyframeReference[]};
export const emptyTimelineSelection=():TimelineSelection=>({instances:[],markers:[],keys:[]});
export const selectionRect=(a:{x:number;y:number},b:{x:number;y:number}):SelectionRect=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
export const selectionIntersects=(a:SelectionRect,b:SelectionRect)=>a.x<=b.x+b.width&&a.x+a.width>=b.x&&a.y<=b.y+b.height&&a.y+a.height>=b.y;
export function intersectSelectionRect(a:SelectionRect,b:SelectionRect):SelectionRect|undefined{const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y),right=Math.min(a.x+a.width,b.x+b.width),bottom=Math.min(a.y+a.height,b.y+b.height);return right>=x&&bottom>=y?{x,y,width:right-x,height:bottom-y}:undefined;}
export function mergeMarqueeSelection<T>(previous:readonly T[],hits:readonly T[],additive:boolean,key:(item:T)=>string):T[]{return [...new Map([...(additive?previous:[]),...hits].map(item=>[key(item),item])).values()];}
export function mergeTimelineSelection(base:TimelineSelection,hits:TimelineSelection,additive:boolean):TimelineSelection{return {instances:mergeMarqueeSelection(base.instances,hits.instances,additive,id=>id),markers:mergeMarqueeSelection(base.markers,hits.markers,additive,ref=>JSON.stringify([ref.id,ref.occurrenceTime])),keys:mergeMarqueeSelection(base.keys,hits.keys,additive,ref=>JSON.stringify([keyframeIdentity(ref),ref.occurrenceTime]))};}
export type TimelineSelectable={bounds:SelectionRect}&({kind:'instance';id:string}|{kind:'marker';marker:MarkerSelection}|{kind:'key';keys:readonly KeyframeReference[]});
/** Geometry comes from logical rows/time ranges, never mounted virtual rows. */
export function hitTimelineSelection(box:SelectionRect,items:Iterable<TimelineSelectable>):TimelineSelection{
 const hits=emptyTimelineSelection();for(const item of items){if(!selectionIntersects(box,item.bounds))continue;if(item.kind==='instance')hits.instances.push(item.id);else if(item.kind==='marker')hits.markers.push(item.marker);else hits.keys.push(...item.keys);}return mergeTimelineSelection(emptyTimelineSelection(),hits,false);
}
export function isTimelineSelectionInput(target:Element){return Boolean(target.closest('button,input,textarea,select,a,[contenteditable]:not([contenteditable="false"]),[role="slider"],[role="separator"],[role="menu"]'));}
export function visibleSelectionBounds(root:HTMLElement):SelectionRect{
 let bounds:SelectionRect=root.getBoundingClientRect();bounds=intersectSelectionRect(bounds,{x:0,y:0,width:window.innerWidth,height:window.innerHeight})??{x:0,y:0,width:0,height:0};
 for(let parent=root.parentElement;parent;parent=parent.parentElement){const style=getComputedStyle(parent),rect=parent.getBoundingClientRect();const clipX=/(auto|scroll|hidden|clip)/.test(style.overflowX),clipY=/(auto|scroll|hidden|clip)/.test(style.overflowY);if(!clipX&&!clipY)continue;bounds=intersectSelectionRect(bounds,{x:clipX?rect.left:bounds.x,y:clipY?rect.top:bounds.y,width:clipX?rect.width:bounds.width,height:clipY?rect.height:bounds.height})??{x:0,y:0,width:0,height:0};}return bounds;
}
