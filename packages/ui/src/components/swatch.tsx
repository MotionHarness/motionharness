import type {ComponentProps,CSSProperties} from 'react';

export function ColorSwatch({color,selected=false,...props}:ComponentProps<'button'>&{color:string;selected?:boolean}){
 return <button type="button" aria-pressed={selected} {...props} data-slot="color-swatch" style={{...props.style,'--swatch-color':color} as CSSProperties}><span aria-hidden="true"/></button>;
}
export function ColorInput(props:Omit<ComponentProps<'input'>,'type'>){return <input {...props} type="color" data-slot="color-input"/>;}
export function Thumbnail(props:ComponentProps<'span'>){return <span {...props} data-slot="thumbnail"/>;}
