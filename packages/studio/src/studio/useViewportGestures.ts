import {useEffect,useRef,useState,type RefObject,type PointerEvent} from 'react';
import {useStudioScope,inStudioScope} from './scope.js';
import {createViewportGestures} from './viewport-gestures.js';
import {useWorkScene} from './work-runtime.js';
import {applyViewportOperation,type ViewportOperation,type ViewportState,type ZoomLimits} from './viewport.js';

export function useViewportGestures({stage,viewport,change,hand,enabled,cancelEdit,limits={min:.05,max:8}}:{
 stage:RefObject<HTMLDivElement|null>;viewport?:ViewportState;change?(operation:ViewportOperation):void;
 hand:boolean;limits?:ZoomLimits;enabled:boolean;cancelEdit():void;
}){
 const scope=useStudioScope(),scene=useWorkScene(),latest=useRef({viewport,change,hand,enabled,cancelEdit,limits,scope});
 latest.current={viewport,change,hand,enabled,cancelEdit,limits,scope};
 const [panning,setPanning]=useState(false),controller=useRef<ReturnType<typeof createViewportGestures>|undefined>(undefined);
 useEffect(()=>{
  const element=stage.current;if(!element)return;
  const gestures=createViewportGestures(element,{
   read:()=>({...latest.current,enabled:latest.current.enabled&&Boolean(latest.current.change)}),
   change:operation=>{const current=latest.current;if(!current.viewport||!current.change)return;current.viewport=applyViewportOperation(current.viewport,operation);current.change(operation);},
   cancelEdit:()=>latest.current.cancelEdit(),panning:setPanning,ownsKeyboard:event=>inStudioScope(latest.current.scope,event),scene,
  });
  controller.current=gestures;
  return()=>{controller.current=undefined;gestures.dispose();};
 },[stage,scene]);
 useEffect(()=>{controller.current?.update();},[enabled]);
 return {panning,handlers:{
  onPointerDownCapture:(event:PointerEvent<HTMLDivElement>,isBlank?:()=>boolean)=>controller.current?.pointerDown(event,isBlank),
  onPointerMoveCapture:(event:PointerEvent<HTMLDivElement>)=>controller.current?.pointerMove(event),
  onPointerUpCapture:(event:PointerEvent<HTMLDivElement>)=>controller.current?.pointerUp(event),
  onPointerCancelCapture:()=>controller.current?.cancel(),
  onLostPointerCapture:()=>controller.current?.cancel(),
 }};
}
