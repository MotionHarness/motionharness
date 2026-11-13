import {createContext,useContext,useEffect,useState,type ReactNode} from 'react';
import {Button} from '@motionharness/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@motionharness/ui/dialog';
import {Check,Copy,RefreshCw,Plug} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import type {StudioRequest} from '../../studio/transport.js';
import {agentHookState,agentSyncSummary,agentNames,useAgentSyncController,type AgentSyncController} from '../../studio/agent-sync.js';
import {AgentLogo} from './AgentLogos.js';

const Context=createContext<(AgentSyncController&{openManager():void})|null>(null);
export function useAgentSync(){return useContext(Context);}

/** Each project owns one subscription and one dialog, whether opened from Notes or the topbar. */
export function AgentHookProvider({request,children}:{request?:StudioRequest;children:ReactNode}){
 const shared=useAgentSync();
 return shared&&(!request||shared.request===request)?children:<AgentHookOwner request={request}>{children}</AgentHookOwner>;
}
function AgentHookOwner({request,children}:{request?:StudioRequest;children:ReactNode}){
 const controller=useAgentSyncController(request),[open,setOpen]=useState(false);
 return <Context.Provider value={{...controller,openManager:()=>setOpen(true)}}>{children}
  {request&&<AgentHookManager open={open} close={()=>setOpen(false)} controller={controller}/>}
 </Context.Provider>;
}

function AgentHookManager({open,close,controller}:{open:boolean;close():void;controller:AgentSyncController}){
 const {text}=useStudioI18n();
 const {sync,error,busy,refresh,change}=controller;
 const [copied,setCopied]=useState(''),[copyError,setCopyError]=useState(false);
 useEffect(()=>{if(open){void refresh();setCopied('');setCopyError(false);}},[open,refresh]);
 const copy=async(agent:string)=>{
  try{await navigator.clipboard.writeText(`mh hook install --agent ${agent}`);setCopied(agent);setCopyError(false);}
  catch{setCopyError(true);}
 };
 return <Dialog open={open} onOpenChange={value=>{if(!value)close();}}><DialogContent className="studio-agent-hook-dialog" closeLabel={text('关闭')}>
  <div className="studio-agent-hook-heading"><Plug size={20}/><DialogTitle>{text('Agent Hook 管理')}</DialogTitle></div>
  <DialogDescription>{text('Agent Hook 是可选功能。不配置也能正常使用 Studio，仍可请 Agent 读取 AI 标记。接入后，发消息时会自动附上待处理的标记和附件。')}</DialogDescription>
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
   const reconnect=agent.configured&&(state==='未接通'||agent.requiresUpdate);
   const reason=agent.error??(issue?.code==='missingExecutable'?text('找不到 Hook 程序：{0}',[issue.path??'']):
    issue?.code==='notExecutable'?text('Hook 程序无法执行：{0}',[issue.path??'']):
    issue?.code==='commandNotOnPath'?text('当前环境的 PATH 中找不到 mh。请确认 Agent 可以运行 mh。'):
    issue?.code==='unsupportedCommand'?text('Hook 配置中的 MotionHarness 命令无效。'):
    (issue?.code==='legacyPaused'||!agent.connection&&sync.legacyBlocked&&agent.requiresUpdate)?text('旧 Hook 无法识别 Agent。单独暂停任一 Agent 时，旧 Hook 会停止推送。'):
    !agent.configured?text('尚未配置 MotionHarness Hook。'):undefined);
   return <section key={agent.agent} aria-label={name} className="studio-agent-hook-item">
    <div className="studio-agent-hook-item-heading"><h3>{name}</h3><span data-agent-hook-status={state}>{text(state)}</span></div>
    {reason&&<p className="studio-agent-hook-notice">{reason}</p>}
    {agent.requiresUpdate&&state==='等待运行'&&<p>{text('此 Hook 使用旧配置，请重新接入。')}</p>}
    <div className="studio-agent-hook-item-actions">
     <Button data-telemetry-id={`agent-hooks.install.${agent.agent}`} size="sm" variant={agent.configured&&!reconnect?'outline':'default'} disabled={busy} onClick={()=>void change({operation:'install',agent:agent.agent})}>{text(reconnect?'重新接入':agent.configured?'重新配置':'接入 {0}',[name])}</Button>
     {agent.configured&&<Button data-telemetry-id={`agent-hooks.pause.${agent.agent}`} size="sm" variant="outline" disabled={busy} aria-label={text(agent.enabled===false?'恢复 {0} 自动同步':'暂停 {0} 自动同步',[name])} onClick={()=>void change({agent:agent.agent,enabled:agent.enabled===false})}>{text(agent.enabled===false?'恢复自动同步':'暂停自动同步')}</Button>}
    </div>
    {state==='等待运行'&&!agent.requiresUpdate&&<>
     <p>{text(agent.agent==='codex'?'在 Codex 的「设置 → Hooks」或 /hooks 中审阅并信任 MotionHarness 配置。':agent.agent==='claude-code'?'在可信工作区的 /hooks 中检查配置，必要时重开 Claude Code 会话。':'配置后重开 Kimi Code 会话。')}</p>
     <p>{text('在 MotionHarness 工程目录中向 {0} 发送一条消息。',[name])}</p>
    </>}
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
 </DialogContent></Dialog>;
}

export function AgentHookStatus(){
 const controller=useAgentSync(),{text,locale}=useStudioI18n();
 if(!controller?.request)return null;
 const {configured,ran,status}=agentSyncSummary(controller.sync,controller.error);
 const label=(agent:typeof configured[number])=>agentNames[agent.agent]??agent.agent;
 const detail=(agent:typeof configured[number])=>`${label(agent)} · ${text(agent.state)}`;
 const title=configured.length===0?`${text('接入 Agent')} · ${text(status)}`:
  configured.every(agent=>agent.state===configured[0].state)?`${configured.map(label).join(' + ')} · ${text(configured[0].state)}`:
  configured.map(detail).join(locale==='en'?'; ':'；');
 return <Button className="studio-agent-hook-trigger" variant="outline" size="sm" data-telemetry-id="topbar.agent-hooks" data-agent-ready={ran} aria-label={`${text('Agent Hook 管理')} · ${title}`} title={title} onClick={controller.openManager}>
  {configured.length?configured.map(agent=>{
   return <span key={agent.agent} className="studio-agent-hook-logo" data-agent={agent.agent} data-slashed={agent.state!=='已运行'||undefined} title={detail(agent)} aria-hidden="true">{Object.hasOwn(agentNames,agent.agent)?<AgentLogo agent={agent.agent}/>:<Plug size={16}/>}</span>;
  }):<><Plug size={14}/><span>{text('接入 Agent')}</span></>}
 </Button>;
}
