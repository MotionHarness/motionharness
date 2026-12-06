import type {ComponentProps,CSSProperties} from 'react';

/** Receives display values only. Sampling and audio resources belong to hosts. */
export function Meter({value,min=-60,max=0,segments=18,warning=-12,clip=-3,label,valueText,...props}:
 Omit<ComponentProps<'div'>,'children'>&{value:number;min?:number;max?:number;segments?:number;warning?:number;clip?:number;label:string;valueText?:string}){
 if(!Number.isFinite(min)||!Number.isFinite(max)||max<=min||!Number.isInteger(segments)||segments<1||segments>256)throw new RangeError('Meter requires finite min < max and 1–256 integer segments');
 const level=Math.max(min,Math.min(max,Number.isFinite(value)?value:min)),lit=Math.ceil((level-min)/(max-min)*segments);
 return <div {...props} data-slot="meter" role="meter" aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={level} aria-valuetext={valueText}>
  <span data-slot="meter-label" aria-hidden="true">{label}</span><div data-slot="meter-segments" aria-hidden="true">{Array.from({length:segments},(_,index)=>{
   const upper=min+(index+1)/segments*(max-min),tone=upper>=clip?'clip':upper>=warning?'warning':'safe';
   return <i key={index} data-lit={index<lit||undefined} data-tone={tone} style={{'--meter-color':`var(--mh-ui-meter-${tone})`} as CSSProperties}/>;
  })}</div>
 </div>;
}
