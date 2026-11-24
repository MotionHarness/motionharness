import {useId,type ComponentProps,type SVGProps} from 'react';
import {Slot} from 'radix-ui';

export function Annotation(props:ComponentProps<'span'>){
 return <span {...props} data-slot="annotation"/>;
}

export function CornerFrame({asChild=false,active=false,tone='accent',surface=false,...props}:ComponentProps<'div'>&{asChild?:boolean;active?:boolean;tone?:'accent'|'neutral';surface?:boolean}){
 const Frame=asChild?Slot.Root:'div';
 return <Frame {...(!asChild?{'data-slot':'corner-frame'}:{})} {...props} data-mh-ui-corners={tone} data-mh-ui-corner-surface={surface?'':undefined} data-active={active||undefined}/>;
}

/** The host supplies an ordinary SVG path and, optionally, its gradient transform. */
export function ConnectorLine({d,gradientTransform,delay=0,pulse=true,children,...props}:SVGProps<SVGSVGElement>&{
 d:string;gradientTransform?:string;delay?:number;pulse?:boolean;
}){
 const id=`mh-ui-thread-${useId().replaceAll(':','')}`;
 return <svg aria-hidden="true" fill="none" {...props} data-slot="connector-line">
  {pulse&&<defs><linearGradient id={id} data-slot="connector-gradient" gradientUnits={gradientTransform?'userSpaceOnUse':'objectBoundingBox'} gradientTransform={gradientTransform} x1="-.28" x2="0" y1="0" y2="0">
   <stop offset="0" stopOpacity="0"/><stop offset=".16" stopOpacity=".08"/><stop offset=".36" stopOpacity=".38"/><stop offset=".55" stopOpacity=".76"/>
   <stop offset=".71" data-slot="connector-peak"/><stop offset=".80" data-slot="connector-peak" stopOpacity=".92"/><stop offset=".91" stopOpacity=".40"/><stop offset=".97" stopOpacity=".07"/><stop offset="1" stopOpacity="0"/>
   <animate attributeName="x1" from="-.28" to="1" begin={`${delay+.45}s`} dur="3.2s" repeatCount="indefinite"/>
   <animate attributeName="x2" from="0" to="1.28" begin={`${delay+.45}s`} dur="3.2s" repeatCount="indefinite"/>
  </linearGradient></defs>}
  <path data-slot="connector-path" d={d} pathLength="1" style={{animationDelay:`${delay}s`}}/>
  {pulse&&<g stroke={`url(#${id})`}><path data-slot="connector-halo" d={d}/><path data-slot="connector-light" d={d}/></g>}
  {children}
 </svg>;
}
