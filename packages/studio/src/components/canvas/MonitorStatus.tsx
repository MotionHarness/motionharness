import {useCallback,useContext,useEffect,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {Button} from '@motionharness/ui/button';
import {useStudioI18n} from '../../lib/i18n.js';
import {StudioDiagnosticNotice} from '../workspace/DiagnosticNotice.js';
import {PreviewLoading} from '../moments/PreviewLoading.js';
import {OpeningBall} from '../moments/OpeningBall.js';
import {AssetCenterNavigation} from '../assets/AssetCenterNavigation.js';
import type {MonitorProblem,MonitorState} from '../../studio/monitor-state.js';
import {projectFailure} from '../../studio/transport.js';
import {isMissingMedia,missingMediaName} from '../../studio/feedback.js';
import {useStudioFeatures} from '../../studio/studio-features.js';

function guidance(problem:MonitorProblem,local:boolean,assets:boolean,hostStopped:boolean){
 if(problem.kind==='connection'){
  const {error:diagnostic,errorCode,retryCommand}=problem.failure;
  const retry=local?'再次检测':'重新连接';
  const busyLabel=local?'正在检测…':'正在重试…';
  if(errorCode==='studio_local_network_denied')return {
   title:'本机服务启动被权限拦截',
   advice:'请允许 Agent 在本机启动 MotionHarness，或在自己的终端打开工程。',
   command:retryCommand,diagnostic,retry,busyLabel,
  };
  if(errorCode==='PROJECT_REOPEN_BLOCKED')return {title:'暂时无法重新打开工程',
   advice:'请先确认或取消当前编辑，再再次检测。',diagnostic,retry,busyLabel};
  if(errorCode==='SESSION_UNAVAILABLE')return {title:'工程会话已失效',
   advice:'点击「再次检测」可重新连接并恢复会话。',diagnostic,retry,busyLabel};
  const steps=[
   '回到此前制作该项目的 Agent 对话，发送「请启动该工程，并打开 Studio」。',
   '如果仍无法启动，请向 Agent 发送「请在该工程目录运行 mh doctor，根据诊断结果修复问题。如果找不到 mh，请检查并修复 MotionHarness CLI 的本机全局安装。修复后请启动该工程并打开 Studio。」',
  ];
  return local?(hostStopped?{
   title:'本机服务已停止',diagnostic,retry,busyLabel,
   advice:'当前无法连接到本机 MotionHarness 服务，启动服务后可再次检测或切回页面自动恢复：',
   steps,
  }:{
   title:'Studio 连不上本机工程',diagnostic,retry,busyLabel,
   advice:'点击「再次检测」确认连接；如果仍连不上，请尝试以下操作：',
   steps,
  }):{title:'工程连接已断开',diagnostic,retry,busyLabel,advice:'请重新连接；如果还不行，复制诊断以便排查。'};
 }
 const {diagnostic}=problem;
 if(isMissingMedia(diagnostic))return {
  title:'预览所需的素材不可用',advice:assets?'请在素材中心找回原文件或替换素材。':local?'请恢复工程中的素材原件，或把诊断发给 Agent。':'请恢复缺失的素材后再重试预览。',
  diagnostic,retry:problem.kind==='startup'?'重试':'重试预览',busyLabel:'正在重试…',missingMedia:true,
 };
 if(problem.kind==='source')return {
  title:problem.showingPrevious?'新版源码无法预览，正在显示上一版':'新版源码无法预览',
  advice:local?'如果 Agent 还在修改，请等它完成；如果已经完成，把诊断发给它修复。':'请检查诊断详情中的源码错误，修复后再打开预览。',
  diagnostic,
 };
 if(problem.kind==='startup')return {
  title:'暂时无法打开工程',advice:local?'请确认工程目录仍可访问后重试；仍失败时把诊断发给 Agent。':'请重试；仍失败时复制诊断以便排查。',
  diagnostic,retry:'重试',busyLabel:'正在重试…',
 };
 return {title:'预览失败',advice:local?'重试预览；如果还不行，把诊断发给 Agent。':'重试预览；如果还不行，复制诊断以便排查。',diagnostic,retry:'重试预览',busyLabel:'正在重试…'};
}

const previousPictureTitle=(kind:MonitorProblem['kind'])=>
 kind==='source'?'新版源码无法预览，正在显示上一版':'预览失败，正在显示上一帧';

function formatCheckTime(date:Date){
 return [date.getHours(),date.getMinutes(),date.getSeconds()].map(value=>String(value).padStart(2,'0')).join(':');
}

function MonitorFailure({problem,retry,busy,hasPicture}:{problem:MonitorProblem;retry?:()=>void|Promise<void>;busy:boolean;hasPicture:boolean}){
 const {text}=useStudioI18n(),local=useStudioFeatures().projectFiles;
 const assets=useContext(AssetCenterNavigation);
 const inFlight=useRef(false),[working,setWorking]=useState(false);
 const [retryFailure,setRetryFailure]=useState<ReturnType<typeof projectFailure>>();
 const [hostStopped,setHostStopped]=useState(false);
 const [checkedAt,setCheckedAt]=useState<string>();
 const diagnostic=problem.kind==='connection'?problem.failure.error:problem.diagnostic;
 const problemErrorCode=problem.kind==='connection'?problem.failure.errorCode:undefined;
 useEffect(()=>setRetryFailure(undefined),[diagnostic]);
 useEffect(()=>{if(problemErrorCode)setHostStopped(false);},[problemErrorCode]);
 const feedback=guidance(problem.kind==='connection'&&retryFailure?.errorCode?
  {...problem,failure:retryFailure}:problem,local,Boolean(assets),hostStopped);
 const name=feedback.missingMedia?missingMediaName(feedback.diagnostic):undefined;
 const openAssets=feedback.missingMedia&&assets;
 const previous=hasPicture&&problem.kind!=='connection';
 const compactTitle=previous?text(previousPictureTitle(problem.kind)):undefined;
 return <StudioDiagnosticNotice title={text(feedback.title)} advice={<>
   {name&&<><bdi className="studio-monitor-asset-name">{name}</bdi>{' '}</>}{text(feedback.advice)}
   {hostStopped&&checkedAt&&problem.kind==='connection'&&!retryFailure?.errorCode&&!problemErrorCode&&<> {text('上次检测 {0}，仍未连接到本机服务。',[checkedAt])}</>}
  </>}
  icon={<span className="studio-monitor-glyph" data-monitor-glyph="" aria-hidden="true">!</span>}
  steps={feedback.steps?.map(step=>text(step))}
  diagnostic={retryFailure?.error??feedback.diagnostic} aria-busy={busy||working}
  defaultCollapsed={previous}
  collapseLabels={hasPicture?{collapse:text('收起提示'),expand:text('怎么解决'),title:compactTitle}:undefined}
  command={feedback.command?{label:text('复制打开命令'),value:feedback.command}:undefined}
  action={(openAssets||retry&&feedback.retry)&&<>
   {openAssets&&<Button type="button" variant="default" size="sm" data-telemetry-id="monitor.open-assets" onClick={()=>openAssets.open(name)}>{text('打开素材中心')}</Button>}
   {retry&&feedback.retry&&<Button type="button" variant={openAssets?'outline':'default'} size="sm" data-telemetry-id="monitor.retry"
   disabled={busy||working} onClick={()=>{
    if(busy||inFlight.current)return;
    inFlight.current=true;setWorking(true);setRetryFailure(undefined);
    void Promise.resolve().then(retry).catch(cause=>{
     const failure=projectFailure(cause);
     setRetryFailure(failure);
     if(problem.kind==='connection'&&local){
      setCheckedAt(formatCheckTime(new Date()));
      setHostStopped(!failure.errorCode);
     }
    }).finally(()=>{inFlight.current=false;setWorking(false);});
   }}>{text(busy||working?(feedback.busyLabel??'正在重试…'):feedback.retry)}</Button>}
  </>}/>;
}

/** Unscaled monitor feedback, shared by Standard and Pro. */
export function MonitorStatus({state,retry,busy=false,presentedGeneration,picture,opening=false}:{
 state:MonitorState;retry?():void|Promise<void>;busy?:boolean;presentedGeneration?:string;picture?:{width:number;height:number};opening?:boolean;
}){
 const {text}=useStudioI18n(),previous=useRef<string|undefined>(undefined),[updated,setUpdated]=useState<string>();
 const notice=useRef<HTMLDivElement>(null);
 const [surface,setSurface]=useState<HTMLElement>();
 const attach=useCallback((node:HTMLElement|null)=>{
  if(node)setSurface(node.closest<HTMLElement>('.studio-board-shell')??node.parentElement??undefined);
 },[]);
 useEffect(()=>{
  if(!presentedGeneration){setUpdated(undefined);return;}
  const changed=previous.current!==undefined&&previous.current!==presentedGeneration;
  previous.current=presentedGeneration;
  setUpdated(changed?presentedGeneration:undefined);
  if(changed){const timer=setTimeout(()=>setUpdated(undefined),5000);return ()=>clearTimeout(timer);}
 },[presentedGeneration]);
 const showUpdated=state.phase==='normal'&&updated!==undefined&&updated===presentedGeneration;
 const compactFailure=state.phase==='error'&&state.hasPicture&&state.problem.kind!=='connection';
 const aspect=picture&&picture.width>0&&picture.height>0?picture.width/picture.height:undefined;
 return <>
  <span ref={attach} className="studio-monitor-announcement" aria-live="polite" aria-atomic="true">
   {compactFailure?text(previousPictureTitle(state.problem.kind)):null}
  </span>
  {surface&&createPortal(<OpeningBall phase={state.phase} notice={notice} opening={opening} firstFrame={presentedGeneration!==undefined}/>,surface)}
  {state.phase==='loading'&&<PreviewLoading/>}
  {state.phase==='empty'?<div className="studio-monitor-empty" data-monitor-state="empty" role="status">{text('暂无预览')}</div>
  :state.phase==='normal'&&!showUpdated?<span hidden data-monitor-state="normal"/>
  :<div ref={notice} className="studio-monitor-feedback" data-monitor-state={state.phase}
   data-error-placement={state.phase==='error'?(state.hasPicture?'edge':'center'):undefined} data-studio-canvas-overlay=""
   style={aspect?{'--studio-feedback-fit-width':`${aspect*100}cqh`,'--studio-feedback-fit-height':`${100/aspect}cqw`} as CSSProperties:undefined}>
   {state.phase==='error'?<div className="studio-monitor-status">
    <MonitorFailure key={state.problem.kind} problem={state.problem} hasPicture={state.hasPicture} busy={busy} retry={retry}/>
   </div>:<div className="studio-monitor-status" data-updated={showUpdated||undefined} role="status">
    {text(state.phase==='loading'?(previous.current?state.message:'正在准备预览…'):'源码已更新')}
   </div>}
  </div>}
 </>;
}
