import type {CSSProperties} from 'react';
import {useStudioI18n} from '../../lib/i18n.js';
import {MARKER_COLORS,markerTone} from './MarkerToken.js';

/** The marker types as small swatches, the chosen one ringed, its name beside. Picking a
 * type leaves focus in the note, so writing goes on without a click back. */
export function MarkerTypePicker({color,types,disabled,onChange,telemetry}:{
 color:string;types:Record<string,string>;disabled?:boolean;onChange(color:string):void;telemetry:string;
}){
 const {text}=useStudioI18n();
 const name=(value:string)=>types[value]||text(MARKER_COLORS.find(item=>item.value===value)?.label??value);
 return <div className="studio-quick-types" role="radiogroup" aria-label={text('类型')}>
  {MARKER_COLORS.map(item=><button key={item.value} type="button" role="radio" aria-checked={color===item.value} data-telemetry-id={telemetry}
   title={name(item.value)} disabled={disabled} style={{'--swatch':markerTone(item.value)} as CSSProperties}
   onMouseDown={event=>event.preventDefault()} onClick={()=>onChange(item.value)}/>)}
  <span>{name(color)}</span>
 </div>;
}
