import type {ComponentProps} from 'react';
import {Slot} from 'radix-ui';

/** A container for fields; its own width selects the responsive field layout. */
export function FieldGroup({asChild=false,variant,...props}:ComponentProps<'div'>&{asChild?:boolean;variant?:'inset'}){
 const Root=asChild?Slot.Root:'div';return <Root {...props} data-slot="field-group" data-variant={variant}/>;
}
export function Field({layout='responsive',density='compact',...props}:ComponentProps<'section'>&{layout?:'stacked'|'inline'|'responsive';density?:'compact'|'comfortable'}){
 return <section {...props} data-slot="field" data-layout={layout} data-density={density}/>;
}
export function FieldHeader(props:ComponentProps<'header'>){return <header {...props} data-slot="field-header"/>;}
export function FieldLabel(props:ComponentProps<'label'>){return <label {...props} data-slot="field-label"/>;}
export function FieldActions(props:ComponentProps<'div'>){return <div {...props} data-slot="field-actions"/>;}
export function FieldControl(props:ComponentProps<'div'>){return <div {...props} data-slot="field-control"/>;}
export function FieldDescription(props:ComponentProps<'small'>){return <small {...props} data-slot="field-description"/>;}
export function FieldMessage(props:ComponentProps<'div'>){return <div role="alert" {...props} data-slot="field-message"/>;}
