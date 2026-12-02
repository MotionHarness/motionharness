import type {CompositionDocument} from '@motionharness/core/composition';
import {translateSketch,type ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import type {MarkerSelection} from './session.js';
import {sameMarkerFrame} from './ai-markers.js';

export function createCanvasMarkerDrag(document:Pick<CompositionDocument,'settings'>,markers:readonly ListedTimeMarker[],selection:readonly MarkerSelection[],id:string){
 const ids=selection.some(ref=>ref.id===id)?[...new Set(selection.map(ref=>ref.id))]:[id];
 const items=ids.map(id=>{
  const marker=markers.find(marker=>marker.id===id);
  if(!marker||marker.timeSpace!=='project'||!marker.anchor)throw new Error('请只选择同一帧上的画面 AI 标记进行整体拖动。');
  return {...marker,anchor:{...marker.anchor}};
 });
 if(items.some(marker=>!sameMarkerFrame(marker.start,items[0].start,document.settings.fps)))throw new Error('请只选择同一帧上的画面 AI 标记进行整体拖动。');
 return {ids,move(x:number,y:number):MarkerUpdate[]{
  const dx=Math.max(-Math.min(...items.map(marker=>marker.anchor.x)),Math.min(document.settings.width-Math.max(...items.map(marker=>marker.anchor.x+(marker.anchor.width??0))),x));
  const dy=Math.max(-Math.min(...items.map(marker=>marker.anchor.y)),Math.min(document.settings.height-Math.max(...items.map(marker=>marker.anchor.y+(marker.anchor.height??0))),y));
  return items.map(marker=>({id:marker.id,anchor:{...marker.anchor,x:marker.anchor.x+dx,y:marker.anchor.y+dy},...(marker.sketch?{sketch:translateSketch(marker.sketch,dx,dy)}:{})}));
 }};
}
