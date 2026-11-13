import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {Layers,LocateFixed} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {Popover,PopoverTrigger,PopoverContent} from '@motionharness/ui/popover';
import {useStudioI18n} from '../../lib/i18n.js';

/** An interactive hover bubble; inspecting the association never navigates. */
export function MarkerLayerBadge({name,available,reveal,style,onInspect}:{name:string;available:boolean;reveal?():void;style?:CSSProperties;onInspect?():void}){
 const {text}=useStudioI18n(),[open,setOpen]=useState(false);
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const clear=()=>{clearTimeout(timer.current);timer.current=undefined;};
 const enter=()=>{clear();onInspect?.();setOpen(true);};
 const leave=()=>{clear();timer.current=setTimeout(()=>setOpen(false),180);};
 useEffect(()=>()=>clear(),[]);
 return <span className="studio-marker-layer-badge" data-telemetry-id="markers.layer.badge" data-marker-layer-badge="" style={style}
  onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()} onContextMenu={event=>{event.preventDefault();event.stopPropagation();}}>
  <Popover open={open} onOpenChange={value=>{clear();setOpen(value);}}>
   <PopoverTrigger asChild><button type="button" className="studio-marker-layer-trigger" data-telemetry-id="markers.layer.inspect" aria-label={text('关联图层：{0}',[name])}
    onPointerEnter={enter} onPointerLeave={leave} onFocus={enter} onBlur={leave}><Layers size={5} strokeWidth={2.5} aria-hidden="true"/></button></PopoverTrigger>
   <PopoverContent className="studio-marker-layer-popover" side="top" sideOffset={6} collisionPadding={12} aria-label={text('关联图层')}
    onOpenAutoFocus={event=>event.preventDefault()} onCloseAutoFocus={event=>event.preventDefault()} onPointerEnter={()=>clear()} onPointerLeave={leave} onFocusCapture={()=>clear()}
    onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))leave();}}>
    <strong>{name}</strong>
    {available?<Button type="button" variant="outline" size="xs" className="studio-marker-layer-jump" data-telemetry-id="markers.layer.reveal" disabled={!reveal} onClick={()=>{clear();setOpen(false);reveal?.();}}><LocateFixed size={11}/>{text('定位到时间线')}</Button>:<small>{text('关联图层已不存在')}</small>}
   </PopoverContent>
  </Popover>
 </span>;
}
