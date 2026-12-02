import type {CompositionDocument} from '@motionharness/core/composition';
import {sketchAnchorBounds,translateSketch,type ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import type {MarkerSelection} from './session.js';
import {sameMarkerFrame} from './ai-markers.js';

export function createCanvasMarkerDrag(document:Pick<CompositionDocument,'settings'>,markers:readonly ListedTimeMarker[],selection:readonly MarkerSelection[],id:string){
 const ids=selection.some(ref=>ref.id===id)?[...new Set(selection.map(ref=>ref.id))]:[id];
 const items=ids.map(id=>{
  const marker=markers.find(marker=>marker.id===id);
  const anchor=marker?.anchor??sketchAnchorBounds(marker?.sketch,document.settings);
  if(!marker||marker.timeSpace!=='project'||!anchor)throw new Error('请只选择同一帧上的画面 AI 标记进行整体拖动。');
  const sketchBox=sketchAnchorBounds(marker.sketch);
  const minX=sketchBox?Math.min(anchor.x,sketchBox.x):anchor.x;
  const minY=sketchBox?Math.min(anchor.y,sketchBox.y):anchor.y;
  const maxX=sketchBox?Math.max(anchor.x+(anchor.width??0),sketchBox.x+(sketchBox.width??0)):anchor.x+(anchor.width??0);
  const maxY=sketchBox?Math.max(anchor.y+(anchor.height??0),sketchBox.y+(sketchBox.height??0)):anchor.y+(anchor.height??0);
  return {...marker,anchor:{...anchor},bounds:{minX,minY,maxX,maxY}};
 });
 if(items.some(marker=>!sameMarkerFrame(marker.start,items[0].start,document.settings.fps)))throw new Error('请只选择同一帧上的画面 AI 标记进行整体拖动。');
 return {ids,move(x:number,y:number):MarkerUpdate[]{
  const dx=Math.max(-Math.min(...items.map(marker=>marker.bounds.minX)),Math.min(document.settings.width-Math.max(...items.map(marker=>marker.bounds.maxX)),x));
  const dy=Math.max(-Math.min(...items.map(marker=>marker.bounds.minY)),Math.min(document.settings.height-Math.max(...items.map(marker=>marker.bounds.maxY)),y));
  return items.map(marker=>({id:marker.id,anchor:{...marker.anchor,x:marker.anchor.x+dx,y:marker.anchor.y+dy},...(marker.sketch?{sketch:translateSketch(marker.sketch,dx,dy)}:{})}));
 }};
}
