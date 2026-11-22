import type {ComponentProps,CSSProperties} from 'react';
import {Pencil} from 'lucide-react';

type ColorInputProps = Omit<ComponentProps<'input'>,'type'>;

export function ColorSwatch({color,selected=false,...props}:ComponentProps<'button'>&{color:string;selected?:boolean}){
 return <button type="button" aria-pressed={selected} {...props} data-slot="color-swatch" style={{...props.style,'--swatch-color':color} as CSSProperties}><span aria-hidden="true"/></button>;
}
export function ColorInput(props:ColorInputProps){return <input {...props} type="color" data-slot="color-input"/>;}

/** Opens the native picker from the custom slot in a palette. */
export function ColorPicker({selected=false,title,...props}:ColorInputProps&{selected?:boolean}){
 return <label data-slot="color-picker" data-selected={selected||undefined} title={title}>
  <span aria-hidden="true"><Pencil size={11}/></span>
  <ColorInput {...props}/>
 </label>;
}

export function Thumbnail(props:ComponentProps<'span'>){return <span {...props} data-slot="thumbnail"/>;}
