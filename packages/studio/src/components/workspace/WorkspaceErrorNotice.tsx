import {MonitorNotice} from '../canvas/MonitorNotice.js';
import type {ReactNode} from 'react';
import {useStudioI18n} from '../../lib/i18n.js';
export function errorSummary(message:string){
 const first=message.split(/\r?\n/).find(line=>line.trim())?.trim()??message;
 return first.length>240?first.slice(0,237)+'…':first;
}
/** Keep the complete diagnostic available without covering the editing surface. */
export function WorkspaceErrorNotice({message,action}:{message:string;action?:ReactNode}){
 const {text}=useStudioI18n();const summary=errorSummary(text(message));
 return <MonitorNotice tone="error">
  <p>{summary}</p>
  {summary!==message&&<details><summary>{text('诊断详情')}</summary><pre>{message}</pre></details>}
  {action}
 </MonitorNotice>;
}
