import type {MarkerAnchor} from '@motionharness/sdk';
import type {MarkerLocation} from './ai-markers.js';

type Pointer=Pick<PointerEvent,'pointerId'|'clientX'|'clientY'>;
type Capture=Pick<HTMLElement,'hasPointerCapture'|'setPointerCapture'|'releasePointerCapture'>;
/** Host controls retain pointer and wheel events while the canvas picker is armed. */
export const isCanvasOverlay=(target:EventTarget|null)=>target instanceof Element&&Boolean(target.closest('[data-studio-canvas-overlay]'));
export function markerAnchorFrom(value?:{x?:number;y?:number;width?:number;height?:number}):MarkerAnchor|undefined{
 if(value?.x===undefined||value.y===undefined)return;
 return value.width!==undefined&&value.height!==undefined?{x:value.x,y:value.y,width:value.width,height:value.height}:{x:value.x,y:value.y};
}
/** One gesture for both renderers. Clicks remain points; drags select a normalized pixel rectangle. */
export function createCanvasMarkerPicker(changed:(anchor?:MarkerAnchor)=>void){
 let gesture:{pointer:number;x:number;y:number;location:MarkerLocation&{anchor:MarkerAnchor};capture:Capture;anchor:MarkerAnchor}|undefined;
 const clear=()=>{const current=gesture;gesture=undefined;changed();if(current?.capture.hasPointerCapture?.(current.pointer))current.capture.releasePointerCapture(current.pointer);};
 const move=(event:Pointer,point?:{x:number;y:number})=>{
  if(!gesture||gesture.pointer!==event.pointerId||!point)return;
  const from=gesture.location.anchor;
  gesture.anchor=Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>=4&&Math.abs(point.x-from.x)>1e-6&&Math.abs(point.y-from.y)>1e-6
   ?{x:Math.min(from.x,point.x),y:Math.min(from.y,point.y),width:Math.abs(point.x-from.x),height:Math.abs(point.y-from.y)}:{x:from.x,y:from.y};
  changed(gesture.anchor);
 };
 return {get active(){return Boolean(gesture);},begin(event:Pointer,capture:Capture,location:MarkerLocation&{anchor:MarkerAnchor}){
  clear();gesture={pointer:event.pointerId,x:event.clientX,y:event.clientY,location,capture,anchor:location.anchor};capture.setPointerCapture?.(event.pointerId);changed(location.anchor);
 },move,finish(event:Pointer,point?:{x:number;y:number}){
  if(!gesture||gesture.pointer!==event.pointerId)return;
  move(event,point);const location={...gesture.location,anchor:gesture.anchor};clear();return location;
 },cancel:clear};
}
