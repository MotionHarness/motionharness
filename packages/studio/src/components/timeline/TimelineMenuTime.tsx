import {DropdownMenuLabel} from '@motionharness/ui/dropdown-menu';
import {useStudioI18n} from '../../lib/i18n.js';
/** Same zero-based frame numbering as the transport's frame display. */
export function TimelineMenuTime({time,fps,end}:{time:number;fps:number;end?:number}){
 const {text}=useStudioI18n();
 const position=(value:number)=>`${Number(value.toFixed(3))} s · ${Math.round(value*fps)} ${text('帧')}`;
 return <DropdownMenuLabel>{position(time)}{end!==undefined&&end>time?` — ${position(end)}`:''}</DropdownMenuLabel>;
}
