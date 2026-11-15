import {useStudioI18n} from '../../lib/i18n.js';
import {MarkerOption} from './MarkerOption.js';

/** One per-request completion policy, shared by glass composers and solid panels. */
export function MarkerKeepSwitch({checked,onChange,disabled=false,mixed=false,multiple=false,telemetry='markers.keep'}:{
 checked:boolean;onChange(checked:boolean):void;disabled?:boolean;mixed?:boolean;multiple?:boolean;telemetry?:string;
}){
 const {text}=useStudioI18n();
 return <MarkerOption label={text('保留')} help={text(multiple?'勾选后，Agent 确认完成任务时仍保留选中的标记；未勾选则自动移除。仅对当前选中项生效。':'勾选后，Agent 确认完成任务时仍保留这条标记；未勾选则自动移除。每条标记需单独设置。')}
  checked={checked} onChange={onChange} disabled={disabled} mixed={mixed} telemetry={telemetry}/>;
}
