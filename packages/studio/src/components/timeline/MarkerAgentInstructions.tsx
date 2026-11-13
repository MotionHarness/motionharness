import {useEffect,useState} from 'react';
import {Button} from '@motionharness/ui/button';
import {Help} from '@motionharness/ui/help';
import {Check,Copy,Power,RefreshCw,Settings2,Sparkles} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';
import type {StudioRequest} from '../../studio/transport.js';
import {agentSyncSummary,agentNames as names} from '../../studio/agent-sync.js';
import {AgentHookProvider,useAgentSync} from '../workspace/AgentHookManager.js';
import {MarkerManualInstruction} from './MarkerManualInstruction.js';

type CopyStatus='copied'|'failed';

export function MarkerAgentInstructions({showManualInstruction=true,request:providedRequest}:{showManualInstruction?:boolean;request?:StudioRequest}={}){
 return <AgentHookProvider request={providedRequest}><Instructions showManualInstruction={showManualInstruction}/></AgentHookProvider>;
}
function Instructions({showManualInstruction}:{showManualInstruction:boolean}){
 const {text,locale}=useStudioI18n();
 const {request,sync,busy,error,refresh,change,openManager}=useAgentSync()!;
 const [copyStatus,setCopyStatus]=useState<CopyStatus>();
 const setupPrompt=text('请为当前 Agent 启用 MotionHarness 的 AI 标记自动同步。先说明用途，再运行 mh hook install --agent <当前 Agent：codex、claude-code 或 kimi-code>；如果此前已关闭，运行 mh hook enable，并告诉我是否还需要信任确认或重开会话。');
 const copySetup=async()=>{
  try{await navigator.clipboard.writeText(setupPrompt);setCopyStatus('copied');}
  catch{setCopyStatus('failed');}
 };
 const {configured,ran:syncReady,status}=agentSyncSummary(sync,error);
 const showManual=showManualInstruction&&!syncReady&&(!request||Boolean(sync)||Boolean(error));
 useEffect(()=>setCopyStatus(undefined),[syncReady,locale]);
 if(!request&&!showManualInstruction)return null;
 return <div className="studio-marker-agent-guide">
  {request&&<section className="studio-marker-sync-card" aria-label={text('AI 标记自动同步')}>
   <div className="studio-marker-sync-header">
    <div className="studio-marker-sync-title"><Sparkles size={13} aria-hidden="true"/><b>{text('Agent 同步')}</b><span data-marker-sync-status={status} title={configured.length?configured.map(agent=>`${names[agent.agent]??agent.agent} · ${text(agent.state)}`).join(locale==='en'?'; ':'；'):undefined}>{text(status)}</span></div>
    <div className="studio-marker-sync-actions">
     <Help label={text('关于 AI 标记自动同步')} description={[text('发送新消息时，自动附上当前工程的标注和附件。可在这里关闭。'),configured.length?text('在 Agent Hook 管理中查看各 Agent 的运行状态。'):text('支持 Codex、Claude Code 和 Kimi Code。复制启用提示词并发给 Agent。'),text('此开关适用于本机所有 MotionHarness 工程。关闭后停止自动推送，已有标记保留，仍可让 Agent 手动读取。')]} contentClassName="studio-marker-help" telemetryId="markers.sync.help"/>
     <Button type="button" size="icon-xs" variant="ghost" aria-label={text('刷新同步状态')} disabled={busy} onClick={()=>void refresh()} data-telemetry-id="markers.sync.refresh"><RefreshCw size={12}/></Button>
     <Button type="button" size="icon-xs" variant="ghost" aria-label={text('Agent Hook 管理')} onClick={openManager} data-telemetry-id="markers.sync.manage"><Settings2 size={12}/></Button>
     {/* The Agents' names are on the status (as its tooltip), in the help and on the top bar's Hook button; the row stays one line. */}
     {sync&&configured.length>0&&<Button type="button" size="icon-xs" variant="ghost" aria-label={text(sync.enabled?'关闭自动同步':'开启自动同步')} title={text(sync.enabled?'关闭自动同步':'开启自动同步')} disabled={busy} onClick={()=>void change({enabled:!sync.enabled})} data-telemetry-id="markers.sync.toggle"><Power size={12}/></Button>}
     {sync&&configured.length===0&&<Button type="button" size="sm" variant="ghost" aria-label={text('复制启用提示词')} onClick={()=>void copySetup()} data-telemetry-id="markers.sync.copy-setup">{copyStatus==='copied'?<Check size={12}/>:<Copy size={12}/>}<span>{text(copyStatus==='copied'?'已复制':'启用')}</span></Button>}
    </div>
   </div>
   {copyStatus==='failed'&&<p className="studio-marker-setup-prompt">{setupPrompt}</p>}
   {copyStatus&&<p role="status" className={copyStatus==='copied'?'sr-only':undefined}>{text(copyStatus==='copied'?'已复制':'复制失败，请选择上方文字复制')}</p>}
   {sync?.enabled&&sync.agents.some(agent=>agent.error)&&<p>{text('部分 Agent 配置无法读取，请让 Agent 检查 mh hook status。')}</p>}
   {error&&<p role="status">{error}</p>}
  </section>}
  {showManual&&<MarkerManualInstruction open={!request||undefined}/>}
 </div>;
}
