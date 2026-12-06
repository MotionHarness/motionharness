import {useRef,useState,type ReactNode} from 'react';
import type {MarkerTarget} from '@motionharness/sdk';
import {DropdownMenuItem,DropdownMenuLabel} from '@motionharness/ui/dropdown-menu';
import {PointerMenu} from '../common/PointerMenu.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {markerTargetIdentity,useAiMarkers} from '../../studio/ai-markers.js';
import {MarkerFlag} from './MarkerGlyph.js';
import {markerColor} from '../markers/MarkerToken.js';

/** A semantic target shared by the annotation tool and right-click entry. */
export function AiMarkerTarget({target,children,className,showMarkers=true}:{target?:MarkerTarget;children:ReactNode;className?:string;showMarkers?:boolean}){
 const services=useAiMarkers(),{text}=useStudioI18n();
 const [menu,setMenu]=useState<{x:number;y:number;anchor:DOMRect}>();
 // The claimed click stays blocked after pointer-down exits the single-use tool.
 const markerClick=useRef(false);
 if(!services||!target)return <>{children}</>;
 const identity=markerTargetIdentity(target),markers=showMarkers?services.markers.filter(marker=>markerTargetIdentity(marker.target)===identity):[];
 return <div className={className??'studio-ai-target'} data-ai-marker-target={identity}
  onClickCapture={event=>{if((services.active||markerClick.current)&&event.currentTarget.contains(event.target as Node)&&!(event.target as Element).closest('[data-time-marker-id]')){markerClick.current=false;event.preventDefault();event.stopPropagation();}}}
  onPointerDownCapture={event=>{markerClick.current=false;if(!services.active||services.locked||event.button!==0||(event.target as Element).closest('[data-time-marker-id]')||(event.target as Element).closest('[data-ai-marker-target]')!==event.currentTarget)return;markerClick.current=true;event.preventDefault();event.stopPropagation();void services.add({target},event.currentTarget.getBoundingClientRect());}}
  onContextMenu={event=>{if((event.target as Element).closest('[data-time-marker-id]'))return;event.preventDefault();event.stopPropagation();setMenu({x:event.clientX,y:event.clientY,anchor:event.currentTarget.getBoundingClientRect()});}}>
  {children}
  {markers.length>0&&<span className="studio-ai-target-markers">{markers.map(marker=><button type="button" key={marker.id} data-time-marker-id={marker.id} data-telemetry-id="markers.target.open" className="studio-ai-target-marker" aria-label={text('编辑 AI 标记：{0}',[marker.label])} aria-pressed={services.selected.some(ref=>ref.id===marker.id)}
   onPointerDown={event=>event.stopPropagation()} onPointerEnter={event=>services.open(marker.id,event.currentTarget.getBoundingClientRect(),'hover')} onPointerLeave={services.leave}
   onClick={event=>{event.stopPropagation();services.select(marker.id,marker.timeSpace==='project'?marker.start:marker.occurrences[0]?.start,event.shiftKey||event.metaKey||event.ctrlKey);services.open(marker.id,event.currentTarget.getBoundingClientRect());}}>
    <MarkerFlag color={markerColor(marker)} compact={marker.origin==='agent'} completed={Boolean(marker.completion)} autoDelete={marker.onResolve==='delete'}/>
  </button>)}</span>}
  {menu&&<PointerMenu point={menu} close={()=>setMenu(undefined)}><DropdownMenuLabel>{text('AI 能看到备注及对应对象')}</DropdownMenuLabel><DropdownMenuItem data-telemetry-id="markers.target.add" disabled={services.locked} onSelect={()=>{void services.add({target},menu.anchor);setMenu(undefined);}}>{text('添加 AI 标记')}</DropdownMenuItem></PointerMenu>}
 </div>;
}
