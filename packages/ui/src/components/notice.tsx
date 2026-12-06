import {createContext,useContext,useId,useState,type ComponentProps,type ReactNode,type SyntheticEvent} from 'react';
import {createPortal} from 'react-dom';
import {ChevronDown,ChevronUp,Info,TriangleAlert,X} from 'lucide-react';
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

export type DiagnosticNoticeLabels = {
 details:string; copy:string; copied:string; copyFailed:string;
};

function CopyButton({value,label,labels}:{value:string;label:string;labels:DiagnosticNoticeLabels}){
 const [result,setResult]=useState<'copied'|'failed'>();
 return <>
  <Button type="button" variant="ghost" size="xs" onClick={async event=>{
   try {
    await event.currentTarget.ownerDocument.defaultView!.navigator.clipboard.writeText(value);
    setResult('copied');
   } catch {setResult('failed');}
  }}>{label}</Button>
  {result&&<span role="status" data-slot="notice-copy-result">{result==='copied'?labels.copied:labels.copyFailed}</span>}
 </>;
}

/** A themed, actionable error. Products supply context and recovery; the UI owns the disclosure and copy controls. */
export function DiagnosticNotice({advice,steps,diagnostic,labels,action,command,collapseLabels,defaultCollapsed=false,id,...props}:
 Omit<NoticeProps,'children'|'tone'> & {
  advice:ReactNode; steps?:readonly string[]; diagnostic?:string; labels:DiagnosticNoticeLabels; action?:ReactNode;
  command?:{label:string;value:string};
  collapseLabels?:{collapse:string;expand:string;title?:ReactNode};
  defaultCollapsed?:boolean;
 }){
 const generatedId=useId(),noticeId=id??generatedId;
 const [collapsed,setCollapsed]=useState(defaultCollapsed);
 const toggle=props.portal?undefined:collapseLabels;
 return <UiSurface data-slot="diagnostic-notice" data-collapsible={toggle?'':undefined} data-collapsed={toggle&&collapsed?'':undefined}>
  <Notice {...props} id={noticeId} tone="error" hidden={props.hidden||Boolean(toggle&&collapsed)}>
   <NoticeDescription>{advice}</NoticeDescription>
   {steps&&<ol data-slot="notice-steps">{steps.map(step=><li key={step}>{step}</li>)}</ol>}
   {(action||command)&&<div data-slot="notice-actions">
    {action}
    {command&&<CopyButton key={command.value} value={command.value} label={command.label} labels={labels}/>}
   </div>}
   {(diagnostic||command)&&<details key={diagnostic??command?.value}>
    <summary>{labels.details}</summary>
    {diagnostic&&<><pre>{diagnostic}</pre><CopyButton value={diagnostic} label={labels.copy} labels={labels}/></>}
    {command&&<pre>{command.value}</pre>}
   </details>}
  </Notice>
  {toggle&&<Button type="button" variant="ghost" size={collapsed?'xs':'icon-xs'} data-slot="notice-toggle"
   aria-expanded={!collapsed} aria-controls={noticeId} aria-label={collapsed?undefined:toggle.collapse}
   title={collapsed?undefined:toggle.collapse} onClick={()=>setCollapsed(!collapsed)}>
   {collapsed?<>{props.icon??<TriangleAlert aria-hidden="true"/>}<span data-slot="notice-short-title">{toggle.title??props.title}</span><span>{toggle.expand}</span><ChevronUp aria-hidden="true"/></>
    :<ChevronDown aria-hidden="true"/>}
  </Button>}
 </UiSurface>;
}
