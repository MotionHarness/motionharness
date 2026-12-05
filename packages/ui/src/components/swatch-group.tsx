import {useRef,useState,type ComponentProps,type CSSProperties,type KeyboardEvent,type ReactNode} from 'react';
import {Popover,PopoverContent,PopoverTrigger} from './popover.js';

export type SwatchOption={value:string;label:string;/** The colour drawn, when it differs from the value. */display?:string};

type SwatchGroupProps=Omit<ComponentProps<'div'>,'onChange'|'children'>&{
 value:string;options:readonly SwatchOption[];onValueChange(value:string):void;label:string;
 size?:'xs'|'md';shape?:'round'|'square';ring?:'accent'|'neutral';disabled?:boolean;
 /** Adds the native picker as the last slot; it is chosen whenever the value is not an option. */
 custom?:{label:string;telemetryId?:string};
 /** Renders a single current-colour key that opens the options upward. The host decides
  * when it shows by setting collapsed or data-collapsed on the group. */
 collapse?:{label:string;telemetryId?:string;display?:string};
 /** Fold into the single trigger button by default (progressive disclosure). */
 collapsed?:boolean;
 /** Shown after the swatches, e.g. the chosen type's name. */
 name?:ReactNode;
 /** Leaves focus where it was (a note being written) when opened or pressed by pointer. */
 keepFocus?:boolean;
 telemetryId?:string;
};

const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();

/** A row of colours with one chosen: radio semantics, a ring on the chosen one, arrow keys
 * move the choice, an optional custom colour, and an optional fold into one key. */
export function SwatchGroup({value,options,onValueChange,label,size='md',shape='round',ring='accent',disabled=false,custom,collapse,collapsed,name,keepFocus=false,telemetryId,...props}:SwatchGroupProps){
 const [open,setOpen]=useState(false);
 const openedByKeyboard=useRef(false);
 const rawDataCollapsed=(props as Record<string,unknown>)['data-collapsed'];
 const isCollapsed=collapsed!==undefined?collapsed:rawDataCollapsed!==undefined&&rawDataCollapsed!==false;
 const chosen=options.findIndex(option=>same(option.value,value));
 const triggerColor=collapse?.display??(chosen>=0?options[chosen].display??options[chosen].value:value);
 const items=(close?:()=>void,group?:{current:HTMLDivElement|null},stagger=false)=>{
  const move=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
   const step=event.key==='ArrowRight'||event.key==='ArrowDown'?1:event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:0;
   if(!step)return;event.preventDefault();
   const next=(index+step+options.length)%options.length;
   onValueChange(options[next].value);
   group?.current?.querySelectorAll<HTMLButtonElement>('[data-slot="swatch"]')[next]?.focus();
  };
  return <>
   {options.map((option,index)=><button key={option.value} type="button" role="radio" data-slot="swatch" aria-checked={index===chosen}
    aria-label={option.label} title={option.label} disabled={disabled} data-telemetry-id={telemetryId}
    tabIndex={index===(chosen<0?0:chosen)?0:-1}
    style={{'--mh-ui-swatch':option.display??option.value,...(stagger?{'--mh-ui-stagger-i':index}:{})} as CSSProperties}
    onMouseDown={keepFocus?event=>event.preventDefault():undefined} onKeyDown={event=>move(event,index)}
    onClick={()=>{onValueChange(option.value);close?.();}}/>)}
   {custom&&<label data-slot="swatch-custom" data-selected={chosen<0||undefined} data-disabled={disabled||undefined} title={custom.label}
    style={{'--mh-ui-swatch':value,...(stagger?{'--mh-ui-stagger-i':options.length}:{})} as CSSProperties}
    onMouseDown={keepFocus?event=>event.stopPropagation():undefined}>
    <input type="color" aria-label={custom.label} data-telemetry-id={custom.telemetryId} disabled={disabled} value={value}
     onChange={event=>onValueChange(event.target.value)}/>
   </label>}
  </>;
 };
 const inline=useRef<HTMLDivElement>(null),popover=useRef<HTMLDivElement>(null);
 return <div {...props} data-slot="swatch-group" data-size={size} data-shape={shape} data-ring={ring} data-disabled={disabled||undefined} data-collapsed={isCollapsed?'':undefined}>
  {!isCollapsed&&<div ref={inline} role="radiogroup" aria-label={label} aria-disabled={disabled||undefined} data-slot="swatch-group-items">{items(undefined,inline,false)}</div>}
  {collapse&&<Popover open={open&&!disabled} onOpenChange={setOpen}>
   <PopoverTrigger asChild>
    <button type="button" data-slot="swatch-group-trigger" data-open={open||undefined} aria-label={collapse.label} title={collapse.label} disabled={disabled}
     data-telemetry-id={collapse.telemetryId} style={{'--mh-ui-swatch':triggerColor} as CSSProperties}
     onPointerDown={()=>{openedByKeyboard.current=false;}}
     onMouseDown={keepFocus?event=>event.preventDefault():undefined}
     onKeyDown={event=>{if(['Enter',' ','ArrowDown','ArrowUp'].includes(event.key))openedByKeyboard.current=true;}}/>
   </PopoverTrigger>
   <PopoverContent side="top" align="center" sideOffset={10} data-swatch-popover="" data-mh-ui-glass="dense"
    onOpenAutoFocus={event=>{
     if(keepFocus&&!openedByKeyboard.current){event.preventDefault();return;}
     event.preventDefault();
     const target=popover.current?.querySelector<HTMLButtonElement>('[data-slot="swatch"][aria-checked="true"]')
      ??popover.current?.querySelector<HTMLButtonElement>('[data-slot="swatch"]');
     target?.focus();
    }}
    onCloseAutoFocus={event=>{
     const fromKeyboard=openedByKeyboard.current;
     openedByKeyboard.current=false;
     if(keepFocus&&!fromKeyboard)event.preventDefault();
    }}>
    <div ref={popover} role="radiogroup" aria-label={label} data-slot="swatch-group-items" data-size="md" data-shape={shape} data-ring={ring}>{items(()=>setOpen(false),popover,true)}</div>
   </PopoverContent>
  </Popover>}
  {name!==undefined&&<span data-slot="swatch-group-name">{name}</span>}
 </div>;
}
