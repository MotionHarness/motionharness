import {createContext,useCallback,useContext,useEffect,useState,type ReactNode,type RefObject} from 'react';
import {Button} from '@motionharness/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@motionharness/ui/dialog';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Check,Copy,RefreshCw,ListRestart} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import type {StudioRequest} from '../../studio/transport.js';
import {agentHookState,agentNames,useAgentSyncController,type AgentSyncController} from '../../studio/agent-sync.js';

type ManagerFocus={opener:HTMLElement|null;fallback?:HTMLElement|null};
const Context=createContext<(AgentSyncController&{openManager(opener:HTMLElement|null,fallback?:HTMLElement|null):void})|null>(null);
export function useAgentSync(){return useContext(Context);}

/** Each project owns one subscription and one dialog, shared by both topbar entry points. */
type AgentHookProviderProps={request?:StudioRequest;projectDirectory?:string;children:ReactNode};
export function AgentHookProvider({request,projectDirectory,children}:AgentHookProviderProps){
 const shared=useAgentSync();
 return shared&&(!request||shared.request===request)?children:<AgentHookOwner request={request} projectDirectory={projectDirectory}>{children}</AgentHookOwner>;
}
function AgentHookOwner({request,projectDirectory,children}:AgentHookProviderProps){
 const controller=useAgentSyncController(request);
 const [dialog,setDialog]=useState<ManagerFocus&{open:boolean}>({open:false,opener:null});
 const openManager=useCallback((opener:HTMLElement|null,fallback?:HTMLElement|null)=>setDialog({open:true,opener,fallback}),[]);
 return <Context.Provider value={{...controller,openManager}}>{children}
  {request&&<AgentHookManager {...dialog} close={()=>setDialog(current=>({...current,open:false}))} controller={controller} projectDirectory={projectDirectory}/>}
 </Context.Provider>;
}

