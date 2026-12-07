import type {ComponentProps} from 'react';
import {Slot} from 'radix-ui';

export function Panel({asChild=false,...props}:ComponentProps<'div'>&{asChild?:boolean}){
 const Root=asChild?Slot.Root:'div';
 return <Root {...props} data-slot="panel" data-mh-ui-panel=""/>;
}
