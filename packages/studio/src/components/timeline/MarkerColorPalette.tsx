import {ColorSwatch,ColorPicker} from '@motionharness/ui/swatch';
import {markerTone} from '../markers/MarkerToken.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {MARKER_COLORS} from './TimeMarkerLane.js';

export function MarkerColorPalette({color,disabled=false,label,onChange}:{color:string;disabled?:boolean;label?:string;onChange(color:string):void}){
 const {text}=useStudioI18n();
 const custom=!MARKER_COLORS.some(item=>item.value.toLowerCase()===color.toLowerCase());
 return <fieldset className="studio-marker-colors" disabled={disabled}><legend>{label??text('颜色')}</legend><div style={{gridTemplateColumns:`repeat(${MARKER_COLORS.length+1},minmax(0,1fr))`}}>
  {MARKER_COLORS.map(item=><ColorSwatch data-telemetry-id="markers.color" key={item.value} title={text(item.label)} aria-label={text(item.label)} selected={color.toLowerCase()===item.value.toLowerCase()} color={markerTone(item.value)} onClick={()=>onChange(item.value)}/>)}
  <ColorPicker selected={custom} title={text('自定义颜色')} data-telemetry-id="markers.color.custom" aria-label={text('自定义 AI 标记颜色')} value={color} onChange={event=>onChange(event.target.value)}/>
 </div></fieldset>;
}
