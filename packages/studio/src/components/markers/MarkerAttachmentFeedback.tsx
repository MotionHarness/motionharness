import {Button} from '@motionharness/ui/button';
import {useStudioI18n} from '../../lib/i18n.js';
import type {MarkerAttachmentDraftState} from '../../studio/useMarkerAttachments.js';

export function MarkerAttachmentFeedback({state,locked,busy,className=''}:{state:MarkerAttachmentDraftState;locked:boolean;busy:boolean;className?:string}){
 const {text}=useStudioI18n();
 if(!state.error)return null;
 return <div className={`studio-marker-image-error ${className}`} role="alert"><span>{state.error}</span><Button data-telemetry-id="markers.attachment.retry" type="button" size="sm" variant="ghost" disabled={state.preparing||busy||locked} onClick={()=>void state.retry()}>{text('重试')}</Button><Button data-telemetry-id="markers.attachment.cancel" type="button" size="sm" variant="ghost" disabled={state.preparing||busy} onClick={state.cancelFailures}>{text('取消添加')}</Button></div>;
}
