import {viewportPointerCapture,viewportHits} from '@motionharness/core/composition-surface';
import {isCanvasOverlay} from './canvas-marker-picker.js';
import type {ViewportOperation,ViewportState,ZoomLimits} from './viewport.js';

type Pointer = Pick<PointerEvent,'pointerId'|'pointerType'|'button'|'clientX'|'clientY'|'target'|'preventDefault'|'stopPropagation'>;
interface GestureState {viewport?:ViewportState;enabled:boolean;hand:boolean;blankPan?:boolean;limits?:ZoomLimits}

/** Browser gestures in viewport-local CSS pixels. Each host owns its view state. */
export function createViewportGestures(element:HTMLElement,options:{
 read():GestureState;
 change(operation:ViewportOperation):void;
 cancelEdit():void;
 panning?(value:boolean):void;
 ownsKeyboard?(event:KeyboardEvent):boolean;
}){
 const events=element.ownerDocument.defaultView!;
 let drag:{id:number;x:number;y:number;origin:ViewportState;sx:number;sy:number}|undefined,pinch:number|undefined;
 const isControl=(target:EventTarget|null)=>isCanvasOverlay(target)||target instanceof Element&&Boolean(target.closest('input,textarea,select,button,a,[contenteditable]'));
 const consume=(event:{preventDefault():void;stopPropagation():void})=>{event.preventDefault();event.stopPropagation();};
 const geometry=()=>{const rect=element.getBoundingClientRect();return {rect,sx:(element.clientWidth?rect.width/element.clientWidth:1)||1,sy:(element.clientHeight?rect.height/element.clientHeight:1)||1};};
 const zoom=(scale:number,clientX:number,clientY:number)=>{
  const state=options.read();
  if(!state.enabled||!state.viewport||![scale,clientX,clientY].every(Number.isFinite)||scale<=0)return;
  const {rect,sx,sy}=geometry();
  options.change({type:'zoom',scale,anchor:{x:(clientX-rect.left)/sx,y:(clientY-rect.top)/sy},limits:state.limits});
 };
 const finish=()=>{
  const active=drag;drag=undefined;
  if(active){viewportPointerCapture(element,active.id,false);options.panning?.(false);}
  return active;
 };
 const cancel=()=>{
  const active=finish(),current=options.read().viewport;
  if(active&&current)options.change({type:'pan',delta:{x:active.origin.x-current.x,y:active.origin.y-current.y}});
 };
 const wheel=(event:WheelEvent)=>{
  const state=options.read();if(!state.enabled||!state.viewport||isControl(event.target))return;
  consume(event);if(pinch!==undefined)return;
  options.cancelEdit();const unit=event.deltaMode===1?16:event.deltaMode===2?element.clientHeight:1;
  if(event.ctrlKey||event.metaKey)zoom(state.viewport.scale*Math.exp(-event.deltaY*unit*.0024),event.clientX,event.clientY);
  else {const {sx,sy}=geometry();options.change({type:'pan',delta:{x:-event.deltaX*unit/sx,y:-event.deltaY*unit/sy}});}
 };
 const pinchStart=(event:Event)=>{
  const state=options.read();if(!state.enabled||!state.viewport||isControl(event.target))return;
  consume(event);options.cancelEdit();pinch=state.viewport.scale;
 };
 const pinchChange=(event:Event)=>{
  if(pinch===undefined)return;
  if(!options.read().enabled){pinch=undefined;return;}
  const gesture=event as Event&{scale:number;clientX:number;clientY:number};
  if(!Number.isFinite(gesture.scale)||gesture.scale<=0)return;
  consume(event);zoom(pinch*gesture.scale,gesture.clientX,gesture.clientY);
 };
 const endPinch=()=>{pinch=undefined;};
 const blur=()=>{endPinch();cancel();};
 const key=(event:KeyboardEvent)=>{
  if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||!drag||options.ownsKeyboard?.(event)===false)return;
  consume(event);cancel();
 };
 element.addEventListener('wheel',wheel,{passive:false});
 element.addEventListener('gesturestart',pinchStart,{passive:false});
 element.addEventListener('gesturechange',pinchChange,{passive:false});
 events.addEventListener('gestureend',endPinch,true);events.addEventListener('blur',blur);events.addEventListener('keydown',key);
 return {
  pointerDown(event:Pointer){
   const state=options.read();if(!state.enabled||!state.viewport||drag||isControl(event.target))return;
   const blank=state.blankPan&&event.pointerType!=='touch'&&!(viewportHits(element.ownerDocument,event.clientX,event.clientY)[0]??event.target as Element).closest('[data-mh-layer],[data-mh-owner],[data-mh-geometry]');
   if(!(event.button===1||event.button===0&&(state.hand||blank)))return;
   options.cancelEdit();consume(event);element.focus({preventScroll:true});
   const {sx,sy}=geometry();drag={id:event.pointerId,x:event.clientX,y:event.clientY,origin:state.viewport,sx,sy};
   viewportPointerCapture(element,event.pointerId,true);options.panning?.(true);
  },
  pointerMove(event:Pointer){
   if(!drag||drag.id!==event.pointerId)return;
   const state=options.read();if(!state.enabled){cancel();return;}if(!state.viewport)return;
   consume(event);options.change({type:'pan',delta:{x:drag.origin.x+(event.clientX-drag.x)/drag.sx-state.viewport.x,y:drag.origin.y+(event.clientY-drag.y)/drag.sy-state.viewport.y}});
  },
  pointerUp(event:Pointer){if(drag?.id===event.pointerId){consume(event);finish();}},
  cancel,
  update(){if(!options.read().enabled){endPinch();cancel();}},
  dispose(){
   finish();element.removeEventListener('wheel',wheel);element.removeEventListener('gesturestart',pinchStart);element.removeEventListener('gesturechange',pinchChange);
   events.removeEventListener('gestureend',endPinch,true);events.removeEventListener('blur',blur);events.removeEventListener('keydown',key);
  },
 };
}
