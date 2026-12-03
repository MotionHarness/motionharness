import {SwatchGroup} from '@motionharness/ui/swatch-group';
import {useStudioI18n} from '../../lib/i18n.js';
import {MARKER_COLORS,markerTone} from './MarkerToken.js';

/** The marker types as small swatches, the chosen one ringed, its name beside. Picking a
 * type leaves focus in the note, so writing goes on without a click back. */
export function MarkerTypePicker({color,types,disabled,onChange,telemetry}:{
 color:string;types:Record<string,string>;disabled?:boolean;onChange(color:string):void;telemetry:string;
}){
 const {text}=useStudioI18n();
 const name=(value:string)=>types[value]||text(MARKER_COLORS.find(item=>item.value===value)?.label??value);
 return <SwatchGroup className="studio-quick-types" label={text('类型')} size="xs" shape="square" ring="neutral" keepFocus
  value={color} options={MARKER_COLORS.map(item=>({value:item.value,label:name(item.value),display:markerTone(item.value)}))}
  onValueChange={onChange} disabled={disabled} telemetryId={telemetry} name={name(color)}/>;
}
