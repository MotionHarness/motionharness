import {Fragment,type ComponentProps,type ReactNode} from 'react';

/** A keycap. `xs` sits inside running text and buttons; `sm` lists shortcuts. */
export function Kbd({size='xs',tone='default',...props}:ComponentProps<'kbd'>&{size?:'xs'|'sm';tone?:'default'|'accent'}){
 return <kbd {...props} data-slot="kbd" data-size={size} data-tone={tone}/>;
}

/** Keys pressed together or in turn, in their native order. */
export function KbdGroup({keys,separator,size,tone,...props}:Omit<ComponentProps<'span'>,'children'>&{keys:ReactNode[];separator?:ReactNode;size?:'xs'|'sm';tone?:'default'|'accent'}){
 return <span {...props} data-slot="kbd-group">{keys.map((key,index)=><Fragment key={index}>
  {index>0&&separator!==undefined&&<span data-slot="kbd-separator" aria-hidden="true">{separator}</span>}
  <Kbd size={size} tone={tone}>{key}</Kbd>
 </Fragment>)}</span>;
}
