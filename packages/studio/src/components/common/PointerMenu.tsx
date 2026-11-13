import { useRef, type ReactNode } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@motionharness/ui/dropdown-menu';
/** Shared overlay for contextual actions; only the requesting surface intercepts right-click. */
export function PointerMenu({point,close,children,keyframes=false}:{point?:{x:number;y:number};close():void;children:ReactNode;keyframes?:boolean}){
 const focus = useRef<Element | null>(null);
 if(point && !focus.current) focus.current = globalThis.document?.activeElement;
 if(!point){focus.current=null;return null;}
 const returnFocus=focus.current;
 return <DropdownMenu open={Boolean(point)} onOpenChange={open=>{if(!open)close();}}><DropdownMenuTrigger asChild><button data-telemetry-id="components.common.pointer-menu.button.001" aria-hidden="true" tabIndex={-1} style={{position:'fixed',left:point.x,top:point.y,width:1,height:1,padding:0,border:0,pointerEvents:'none',opacity:0}}/></DropdownMenuTrigger><DropdownMenuContent data-keyframe-interaction={keyframes ? "" : undefined} className="studio-context-menu" align="start" sideOffset={2} onCloseAutoFocus={event=>{event.preventDefault();
  // An item that moved the focus on (to a note it started) keeps it there.
  const moved=document.activeElement&&document.activeElement!==document.body;
  if(keyframes && !moved && (returnFocus instanceof HTMLElement || returnFocus instanceof SVGElement) && returnFocus.isConnected)returnFocus.focus({preventScroll:true});}} onPointerUpCapture={event=>{if(event.button!==0){event.preventDefault();event.stopPropagation();}}}>{children}</DropdownMenuContent></DropdownMenu>;
}
