import {useEffect,useLayoutEffect,useRef,type CSSProperties,type ComponentProps} from 'react';
import {StudioChrome} from '../../lib/theme.js';
import {projectToViewport,type ViewportState} from '../../studio/viewport.js';
import {gatherInto} from '../moments/gather.js';
import {PointNote,type PendingAnchor} from './AgentInput.js';

export function PointingGuide(){
 const ghost=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const area=ghost.current?.parentElement?.parentElement;if(!area)return;
  const move=(event:PointerEvent)=>{const box=area.getBoundingClientRect(),node=ghost.current;if(!node)return;node.style.transform=`translate(${event.clientX-box.left}px,${event.clientY-box.top}px)`;node.dataset.visible='';};
  const leave=()=>{if(ghost.current)delete ghost.current.dataset.visible;};
  area.addEventListener('pointermove',move);area.addEventListener('pointerleave',leave);area.dataset.pointing='';
  return()=>{area.removeEventListener('pointermove',move);area.removeEventListener('pointerleave',leave);delete area.dataset.pointing;};
 },[]);
 return <StudioChrome className="studio-pointing" data-studio-canvas-overlay="">
  <div ref={ghost} className="studio-pointing-ghost" aria-hidden="true"><i className="studio-pointing-reticle"/></div>
 </StudioChrome>;
}

export function PendingPoint({viewport,...note}:ComponentProps<typeof PointNote>&{pending:PendingAnchor;viewport:ViewportState}){
 const {pending}=note,point=projectToViewport(viewport,{x:pending.x!+(pending.width??0)/2,y:pending.y!}),element=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{if(element.current)gatherInto(element.current);},[]);
 return <StudioChrome className="studio-canvas-markers studio-pending-layer" data-studio-canvas-overlay="" data-marker-note-area="">
  <div ref={element} className="studio-pending-point" data-pending="" style={{left:point.x,top:point.y} as CSSProperties}>
   <PointNote {...note}/>
  </div>
 </StudioChrome>;
}

export function PendingTimelineNote(props:ComponentProps<typeof PointNote>){
 const anchor=props.pending.timelineAnchor!;
 return <StudioChrome className="studio-quick-edit-layer" data-marker-note-area=""><div className="studio-pending-point" data-pending-timeline="" style={{left:anchor.x,top:anchor.y}}>
  <PointNote {...props}/>
 </div></StudioChrome>;
}
