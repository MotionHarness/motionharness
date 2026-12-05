import {SwatchGroup} from '@motionharness/ui/swatch-group';
import {useStudioI18n} from '../../lib/i18n.js';
import {MARKER_COLORS,markerTone} from './MarkerToken.js';

/** The marker tag colour folded to one current-colour square (progressive disclosure);
 * clicking opens the preset palette + custom colour picker upward while keeping focus
 * in the note being written. */
export function MarkerTypePicker({color,types,disabled,onChange,telemetry}:{
 color:string;types:Record<string,string>;disabled?:boolean;onChange(color:string):void;telemetry:string;
}){
 const {text}=useStudioI18n();
 const preset=(value:string)=>MARKER_COLORS.find(item=>item.value.toLowerCase()===value.toLowerCase());
 const name=(value:string)=>types[value]||text(preset(value)?.label??'自定义颜色');
 return <SwatchGroup
  className="studio-quick-types"
  label={text('类型')}
  size="xs"
  shape="square"
  ring="neutral"
  keepFocus
  collapsed
  value={color}
  options={MARKER_COLORS.map(item=>({value:item.value,label:name(item.value),display:markerTone(item.value)}))}
  onValueChange={onChange}
  disabled={disabled}
  telemetryId={telemetry}
  custom={{label:text('自定义标签颜色'),telemetryId:`${telemetry}.custom`}}
  collapse={{label:`${text('标记颜色')}：${name(color)}`,telemetryId:`${telemetry}.menu`,display:markerTone(color)}}
  name={name(color)}
 />;
}
