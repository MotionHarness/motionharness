import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import {sameMarkerFrame} from './ai-markers.js';

export type MarkerPresentation={glass:number;stem:number;dot:number;opacity:number;rise:number;tilt:number;phase:'still'|'enter'|'hold'|'exit';interactive:boolean};
const unit=(value:number)=>Math.max(0,Math.min(1,value));
const pop=(value:number,amount:number)=>{const t=unit(value)-1;return 1+(amount+1)*t*t*t+amount*t*t;};
const close=(value:number)=>{const t=unit(value);return (1-t)*(1-t)*(1+.12*Math.sin(Math.PI*t));};
/** UI anticipation follows the presented project time and never changes authored marker timing. */
export function canvasMarkerPresentation(marker:ListedTimeMarker,time:number,fps:number,playing:boolean,reduced=false):MarkerPresentation|undefined{
 if(marker.timeSpace!=='project'||(!marker.anchor&&!marker.sketch?.items.length))return;
 const actual=marker.end===undefined?sameMarkerFrame(marker.start,time,fps):time>=marker.start&&time<=marker.end;
 if(!playing||reduced)return actual?{glass:1,stem:1,dot:1,opacity:1,rise:0,tilt:0,phase:'still',interactive:true}:undefined;
 const end=marker.end??Math.max(marker.start,(Math.floor(marker.start*fps)+1)/fps),elapsed=time-(marker.start-.26);
 if(elapsed<0||time>end+.24)return;
 if(time>end){
  const elapsed=time-end,glass=close(elapsed/.24);
  return {glass,stem:close(elapsed/.2),dot:close(elapsed/.16),opacity:close(elapsed/.24),rise:(1-glass)*5,tilt:(1-glass)*-5,phase:'exit',interactive:false};
 }
 const glass=pop(elapsed/.26,1.4);
 return {glass,stem:pop(elapsed/.2,1.8),dot:pop(elapsed/.16,2.2),opacity:unit(elapsed/.05),rise:(1-glass)*6,tilt:(1-unit(elapsed/.26))*-7,phase:elapsed<.26?'enter':'hold',interactive:actual};
}
