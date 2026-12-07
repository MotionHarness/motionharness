import {useEffect,useRef,useState,type ComponentProps,type ReactNode} from 'react';
import {TriangleAlert} from 'lucide-react';
import {Button} from './button.js';
import {CornerFrame} from './decoration.js';
import {Dialog,DialogContent} from './dialog.js';
import {DialogHeading} from './dialog-heading.js';

export type ConfirmTone='default'|'danger';

type ConfirmActions={
 cancelLabel:ReactNode;
 confirmLabel:ReactNode;
 onCancel():void;
 onConfirm():void;
 tone?:ConfirmTone;
 busy?:boolean;
 confirmTelemetryId?:string;
 cancelTelemetryId?:string;
};

export function ConfirmDialog({open,title,description,icon,children,cancelLabel,confirmLabel,onCancel,onConfirm,tone='default',busy=false,confirmTelemetryId,cancelTelemetryId,className,returnFocusTo}:ConfirmActions&{
 open:boolean;title:ReactNode;description?:ReactNode;icon?:ReactNode;children?:ReactNode;className?:string;returnFocusTo?:HTMLElement|null;
}){
 const cancel=useRef<HTMLButtonElement>(null);
 return <Dialog open={open} onOpenChange={next=>{if(!next&&!busy)onCancel();}}>
  <CornerFrame asChild tone="neutral" surface>
   <DialogContent role="alertdialog" data-confirm="" data-tone={tone} className={className} showCloseButton={false} returnFocusTo={returnFocusTo}
    onOpenAutoFocus={event=>{event.preventDefault();cancel.current?.focus();}}>
    <DialogHeading icon={icon??(tone==='danger'?<TriangleAlert size={18}/>:undefined)} title={title} description={description}/>
    {children}
    <div data-slot="confirm-actions">
     <Button ref={cancel} type="button" variant="outline" size="sm" disabled={busy} data-telemetry-id={cancelTelemetryId} onClick={onCancel}>{cancelLabel}</Button>
     <Button type="button" variant={tone==='danger'?'destructive':'default'} size="sm" data-emphasis="solid" disabled={busy} data-telemetry-id={confirmTelemetryId} onClick={onConfirm}>{confirmLabel}</Button>
    </div>
   </DialogContent>
  </CornerFrame>
 </Dialog>;
}

export function ConfirmStrip({message,icon,cancelLabel,confirmLabel,onCancel,onConfirm,tone='danger',busy=false,confirmTelemetryId,cancelTelemetryId,...props}:ConfirmActions&Omit<ComponentProps<'div'>,'children'>&{
 message:ReactNode;icon?:ReactNode;
}){
 const cancel=useRef<HTMLButtonElement>(null);
 const [previous]=useState(()=>typeof document==='undefined'?null:document.activeElement);
 useEffect(()=>{
  cancel.current?.focus({preventScroll:true});
  return()=>{
   if(!(previous instanceof HTMLElement))return;
   const view=previous.ownerDocument.defaultView;
   const restore=()=>{const active=previous.ownerDocument.activeElement;if(previous.isConnected&&!previous.closest('[inert]')&&(!active||active===previous.ownerDocument.body))previous.focus({preventScroll:true});};
   if(view?.requestAnimationFrame)view.requestAnimationFrame(restore);else restore();
  };
 },[]);
 return <div role="alertdialog" aria-modal="false" {...props} data-slot="confirm-strip" data-tone={tone}
  onKeyDown={event=>{props.onKeyDown?.(event);if(event.defaultPrevented||event.key!=='Escape')return;event.preventDefault();event.stopPropagation();if(!busy)onCancel();}}>
  <span data-slot="confirm-icon" aria-hidden="true">{icon??<TriangleAlert size={14}/>}</span>
  <span data-slot="confirm-message">{message}</span>
  <div data-slot="confirm-actions">
   <Button ref={cancel} type="button" variant="ghost" size="sm" disabled={busy} data-telemetry-id={cancelTelemetryId} onClick={onCancel}>{cancelLabel}</Button>
   <Button type="button" variant={tone==='danger'?'destructive':'default'} size="sm" data-emphasis="solid" disabled={busy} data-telemetry-id={confirmTelemetryId} onClick={onConfirm}>{confirmLabel}</Button>
  </div>
 </div>;
}
