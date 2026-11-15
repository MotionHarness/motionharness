import {useState,type ComponentProps,type ReactNode} from 'react';

/** Keep children mounted when collapsed so drafts and owned dialogs survive. */
export function PanelSection({title,actions,children,defaultOpen=true,open:controlled,onOpenChange,...props}:
 Omit<ComponentProps<'section'>,'title'>&{title:ReactNode;actions?:ReactNode;defaultOpen?:boolean;open?:boolean;onOpenChange?(open:boolean):void}){
 const [local,setLocal]=useState(defaultOpen),open=controlled??local;
 return <section {...props} data-slot="panel-section"><details open={open}>
  <summary data-slot="panel-heading" onClick={event=>{
   if(event.target instanceof Element&&event.target.closest('button,a,input,select,textarea,[role="button"]'))return;
   event.preventDefault();const next=!open;if(controlled===undefined)setLocal(next);onOpenChange?.(next);
  }}><div data-slot="panel-title">{title}</div>{actions&&<span data-slot="panel-actions">{actions}</span>}<span data-slot="panel-toggle" aria-hidden="true">{open?'−':'+'}</span></summary>
  <div data-slot="panel-body">{children}</div>
 </details></section>;
}
