import type {ComponentProps} from 'react';

/** A thin progress rail. With a value (0–1) it fills; without one it sweeps, or with
 * `variant="striped"` it runs stripes. It never invents a percentage. */
export function ProgressRail({value,variant='fill',size='sm',tone='accent',label,valueText,...props}:Omit<ComponentProps<'div'>,'children'>&{
 value?:number;variant?:'fill'|'striped';size?:'hairline'|'sm'|'md';tone?:'accent'|'danger'|'muted';label:string;valueText?:string;
}){
 const known=value!==undefined&&Number.isFinite(value);
 const ratio=known?Math.min(1,Math.max(0,value!)):undefined;
 return <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
  aria-valuenow={ratio===undefined?undefined:Math.round(ratio*100)} aria-valuetext={valueText}
  {...props} data-slot="progress-rail" data-variant={variant} data-size={size} data-tone={tone} data-indeterminate={ratio===undefined||undefined}>
  <span data-slot="progress-rail-fill" style={ratio===undefined||variant==='striped'?undefined:{width:`${ratio*100}%`}}/>
 </div>;
}
