import type {ComponentProps} from 'react';
import {Slot} from 'radix-ui';

/** A shared enclosure for compound controls such as editable readouts and meters.
 * It uses the same sizes and border geometry as buttons and button groups. */
export function ControlFrame({asChild=false,size='default',...props}:ComponentProps<'div'>&{
 asChild?:boolean;size?:'xs'|'sm'|'default'|'lg';
}){
 const Root=asChild?Slot.Root:'div';
 return <Root role="group" {...props} data-slot="control-frame" data-size={size}/>;
}
