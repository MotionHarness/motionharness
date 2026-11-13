import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Popover,PopoverTrigger,PopoverContent} from './popover.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip.js';

/** Shared explanatory control; interactive content retains popover semantics. */
export function Help({ label, description, children, triggerClassName, contentClassName, telemetryId }: { label: string; description: string | readonly string[];children?:ReactNode;triggerClassName?:string;contentClassName?:string;telemetryId?:string }) {
  const paragraphs = typeof description === "string" ? [description] : description;
  if(children)return <InteractiveInfo label={label} paragraphs={paragraphs} triggerClassName={triggerClassName} contentClassName={contentClassName} telemetryId={telemetryId}>{children}</InteractiveInfo>;
  return <TooltipProvider><Tooltip><TooltipTrigger asChild>
    <button data-telemetry-id={telemetryId} type="button" data-slot="help-trigger" data-ui-interactive="" className={triggerClassName} aria-label={label}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8.25" />
        <circle data-slot="help-glyph" cx="10" cy="5.75" r=".85" />
        <path data-slot="help-glyph" d="M8.5 8h2.25v6H12v.8H8v-.8h1.25V8.8H8.5Z" />
      </svg>
    </button>
  </TooltipTrigger><TooltipContent data-help-content="" className={contentClassName} showArrow={false} sideOffset={8} collisionPadding={12}><strong>{label}</strong>{paragraphs.map((paragraph,index)=><p key={index}>{paragraph}</p>)}</TooltipContent></Tooltip></TooltipProvider>;
}

/** A hover card with real controls uses a popover, not an interactive tooltip. */
function InteractiveInfo({label,paragraphs,children,triggerClassName,contentClassName,telemetryId}:{label:string;paragraphs:readonly string[];children:ReactNode;triggerClassName?:string;contentClassName?:string;telemetryId?:string}){
 const hoverOpen=useRef(false);
 const [open,setOpen]=useState(false),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const enter=()=>{clearTimeout(timer.current);if(!open)hoverOpen.current=true;setOpen(true);};
 const leave=(event:import('react').MouseEvent<HTMLElement>)=>{clearTimeout(timer.current);if(event.currentTarget.contains(document.activeElement))return;timer.current=setTimeout(()=>setOpen(false),180);};
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 return <Popover open={open} onOpenChange={value=>{if(value)hoverOpen.current=false;setOpen(value);}}><span onMouseEnter={enter} onMouseLeave={leave}>
  <PopoverTrigger asChild><button data-telemetry-id={telemetryId} type="button" data-slot="help-trigger" data-ui-interactive="" className={triggerClassName} aria-label={label}>
   <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.25"/><circle data-slot="help-glyph" cx="10" cy="5.75" r=".85"/><path data-slot="help-glyph" d="M8.5 8h2.25v6H12v.8H8v-.8h1.25V8.8H8.5Z"/></svg>
  </button></PopoverTrigger></span><PopoverContent data-help-content="" className={contentClassName} side="top" align="start" sideOffset={6} onMouseEnter={enter} onMouseLeave={leave} onFocusCapture={()=>{clearTimeout(timer.current);hoverOpen.current=false;}} onOpenAutoFocus={event=>{if(hoverOpen.current)event.preventDefault();}} onCloseAutoFocus={event=>{if(hoverOpen.current)event.preventDefault();}} aria-label={label}>
   <strong>{label}</strong>{paragraphs.map((paragraph,index)=><p key={index}>{paragraph}</p>)}{children}
  </PopoverContent></Popover>;
}
