import {useRef,useState,type ComponentProps,type CSSProperties,type KeyboardEvent,type ReactNode} from 'react';
import {Popover,PopoverContent,PopoverTrigger} from './popover.js';

export type SwatchOption={value:string;label:string;/** The colour drawn, when it differs from the value. */display?:string};

type SwatchGroupProps=Omit<ComponentProps<'div'>,'onChange'|'children'>&{
 value:string;options:readonly SwatchOption[];onValueChange(value:string):void;label:string;
 size?:'xs'|'md';shape?:'round'|'square';ring?:'accent'|'neutral';disabled?:boolean;
 /** Adds the native picker as the last slot; it is chosen whenever the value is not an option. */
 custom?:{label:string;telemetryId?:string};
 /** Renders a single current-colour key that opens the options upward. The host decides
  * when it shows by setting data-collapsed on the group (e.g. from a container query). */
 collapse?:{label:string;telemetryId?:string};
 /** Shown after the swatches, e.g. the chosen type's name. */
 name?:ReactNode;
 /** Leaves focus where it was (a note being written) when a swatch is pressed. */
 keepFocus?:boolean;
 telemetryId?:string;
};

const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();

/** A row of colours with one chosen: radio semantics, a ring on the chosen one, arrow keys
 * move the choice, an optional custom colour, and an optional fold into one key. */
export function SwatchGroup({value,options,onValueChange,label,size='md',shape='round',ring='accent',disabled=false,custom,collapse,name,keepFocus=false,telemetryId,...props}:SwatchGroupProps){
 const [open,setOpen]=useState(false);
 const chosen=options.findIndex(option=>same(option.value,value));
 const items=(close?:()=>void,group?:{current:HTMLDivElement|null})=>{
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
    tabIndex={index===(chosen<0?0:chosen)?0:-1} style={{'--mh-ui-swatch':option.display??option.value} as CSSProperties}
    onMouseDown={keepFocus?event=>event.preventDefault():undefined} onKeyDown={event=>move(event,index)}
    onClick={()=>{onValueChange(option.value);close?.();}}/>)}
   {custom&&<label data-slot="swatch-custom" data-selected={chosen<0||undefined} data-disabled={disabled||undefined} title={custom.label}
    style={{'--mh-ui-swatch':value} as CSSProperties}>
    <input type="color" aria-label={custom.label} data-telemetry-id={custom.telemetryId} disabled={disabled} value={value}
     onChange={event=>onValueChange(event.target.value)}/>
   </label>}
  </>;
 };
 const inline=useRef<HTMLDivElement>(null),popover=useRef<HTMLDivElement>(null);
 return <div {...props} data-slot="swatch-group" data-size={size} data-shape={shape} data-ring={ring} data-disabled={disabled||undefined}>
  <div ref={inline} role="radiogroup" aria-label={label} aria-disabled={disabled||undefined} data-slot="swatch-group-items">{items(undefined,inline)}</div>
  {collapse&&<Popover open={open&&!disabled} onOpenChange={setOpen}>
   <PopoverTrigger asChild>
    <button type="button" data-slot="swatch-group-trigger" aria-label={collapse.label} title={collapse.label} disabled={disabled}
     data-telemetry-id={collapse.telemetryId} style={{'--mh-ui-swatch':value} as CSSProperties}/>
   </PopoverTrigger>
   <PopoverContent side="top" align="center" sideOffset={10} data-swatch-popover="" data-mh-ui-glass="dense">
    <div ref={popover} role="radiogroup" aria-label={label} data-slot="swatch-group-items" data-size={size} data-shape={shape} data-ring={ring}>{items(()=>setOpen(false),popover)}</div>
   </PopoverContent>
  </Popover>}
  {name!==undefined&&<span data-slot="swatch-group-name">{name}</span>}
 </div>;
}
