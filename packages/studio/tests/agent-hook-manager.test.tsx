// @vitest-environment jsdom
import {cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
import {AgentHookStatus} from '../src/components/workspace/AgentHookManager.js';
import {MarkerAgentInstructions} from '../src/components/timeline/MarkerAgentInstructions.js';
import type {AgentSyncStatus} from '../src/studio/agent-sync.js';
import type {StudioRequest} from '../src/studio/transport.js';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function mount(request:StudioRequest){
 return render(<UiProvider><StudioI18nProvider locale="en"><AiMarkerProvider value={{request} as AiMarkerServices}><AgentHookStatus/><MarkerAgentInstructions/></AiMarkerProvider></StudioI18nProvider></UiProvider>);
}
const initial:AgentSyncStatus={enabled:true,agents:[{agent:'codex',configured:false,enabled:true},{agent:'claude-code',configured:true,enabled:true,connection:'pending'},{agent:'kimi-code',configured:true,enabled:true,connection:'pending'}]};

it('names every enabled Agent and shares setup/pause changes between the topbar and marker panel',async()=>{
 let state=structuredClone(initial);
 const request=vi.fn(async(_path:string,body?:{operation?:string;agent?:string;enabled?:boolean})=>{
  if(body?.agent)state={...state,agents:state.agents.map(agent=>agent.agent!==body.agent?agent:body.operation==='install'?{...agent,configured:true,connection:'pending'}:{...agent,enabled:body.enabled})};
  return state;
 });
 const ui=mount(request as StudioRequest);
 const topbar=await ui.findByRole('button',{name:'Agent Hook manager · Claude Code + Kimi Code · Waiting to run'});
 expect(request).toHaveBeenCalledTimes(1);
 fireEvent.click(topbar);
 const dialog=within(await ui.findByRole('dialog',{name:'Agent Hook manager'}));
 fireEvent.click(dialog.getByRole('button',{name:'Set up Codex'}));
 await waitFor(()=>expect(request).toHaveBeenCalledWith('agent-sync',{operation:'install',agent:'codex'}));
 await waitFor(()=>expect(topbar.getAttribute('aria-label')).toContain('Codex + Claude Code + Kimi Code'));
 fireEvent.click(dialog.getByRole('button',{name:'Pause automatic sync for Claude Code'}));
 await waitFor(()=>expect(within(dialog.getByRole('region',{name:'Claude Code'})).getByText('Paused')).toBeTruthy());
 expect(topbar.getAttribute('aria-label')).toBe('Agent Hook manager · Codex · Waiting to run; Claude Code · Paused; Kimi Code · Waiting to run');
 expect(topbar.querySelector('[data-agent="claude-code"]')?.getAttribute('data-slashed')).toBe('true');
 expect(topbar.textContent).toBe('');
 fireEvent.click(dialog.getByRole('button',{name:'Close'}));
 expect(within(ui.getByRole('region',{name:'Automatic AI marker sync'})).getByText('Waiting to run')).toBeTruthy();
 expect(ui.queryByText('Has run',{exact:true})).toBeNull();
});

it('keeps failed setup unconfigured and exposes the exact manual command when copying fails',async()=>{
 vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn(async()=>{throw Error('denied');})}});
 const request=vi.fn(async(_path:string,body?:unknown)=>{if(body)throw Error('invalid configuration');return initial;});
 const ui=mount(request as StudioRequest);
 fireEvent.click(await ui.findByRole('button',{name:/Agent Hook manager · Claude Code/}));
 const dialog=within(await ui.findByRole('dialog'));
 fireEvent.click(dialog.getByRole('button',{name:'Set up Codex'}));
 await dialog.findByRole('alert');
 const codex=within(dialog.getByRole('region',{name:'Codex'}));
 expect(codex.getByText('Not connected')).toBeTruthy();
 fireEvent.click(codex.getByText('Manual setup and configuration file'));
 fireEvent.click(codex.getByRole('button',{name:'Copy setup command for Codex'}));
 await dialog.findByText('Copy failed. Select and copy the text above.');
 expect(codex.getByText('mh hook install --agent codex')).toBeTruthy();
});

it('keeps manual marker reading available when all configured Agents are paused or blocked legacy Hooks',async()=>{
 const ui=mount(vi.fn(async()=>({...initial,legacyBlocked:true,agents:[{agent:'claude-code',configured:true,enabled:false},{agent:'kimi-code',configured:true,enabled:true,requiresUpdate:true}]})) as StudioRequest);
 const button=await ui.findByRole('button',{name:'Agent Hook manager · Claude Code · Paused; Kimi Code · Not connected'});
 expect(ui.getByRole('region',{name:'Read markers for this turn'})).toBeTruthy();
 fireEvent.click(button);
 const dialog=within(await ui.findByRole('dialog'));
 expect(dialog.getByText(/Pausing any Agent stops delivery from legacy Hooks/)).toBeTruthy();
 expect(dialog.getByRole('button',{name:'Reconnect'})).toBeTruthy();
});

it('explains an unavailable command and leaves the logo slashed until the Hook runs',async()=>{
 let agent:AgentSyncStatus['agents'][number]={agent:'codex',configured:true,connection:'unavailable',issue:{code:'missingExecutable',path:'/old/mh'}};
 const request=vi.fn(async(_path:string,body?:{operation:string})=>{
  if(body?.operation==='install')agent={...agent,connection:'pending',issue:null};
  return {enabled:true,agents:[agent]};
 });
 const ui=mount(request as StudioRequest);
 const button=await ui.findByRole('button',{name:'Agent Hook manager · Codex · Not connected'});
 fireEvent.click(button);
 const dialog=within(await ui.findByRole('dialog'));
 expect(dialog.getByText('Hook program not found: /old/mh')).toBeTruthy();
 fireEvent.click(dialog.getByRole('button',{name:'Reconnect'}));
 await dialog.findByText('Waiting to run');
 expect(button.querySelector('[data-agent="codex"]')?.hasAttribute('data-slashed')).toBe(true);
 agent={...agent,connection:'connected'};
 fireEvent.click(dialog.getByRole('button',{name:'Refresh sync status'}));
 await dialog.findByText('Has run',{exact:true});
 expect(button.querySelector('[data-agent="codex"]')?.hasAttribute('data-slashed')).toBe(false);
 fireEvent.click(dialog.getByRole('button',{name:'Close'}));
 expect(within(ui.getByRole('region',{name:'Automatic AI marker sync'})).getByText('Has run')).toBeTruthy();
});
