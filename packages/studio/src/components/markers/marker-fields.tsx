import {Button} from '@motionharness/ui/button';
import {Checkbox} from '@motionharness/ui/checkbox';
import {Tooltip,TooltipContent,TooltipProvider,TooltipTrigger} from '@motionharness/ui/tooltip';
import type {TimeMarker} from '@motionharness/sdk';
import {useStudioI18n} from '../../lib/i18n.js';
import {useAiMarkers} from '../../studio/ai-markers.js';
import type {MarkerAttachmentDraftState} from '../../studio/useMarkerAttachments.js';

export function collapseUndoSelection({currentTarget,nativeEvent}:{currentTarget:HTMLTextAreaElement;nativeEvent:Event}):void{
 if(!('inputType' in nativeEvent)||nativeEvent.inputType!=='historyUndo')return;
 const {selectionStart,selectionEnd}=currentTarget;
 if(selectionStart!==selectionEnd)currentTarget.setSelectionRange(selectionEnd,selectionEnd);
}

export function MarkerAgentComment({marker}:{marker:Pick<TimeMarker,'agentComment'|'completion'>}){
 const {text}=useStudioI18n();
 const comment=marker.completion?.summary??marker.agentComment;
 return comment?<span className="studio-note-summary"><b>{text('Agent 批注')}</b><span>{comment}</span></span>:null;
}

export function MarkerAttachmentFeedback({state,locked,busy,className=''}:{state:MarkerAttachmentDraftState;locked:boolean;busy:boolean;className?:string}){
 const {text}=useStudioI18n();
 if(!state.error)return null;
 return <div className={`studio-marker-image-error ${className}`} role="alert"><span>{state.error}</span><Button data-telemetry-id="markers.attachment.retry" type="button" size="sm" variant="ghost" disabled={state.preparing||busy||locked} onClick={()=>void state.retry()}>{text('重试')}</Button><Button data-telemetry-id="markers.attachment.cancel" type="button" size="sm" variant="ghost" disabled={state.preparing||busy} onClick={state.cancelFailures}>{text('取消添加')}</Button></div>;
}

export function MarkerOption({label,help,checked,onChange,disabled=false,mixed=false,telemetry}:{
 label:string;help:string;checked:boolean;onChange(checked:boolean):void;disabled?:boolean;mixed?:boolean;telemetry:string;
}){
 return <TooltipProvider delayDuration={350}><Tooltip><TooltipTrigger asChild>
  <label className="studio-marker-option" data-disabled={disabled||undefined}>
   <Checkbox checked={mixed?'indeterminate':checked} aria-label={label} disabled={disabled} data-telemetry-id={telemetry}
    onCheckedChange={()=>onChange(!checked)}/><span>{label}</span>
  </label>
 </TooltipTrigger><TooltipContent className="studio-marker-option-help" side="top" sideOffset={8} collisionPadding={12} showArrow={false}>{help}</TooltipContent></Tooltip></TooltipProvider>;
}

export function MarkerKeepSwitch({checked,onChange,disabled=false,mixed=false,multiple=false,ordinary=true,telemetry='markers.keep'}:{
 checked:boolean;onChange(checked:boolean):void;disabled?:boolean;mixed?:boolean;multiple?:boolean;ordinary?:boolean;telemetry?:string;
}){
 const {text}=useStudioI18n();
 const delegate=useAiMarkers()?.markerAgentDecides&&ordinary;
 return <MarkerOption label={text('保留')} help={text(delegate?'勾选后一定保留。未勾选的普通标记在完成后由 Agent 决定是否保留。':multiple?'勾选后，Agent 确认完成任务时仍保留选中的标记；未勾选则自动移除。仅对当前选中项生效。':'勾选后，Agent 确认完成任务时仍保留这条标记；未勾选则自动移除。每条标记需单独设置。')}
  checked={checked} onChange={onChange} disabled={disabled} mixed={mixed} telemetry={telemetry}/>;
}
