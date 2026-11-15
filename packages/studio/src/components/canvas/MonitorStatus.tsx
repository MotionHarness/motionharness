import {useEffect,useState} from 'react';
import {TriangleAlert} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {useStudioI18n} from '../../lib/i18n.js';
import {PreviewLoading} from '../moments/PreviewLoading.js';
import {errorSummary} from '../workspace/WorkspaceErrorNotice.js';
import type {MonitorState} from '../../studio/monitor-state.js';

/** Unscaled monitor chrome survives scene teardown, in Standard and Pro. */
export function MonitorStatus({state,retry,busy=false}:{state:MonitorState;retry?():void|Promise<void>;busy?:boolean}){
 const {text}=useStudioI18n(),[working,setWorking]=useState(false),[failure,setFailure]=useState<string>();
 useEffect(()=>setFailure(undefined),[state.phase,'message' in state?state.message:undefined]);
 if(state.phase==='normal')return <span hidden data-monitor-state="normal"/>;
 if(state.phase==='empty')return <div className="studio-monitor-empty" data-monitor-state="empty" role="status">{text('暂无预览')}</div>;
 const error=state.phase==='error',raw=failure||state.message,message=text(raw),summary=errorSummary(message);
 return <>
  {!error&&<PreviewLoading/>}
  <div className="studio-monitor-feedback" data-monitor-state={state.phase}>
  <div className="studio-monitor-status" data-tone={error?'error':'info'} role={error?'alert':'status'}>
   {error&&<TriangleAlert size={12} aria-hidden="true"/>}
   <span className="studio-monitor-status-label" title={message}>{summary}</span>
   {error&&<>
    <details key={message}><summary>{text('详情')}</summary><pre>{raw}</pre></details>
    {retry&&<Button variant="ghost" size="xs" data-telemetry-id="monitor.retry" disabled={busy||working} onClick={()=>{
     if(busy||working)return;setWorking(true);setFailure(undefined);
     void Promise.resolve().then(retry).catch(cause=>setFailure(String(cause))).finally(()=>setWorking(false));
    }}>{text(busy||working?'正在重试…':'重试')}</Button>}
   </>}
  </div>
  </div>
 </>;
}
