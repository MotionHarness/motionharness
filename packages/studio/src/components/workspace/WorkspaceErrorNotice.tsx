import {StudioDiagnosticNotice} from './DiagnosticNotice.js';
import {isMissingMedia} from '../../studio/feedback.js';
import type {ReactNode} from 'react';
import {useStudioI18n} from '../../lib/i18n.js';
export function errorSummary(message:string){
 const first=message.split(/\r?\n/).find(line=>line.trim())?.trim()??message;
 return first.length>240?first.slice(0,237)+'…':first;
}
/** Keep the complete diagnostic available without covering the editing surface. */
export function WorkspaceErrorNotice({message,action,onDismiss}:{message:string;action?:ReactNode;onDismiss?():void}){
 const {text}=useStudioI18n();const summary=errorSummary(text(message));
 return <StudioDiagnosticNotice portal title={summary} diagnostic={message} action={action} onDismiss={onDismiss} dismissLabel={text('关闭')} dismissTelemetryId="monitor.notice.dismiss"
  advice={text(isMissingMedia(message)?'请找回素材原文件或替换素材，再试一次。':'请按提示检查当前操作；仍无法解决时，复制诊断以便排查。')}/>;
}