function AgentHookManager({open,close,controller,opener,fallback,projectDirectory}:ManagerFocus&{open:boolean;close():void;controller:AgentSyncController;projectDirectory?:string}){
 const {text}=useStudioI18n();
 const {sync,error,busy,refresh,change}=controller;
 const [copied,setCopied]=useState(''),[copyError,setCopyError]=useState(false);
 useEffect(()=>{if(open){void refresh();setCopied('');setCopyError(false);}},[open,refresh]);
 const copy=async(agent:string)=>{
  try{await navigator.clipboard.writeText(`mh hook install --agent ${agent}`);setCopied(agent);setCopyError(false);}
  catch{setCopyError(true);}
 };
 return <Dialog open={open} onOpenChange={value=>{if(!value)close();}}><CornerFrame asChild tone="neutral" surface><DialogContent className="studio-agent-hook-dialog" closeLabel={text('关闭')} returnFocusTo={opener} onCloseAutoFocus={event=>{
  if(!opener?.isConnected&&fallback?.isConnected){event.preventDefault();fallback.focus({preventScroll:true});}
 }}>
  <div className="studio-agent-hook-heading"><ListRestart size={20} aria-hidden="true"/><DialogTitle>{text('标记自动同步')}</DialogTitle></div>
  <DialogDescription>
   {text('接入后，发消息时会自动附上工程的待处理标记和附件。')}{' '}
   {text(projectDirectory?'新建聊天时，把工作目录选为下方的工程目录。已有使用该目录的聊天可直接继续。':'新建聊天时，把工作目录选为 mh.json 或 vmg.json 所在的文件夹。已有使用该目录的聊天可直接继续。')}
   {projectDirectory&&<><br/>{text('本工程目录：')}<code className="studio-agent-hook-path">{projectDirectory}</code></>}
  </DialogDescription>
  <div className="studio-agent-hook-global"><div><b>{text('自动同步总开关')}</b><small>{text('适用于本机所有 MotionHarness 工程')}</small></div><div>
   <Button data-telemetry-id="agent-hooks.refresh" variant="ghost" size="sm" disabled={busy} aria-label={text('刷新同步状态')} onClick={()=>void refresh()}><RefreshCw size={14}/>{text('刷新')}</Button>
   {sync&&<Button data-telemetry-id="agent-hooks.toggle" variant="outline" size="sm" disabled={busy} onClick={()=>void change({enabled:!sync.enabled})} aria-label={text(sync.enabled?'关闭自动同步':'开启自动同步')}>{text(sync.enabled?'关闭自动同步':'开启自动同步')}</Button>}
  </div></div>
  {!sync&&!error&&<p role="status">{text('正在检查')}</p>}
  {error&&<p role="alert">{error}</p>}
  {sync&&!sync.enabled&&<p className="studio-agent-hook-notice">{text('自动推送已关闭，已有标记保留。')}</p>}
  <div className="studio-agent-hook-list">{sync?.agents.map(agent=>{
   const name=agentNames[agent.agent]??agent.agent;
   const state=agentHookState(sync,agent),issue=agent.issue;
   const reconnect=agent.configured&&(state==='需要重新接入'||agent.requiresUpdate);
   const reason=agent.error??(issue?.code==='missingExecutable'?text('找不到旧的 Hook 程序。重新接入即可使用当前安装。'):
    issue?.code==='notExecutable'?text('Hook 程序无法执行：{0}',[issue.path??'']):
    issue?.code==='commandNotOnPath'?text('当前环境的 PATH 中找不到 mh。请确认 Agent 可以运行 mh。'):
    issue?.code==='unsupportedCommand'?text('Hook 配置中的 MotionHarness 命令无效。'):
    (issue?.code==='legacyPaused'||!agent.connection&&sync.legacyBlocked&&agent.requiresUpdate)?text('旧 Hook 无法识别 Agent。单独暂停任一 Agent 时，旧 Hook 会停止推送。'):undefined);
   return <section key={agent.agent} aria-label={name} className="studio-agent-hook-item">
    <div className="studio-agent-hook-item-heading"><h3>{name}</h3><span data-agent-hook-status={state}>{text(state)}</span></div>
    {reason&&<p className="studio-agent-hook-notice" title={issue?.code==='missingExecutable'?issue.path:undefined}>{reason}</p>}
    {agent.requiresUpdate&&state==='已配置'&&<p>{text('此 Hook 使用旧配置，请重新接入。')}</p>}
    <div className="studio-agent-hook-item-actions">
     <Button data-telemetry-id={`agent-hooks.install.${agent.agent}`} size="sm" variant={agent.configured&&!reconnect?'outline':'default'} disabled={busy} onClick={()=>void change({operation:'install',agent:agent.agent})}>{text(reconnect?'重新接入':agent.configured?'重新配置':'接入 {0}',[name])}</Button>
     {agent.configured&&<Button data-telemetry-id={`agent-hooks.pause.${agent.agent}`} size="sm" variant="outline" disabled={busy} aria-label={text(agent.enabled===false?'恢复 {0} 自动同步':'暂停 {0} 自动同步',[name])} onClick={()=>void change({agent:agent.agent,enabled:agent.enabled===false})}>{text(agent.enabled===false?'恢复自动同步':'暂停自动同步')}</Button>}
    </div>
    {state==='已配置'&&!agent.requiresUpdate&&<p>{text(agent.agent==='codex'?'在 Codex 的「设置 → Hooks」或 /hooks 中审阅并信任 MotionHarness 配置。':agent.agent==='claude-code'?'在可信工作区的 /hooks 中检查配置，必要时重开 Claude Code 会话。':'配置后重开 Kimi Code 会话。')}</p>}
    <details><summary>{text('手动接入与配置位置')}</summary><div className="studio-agent-hook-manual">
     <code className="studio-agent-hook-command">mh hook install --agent {agent.agent}</code>
     <Button data-telemetry-id={`agent-hooks.copy-command.${agent.agent}`} size="sm" variant="ghost" onClick={()=>void copy(agent.agent)} aria-label={text('复制 {0} 接入命令',[name])}>{copied===agent.agent?<Check size={13}/>:<Copy size={13}/>}<span>{text(copied===agent.agent?'已复制':'复制命令')}</span></Button>
     {agent.file&&<code className="studio-agent-hook-path">{agent.file}</code>}
    </div></details>
   </section>;
  })}</div>
  {copyError&&<p role="status">{text('复制失败，请选择上方文字复制')}</p>}
  <div className="studio-agent-hook-notes">
   <p>{text('「已运行」表示当前 Hook 曾在 MotionHarness 工程中成功运行。')}</p>
   <p>{text('多个 Agent 会收到同一批标记，请避免同时修改同一工程。')}</p>
   <p>{text('暂停只影响后续同步，当前任务和手动读取不受影响。')}</p>
  </div>
 </DialogContent></CornerFrame></Dialog>;
}

export function AgentHookStatus({menuButton}:{menuButton:RefObject<HTMLButtonElement|null>}){
 const controller=useAgentSync(),{text}=useStudioI18n();
 const sync=controller?.sync;
 if(!controller?.request||!sync||!sync.agents.some(agent=>agentHookState(sync,agent)==='已运行'))return null;
 const label=text('标记自动同步');
 return <Button type="button" className="studio-agent-hook-trigger" variant="ghost" size="icon" data-telemetry-id="topbar.agent-hooks" aria-label={label} title={label} aria-haspopup="dialog" onClick={event=>controller.openManager(event.currentTarget,menuButton.current)}>
  <ListRestart size={15} aria-hidden="true"/>
 </Button>;
}
