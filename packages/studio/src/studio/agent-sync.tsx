import {useCallback,useEffect,useRef,useState} from 'react';
import {useStudioI18n} from '../lib/i18n.js';
import type {StudioRequest} from './transport.js';

export const agentNames:Record<string,string>={codex:'Codex','claude-code':'Claude Code','kimi-code':'Kimi Code'};
type HookIssue={code:'missingExecutable'|'notExecutable'|'commandNotOnPath'|'unsupportedCommand'|'legacyPaused';path?:string};
export type AgentHook={agent:string;configured:boolean;enabled?:boolean;requiresUpdate?:boolean;file?:string;error?:string;
 connection?:'unavailable'|'pending'|'connected';issue?:HookIssue|null};
export type AgentSyncStatus={enabled:boolean;agents:AgentHook[];legacyBlocked?:boolean};
type Change={enabled:boolean;agent?:string}|{operation:'install';agent:string};
/** A host that reports no Agent list (an older host, a stub) has no Agents to show. */
const normalize=(value:AgentSyncStatus):AgentSyncStatus=>({...value,agents:Array.isArray(value?.agents)?value.agents:[]});
export function agentHookState(sync:AgentSyncStatus,agent:AgentHook){
 if(!agent.configured||agent.error||agent.connection==='unavailable'||(!agent.connection&&sync.legacyBlocked&&agent.requiresUpdate))return '未接通';
 if(!sync.enabled)return '已关闭';
 if(agent.enabled===false)return '已暂停';
 return agent.connection==='connected'?'已运行':'等待运行';
}
export function agentSyncSummary(sync?:AgentSyncStatus,error?:string){
 const configured=sync?.agents.filter(agent=>agent.configured).map(agent=>({...agent,state:agentHookState(sync,agent)}))??[];
 const ran=configured.some(agent=>agent.state==='已运行');
 const waiting=configured.some(agent=>agent.state==='等待运行');
 const status=!sync?(error?'状态不可用':'正在检查'):!sync.enabled?'已关闭':ran?'已运行':waiting?'等待运行':
  configured.length&&configured.every(agent=>agent.state==='已暂停')?'已暂停':'未接通';
 return {configured,ran,status};
}
export function useAgentSyncController(request?:StudioRequest){
 const {text}=useStudioI18n();
 const [sync,setSync]=useState<AgentSyncStatus>(),[busy,setBusy]=useState(false);
 const [failure,setFailure]=useState<'read'|'install'|'update'>();
 const sequence=useRef(0),changing=useRef(false);
 const refresh=useCallback(async()=>{
  if(!request||changing.current)return;
  const id=++sequence.current;
  try{const result=await request<AgentSyncStatus>('agent-sync');if(id===sequence.current){setSync(normalize(result));setFailure(current=>current==='read'?undefined:current);}}
  // Keep the last known state: one failed refresh must
  // not hide the switch. The read failure is still shown.
  catch{if(id===sequence.current)setFailure('read');}
 },[request]);
 useEffect(()=>{
  setSync(undefined);setFailure(undefined);
  if(!request)return;
  const wake=()=>{if(!document.hidden)void refresh();};
  void refresh();window.addEventListener('focus',wake);document.addEventListener('visibilitychange',wake);
  return()=>{sequence.current++;window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);};
 },[request,refresh]);
 // Refresh visible Studio while waiting for the first run.
 const waitingForRun=sync?.agents.some(agent=>agent.connection==='pending'&&!agent.requiresUpdate&&agentHookState(sync,agent)==='等待运行')??false;
 useEffect(()=>{
  if(!waitingForRun)return;
  let stopped=false,timer:number;
  const check=async()=>{
   if(!document.hidden)await refresh();
   if(!stopped)timer=window.setTimeout(check,4000);
  };
  timer=window.setTimeout(check,4000);
  return()=>{stopped=true;window.clearTimeout(timer);};
 },[waitingForRun,refresh]);
 const change=async(body:Change)=>{
  if(!request||changing.current)return false;
  changing.current=true;setBusy(true);setFailure(undefined);const id=++sequence.current;
  try{const result=await request<AgentSyncStatus>('agent-sync',body);if(id===sequence.current)setSync(normalize(result));return true;}
  catch{if(id===sequence.current)setFailure('operation' in body?'install':'update');return false;}
  finally{changing.current=false;setBusy(false);}
 };
 const error=failure?text(failure==='read'?'无法读取同步状态':failure==='install'?'未能配置 Hook，请检查 Agent 配置文件后重试':'未能更新同步设置，请重试'):'';
 return {request,sync,busy,error,refresh,change};
}
export type AgentSyncController=ReturnType<typeof useAgentSyncController>;
