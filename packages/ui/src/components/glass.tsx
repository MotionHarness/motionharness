import type {ComponentProps} from 'react';
import {Slot} from 'radix-ui';

export type GlassSurfaceProps=ComponentProps<'div'>&{
 asChild?:boolean;
 variant?:'default'|'dense'|'edge';
 active?:boolean;
};

export function GlassSurface({asChild=false,variant='default',active=false,...props}:GlassSurfaceProps){
 const Surface=asChild?Slot.Root:'div';
 return <Surface {...(!asChild?{'data-slot':'glass-surface'}:{})} {...props} data-mh-ui-glass={variant} data-active={active||undefined}/>;
}

export function GlassToolbar(props:GlassSurfaceProps){
 return <GlassSurface role="group" data-slot="glass-toolbar" {...props}/>;
}
