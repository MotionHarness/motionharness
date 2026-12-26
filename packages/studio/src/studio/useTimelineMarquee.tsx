import {createContext,useContext,useEffect,useRef,useState,type PointerEvent as ReactPointerEvent,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {selectionRect,intersectSelectionRect,visibleSelectionBounds,mergeTimelineSelection,type SelectionRect,type TimelineSelection} from './timeline-selection.js';
export const TimelineSelectionPreview=createContext<TimelineSelection|undefined>(undefined);
export const useTimelineSelectionPreview=()=>useContext(TimelineSelectionPreview);
export function useMarqueeSelection<T>(options:{root:RefObject<HTMLElement|null>;disabled?:boolean;contextKey?:unknown;selection:T;canStart(event:ReactPointerEvent<HTMLElement>):boolean;hit(box:SelectionRect):T;merge(base:T,hits:T,additive:boolean):T;commit(selection:T):void;start?():void;click?(event:ReactPointerEvent<HTMLElement>,target:Element,additive:boolean):void}){
 const latest=useRef(options);latest.current=options;
 const [preview,setPreview]=useState<{box?:SelectionRect;selection:T}>();
 const active=useRef<{pointer:number;root:HTMLElement;target:Element;x:number;y:number;clientX:number;clientY:number;lastX:number;lastY:number;dragging:boolean;additive:boolean;base:T}|undefined>(undefined);
 const frame=useRef<number|undefined>(undefined),suppressClick=useRef(0);
 const point=(root:HTMLElement,x:number,y:number)=>{const bounds=root.getBoundingClientRect(),sx=bounds.width/(root.clientWidth||bounds.width||1),sy=bounds.height/(root.clientHeight||bounds.height||1);return {x:(x-bounds.left)/(sx||1)+root.scrollLeft,y:(y-bounds.top)/(sy||1)+root.scrollTop};};
 const box=()=>{const state=active.current;if(!state)return;const bounds=state.root.getBoundingClientRect(),sx=bounds.width/(state.root.clientWidth||bounds.width||1),sy=bounds.height/(state.root.clientHeight||bounds.height||1);return intersectSelectionRect(selectionRect({x:bounds.left+(state.x-state.root.scrollLeft)*sx,y:bounds.top+(state.y-state.root.scrollTop)*sy},{x:state.lastX,y:state.lastY}),visibleSelectionBounds(state.root));};
 const cancel=()=>{const state=active.current;active.current=undefined;if(frame.current!==undefined)cancelAnimationFrame(frame.current);frame.current=undefined;setPreview(undefined);if(state?.root.hasPointerCapture?.(state.pointer))state.root.releasePointerCapture(state.pointer);};
 const update=()=>{frame.current=undefined;const state=active.current;if(!state?.dragging)return;const rect=box();if(rect)setPreview({box:rect,selection:latest.current.merge(state.base,latest.current.hit(rect),state.additive)});};
 const schedule=()=>{if(active.current?.dragging&&frame.current===undefined)frame.current=requestAnimationFrame(update);};
 useEffect(cancel,[options.disabled,options.contextKey]);
 useEffect(()=>{const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&active.current){event.preventDefault();suppressClick.current=Date.now()+500;cancel();}};window.addEventListener('keydown',key);window.addEventListener('blur',cancel);window.addEventListener('scroll',schedule,true);return()=>{window.removeEventListener('keydown',key);window.removeEventListener('blur',cancel);window.removeEventListener('scroll',schedule,true);cancel();};},[]);
 const handlers={
  onPointerDownCapture(event:ReactPointerEvent<HTMLElement>){const o=latest.current,root=o.root.current;if(!root||o.disabled||active.current||event.button!==0||event.defaultPrevented||!o.canStart(event))return;event.preventDefault();event.stopPropagation();active.current={root,pointer:event.pointerId,target:event.target as Element,...point(root,event.clientX,event.clientY),clientX:event.clientX,clientY:event.clientY,lastX:event.clientX,lastY:event.clientY,dragging:false,additive:event.shiftKey||event.metaKey||event.ctrlKey,base:o.selection};setPreview({selection:o.selection});root.setPointerCapture?.(event.pointerId);o.start?.();},
  onPointerMoveCapture(event:ReactPointerEvent<HTMLElement>){const state=active.current;if(!state||state.pointer!==event.pointerId)return;event.preventDefault();event.stopPropagation();state.lastX=event.clientX;state.lastY=event.clientY;state.dragging ||= Math.hypot(event.clientX-state.clientX,event.clientY-state.clientY)>3;schedule();},
  onPointerUpCapture(event:ReactPointerEvent<HTMLElement>){const state=active.current;if(!state||state.pointer!==event.pointerId)return;event.preventDefault();event.stopPropagation();state.lastX=event.clientX;state.lastY=event.clientY;state.dragging ||= Math.hypot(event.clientX-state.clientX,event.clientY-state.clientY)>3;suppressClick.current=Date.now()+500;try{if(state.dragging){const rect=box();if(rect)latest.current.commit(latest.current.merge(state.base,latest.current.hit(rect),state.additive));}else latest.current.click?.(event,state.target,state.additive);}finally{cancel();}},
  onPointerCancelCapture:cancel,
  onLostPointerCapture(event:ReactPointerEvent<HTMLElement>){if(event.target===active.current?.root)cancel();},
  onClickCapture(event:React.MouseEvent<HTMLElement>){if(event.detail!==0&&Date.now()<suppressClick.current){suppressClick.current=0;event.preventDefault();event.stopPropagation();}},
 };
 return {handlers,cancel,preview:preview?.selection,overlay:preview?.box?createPortal(<div aria-hidden="true" className="studio-marquee-selection" style={{left:preview.box.x,top:preview.box.y,width:preview.box.width,height:preview.box.height}}/>,document.body):null};
}
export function useTimelineMarquee(options:Omit<Parameters<typeof useMarqueeSelection<TimelineSelection>>[0],'merge'>){
 return useMarqueeSelection({...options,merge:mergeTimelineSelection});
}
