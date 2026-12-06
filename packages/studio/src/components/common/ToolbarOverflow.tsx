import {useCallback,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Ellipsis} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {Popover,PopoverTrigger,PopoverContent} from '@motionharness/ui/popover';

export function ToolbarOverflow({label,telemetryId,side='bottom',size='icon',className='',children}:{
 label:string;telemetryId:string;side?:'top'|'bottom';size?:'icon'|'icon-sm';className?:string;children:ReactNode;
}){
 const [open,setOpen]=useState(false),parking=useRef<HTMLDivElement>(null);
 // Actions can own an open editor. Keep their React subtree mounted, but only
 // mount the popover's focus/dismiss layer while its list is actually open.
 const [host]=useState(()=>document.createElement('div'));
 const attach=useCallback((node:HTMLDivElement|null)=>{(node??parking.current)?.appendChild(host);},[host]);
 useLayoutEffect(()=>{if(!open)parking.current?.appendChild(host);},[host,open]);
 return <Popover open={open} onOpenChange={setOpen}>
  <PopoverTrigger asChild><Button data-telemetry-id={telemetryId} className="studio-toolbar-more studio-topbar-control" variant="outline" size={size} aria-label={label} title={label}><Ellipsis/></Button></PopoverTrigger>
  <div ref={parking} hidden/>
  {open&&<PopoverContent side={side} align="end" collisionPadding={12} className={`studio-toolbar-overflow ${className}`} aria-label={label}
   onInteractOutside={event=>{if(host.contains(event.target as Node))event.preventDefault();}}
   onCloseAutoFocus={event=>{if(host.ownerDocument.activeElement?.closest('[role="dialog"]'))event.preventDefault();}}>
   <div ref={attach}/>
  </PopoverContent>}
  {createPortal(<div className="studio-toolbar-overflow-actions" data-telemetry-id={`${telemetryId}.content`} onClick={event=>{
   const action=(event.target as Element).closest('button');
   if(action&&event.currentTarget.contains(action)&&!action.disabled&&!action.hasAttribute('aria-haspopup')&&action.getAttribute('role')!=='checkbox'&&!action.closest('[data-studio-menu-interactive],[data-ui-interactive]'))setOpen(false);
  }}>{children}</div>,host)}
 </Popover>;
}
