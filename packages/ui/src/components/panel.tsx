import type {ComponentProps} from 'react';
import {Slot} from 'radix-ui';

/** A content surface for forms and information. The host owns spacing. */
export function Panel({asChild=false,...props}:ComponentProps<'div'>&{asChild?:boolean}){
 const Root=asChild?Slot.Root:'div';
 return <Root {...props} data-slot="panel" data-mh-ui-panel=""/>;
}
