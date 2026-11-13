import {createContext,useContext,useState,type ComponentProps,type ReactNode,type SyntheticEvent} from 'react';
import {createPortal} from 'react-dom';
import {Info,TriangleAlert,X} from 'lucide-react';
import {Button} from './button.js';
import {UiSurface} from '../provider.js';

const NoticeHost=createContext<HTMLDivElement|null|undefined>(undefined);

/** Declarative feedback shares an unscaled outlet and follows its owner's lifetime. */
export function NoticeStack({children,...props}:ComponentProps<'div'>){
 const [host,setHost]=useState<HTMLDivElement|null>(null);
 return <NoticeHost.Provider value={host}>
  {children}
  <UiSurface {...props} data-slot="notice-viewport"><div ref={setHost} data-slot="notice-stack"/></UiSurface>
 </NoticeHost.Provider>;
}

export type NoticeProps=Omit<ComponentProps<'div'>,'title'>&{
 title?:ReactNode;tone?:'info'|'warning'|'error';icon?:ReactNode;portal?:boolean;
 onDismiss?():void;dismissLabel?:string;dismissTelemetryId?:string;
};

export function NoticeDescription(props:ComponentProps<'p'>){
 return <p {...props} data-slot="notice-description"/>;
}

export function Notice({title,tone='info',icon,children,portal=false,onDismiss,dismissLabel,dismissTelemetryId,...props}:NoticeProps){
 const host=useContext(NoticeHost),Icon=tone==='info'?Info:TriangleAlert;
 function isolated<E extends SyntheticEvent>(handler?: (event:E)=>void){
  return portal?(event:E)=>{handler?.(event);event.stopPropagation();}:handler;
 }
 const card=<div role={tone==='error'?'alert':'status'} {...props} data-slot="notice" data-tone={tone}
  {...(portal?{'data-ui-interactive':''}:{})}
  onPointerDown={isolated(props.onPointerDown)} onPointerUp={isolated(props.onPointerUp)}
  onClick={isolated(props.onClick)} onDoubleClick={isolated(props.onDoubleClick)}
  onContextMenu={isolated(props.onContextMenu)} onKeyDown={isolated(props.onKeyDown)} onWheel={isolated(props.onWheel)}>
  <span data-slot="notice-icon" aria-hidden="true">{icon??<Icon size={16}/>}</span>
  <div data-slot="notice-content">{title&&<strong>{title}</strong>}{children}</div>
  {onDismiss&&<Button type="button" variant="ghost" size="icon-sm" data-slot="notice-dismiss" data-telemetry-id={dismissTelemetryId} aria-label={dismissLabel??'Close'} onClick={onDismiss}><X size={14}/></Button>}
 </div>;
 return !portal||host===undefined?card:host?createPortal(card,host):null;
}
