import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {Button} from '@motionharness/ui/button';
import {useStudioI18n} from '../../lib/i18n.js';
import {StudioDiagnosticNotice} from '../workspace/DiagnosticNotice.js';
import {PreviewLoading} from '../moments/PreviewLoading.js';
import type {MonitorProblem,MonitorState} from '../../studio/monitor-state.js';
import {projectFailure} from '../../studio/transport.js';
import {isMissingMedia} from '../../studio/feedback.js';
import {useStudioFeatures} from '../../studio/studio-features.js';

function guidance(problem:MonitorProblem,local:boolean){
 if(problem.kind==='connection'){
  const {error:diagnostic,errorCode,retryCommand}=problem.failure;
  const retry=local?'重新打开工程':'重新连接';
  if(errorCode==='studio_local_network_denied')return {
   title:'本机服务启动被权限拦截',
   advice:'请允许 Agent 在本机启动 MotionHarness，或在自己的终端打开工程。',
   command:retryCommand,diagnostic,retry,
  };
  if(errorCode==='PROJECT_REOPEN_BLOCKED')return {title:'暂时无法重新打开工程',
   advice:'请先确认或取消当前编辑，再重新打开工程。',diagnostic,retry};
  if(errorCode==='SESSION_UNAVAILABLE')return {title:'工程会话已失效',
   advice:'重新打开工程可建立新的会话。',diagnostic,retry};
  return local?{
   title:'Studio 连不上本机工程',diagnostic,retry,
   advice:'如果重新打开仍失败，请尝试以下操作：',
   steps:[
    '回到此前制作该项目的 Agent 对话，发送「请启动该工程，并打开 Studio」。',
    '如果仍无法启动，可能是 MotionHarness CLI 只安装在了 Agent 的沙箱里。请向 Agent 发送「请检查 MotionHarness CLI 能否在本机全局运行，如有需要，请在本机全局安装。如果权限不足，请先向我申请在本机执行命令的权限。安装后请启动该工程并打开 Studio。」如果你的 Agent 不支持按次授权，但提供「完全访问」选项，可以开启后重试。',
   ],
  }:{title:'工程连接已断开',diagnostic,retry,advice:'请重新连接；如果还不行，复制诊断以便排查。'};
 }
 const {diagnostic}=problem;
 if(isMissingMedia(diagnostic))return {
  title:'预览所需的素材不可用',advice:local?'请在素材库找回原文件或替换素材，再重试预览。':'请恢复缺失的素材后再重试预览。',
  diagnostic,retry:'重试预览',
 };
 if(problem.kind==='source')return {
  title:problem.showingPrevious?'新版源码无法预览，正在显示上一版':'新版源码无法预览',
  advice:local?'如果 Agent 还在修改，请等它完成；如果已经完成，把诊断发给它修复。':'请检查诊断详情中的源码错误，修复后再打开预览。',
  diagnostic,
 };
 if(problem.kind==='startup')return {
  title:'暂时无法打开工程',advice:local?'请确认工程目录仍可访问，再重新打开；仍失败时把诊断发给 Agent。':'请重新打开工程；仍失败时复制诊断以便排查。',
  diagnostic,retry:'重新打开工程',
 };
 return {title:'预览失败',advice:local?'重试预览；如果还不行，把诊断发给 Agent。':'重试预览；如果还不行，复制诊断以便排查。',diagnostic,retry:'重试预览'};
}

function MonitorFailure({problem,retry,busy}:{problem:MonitorProblem;retry?:()=>void|Promise<void>;busy:boolean}){
 const {text}=useStudioI18n(),local=useStudioFeatures().projectFiles;
 const inFlight=useRef(false),[working,setWorking]=useState(false);
 const [retryFailure,setRetryFailure]=useState<ReturnType<typeof projectFailure>>();
 const diagnostic=problem.kind==='connection'?problem.failure.error:problem.diagnostic;
 useEffect(()=>setRetryFailure(undefined),[diagnostic]);
 const feedback=guidance(problem.kind==='connection'&&retryFailure?.errorCode?
  {...problem,failure:retryFailure}:problem,local);
 return <StudioDiagnosticNotice title={text(feedback.title)} advice={text(feedback.advice)}
  steps={feedback.steps?.map(step=>text(step))}
  diagnostic={retryFailure?.error??feedback.diagnostic} aria-busy={busy||working}
  collapseLabels={problem.kind!=='startup'?{collapse:text('收起提示'),expand:text('怎么解决')}:undefined}
  command={feedback.command?{label:text('复制打开命令'),value:feedback.command}:undefined}
  action={retry&&feedback.retry&&<Button type="button" variant="outline" size="xs" data-telemetry-id="monitor.retry"
   disabled={busy||working} onClick={()=>{
    if(busy||inFlight.current)return;
    inFlight.current=true;setWorking(true);setRetryFailure(undefined);
    void Promise.resolve().then(retry).catch(cause=>setRetryFailure(projectFailure(cause))).finally(()=>{inFlight.current=false;setWorking(false);});
   }}>{text(busy||working?'正在重试…':feedback.retry)}</Button>}/>;
}

/** Unscaled monitor feedback, shared by Standard and Pro. */
export function MonitorStatus({state,retry,busy=false,presentedGeneration,picture}:{
 state:MonitorState;retry?():void|Promise<void>;busy?:boolean;presentedGeneration?:string;picture?:{width:number;height:number};
}){
 const {text}=useStudioI18n(),previous=useRef<string|undefined>(undefined),[updated,setUpdated]=useState<string>();
 useEffect(()=>{
  if(!presentedGeneration){setUpdated(undefined);return;}
  const changed=previous.current!==undefined&&previous.current!==presentedGeneration;
  previous.current=presentedGeneration;
  setUpdated(changed?presentedGeneration:undefined);
  if(changed){const timer=setTimeout(()=>setUpdated(undefined),5000);return ()=>clearTimeout(timer);}
 },[presentedGeneration]);
 if(state.phase==='empty')return <div className="studio-monitor-empty" data-monitor-state="empty" role="status">{text('暂无预览')}</div>;
 const showUpdated=state.phase==='normal'&&updated!==undefined&&updated===presentedGeneration;
 if(state.phase==='normal'&&!showUpdated)return <span hidden data-monitor-state="normal"/>;
 const aspect=picture&&picture.width>0&&picture.height>0?picture.width/picture.height:undefined;
 return <>
  {state.phase==='loading'&&<PreviewLoading/>}
  <div className="studio-monitor-feedback" data-monitor-state={state.phase}
   style={aspect?{'--studio-feedback-fit-width':`${aspect*100}cqh`,'--studio-feedback-fit-height':`${100/aspect}cqw`} as CSSProperties:undefined}>
   {state.phase==='error'?<div className="studio-monitor-status">
    <MonitorFailure key={state.problem.kind} problem={state.problem} busy={busy} retry={retry}/>
   </div>:<div className="studio-monitor-status" data-updated={showUpdated||undefined} role="status">
    {text(state.phase==='loading'?(previous.current?state.message:'正在准备预览…'):'源码已更新')}
   </div>}
  </div>
 </>;
}
