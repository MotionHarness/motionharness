import type {TimeMarker} from '@motionharness/sdk';
import {useStudioI18n} from '../../lib/i18n.js';

export function MarkerAgentComment({marker}:{marker:Pick<TimeMarker,'agentComment'|'completion'>}){
 const {text}=useStudioI18n();
 const comment=marker.completion?.summary??marker.agentComment;
 return comment?<span className="studio-note-summary"><b>{text('Agent 批注')}</b><span>{comment}</span></span>:null;
}
