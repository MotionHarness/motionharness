// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {AgentHookProvider} from '../src/components/workspace/AgentHookManager.js';
import {WorkspaceTopbar} from '../src/components/workspace/WorkspaceTopbar.js';
import type {AgentSyncStatus} from '../src/studio/agent-sync.js';
import type {StudioRequest} from '../src/studio/transport.js';

beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){} unobserve(){} disconnect(){}}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
const name='Automatic marker sync';
const shortcut=()=>document.querySelector<HTMLButtonElement>('[data-telemetry-id="topbar.agent-hooks"]');
function mount(request:StudioRequest){
 const user=userEvent.setup();
 const ui=render(<StudioI18nProvider locale="en"><StudioThemeProvider><AgentHookProvider request={request}>
  <WorkspaceTopbar title="Demo" saveStatus="Saved" actions={null} onDock={()=>{}}/>
 </AgentHookProvider></StudioThemeProvider></StudioI18nProvider>);
 const menu=ui.getByRole('button',{name:'Project menu'});
 const open=async()=>{
  await user.click(menu);
  ui.getByRole('menuitem',{name:'Studio settings'}).focus();
  await user.keyboard('{ArrowRight}');
  await user.click(ui.getByRole('menuitem',{name:/^(Automatic marker sync|Reconnect marker sync)…$/}));
  return within(await ui.findByRole('dialog',{name}));
 };
 return {ui,user,menu,open};
}

it('keeps setup in the menu until the Hook runs and hides the shortcut again on pause',async()=>{
 let agent:AgentSyncStatus['agents'][number]={agent:'codex',configured:true,connection:'unavailable',issue:{code:'missingExecutable',path:'/old/mh'}};
 const request=vi.fn(async(_path:string,body?:{operation?:string;agent?:string;enabled?:boolean})=>{
  if(body?.operation==='install')agent={...agent,connection:'pending',issue:null};
  else if(body?.agent)agent={...agent,enabled:body.enabled};
  return {enabled:true,agents:[agent,{agent:'kimi-code',configured:true,connection:'pending'}]};
 });
 const {ui,user,menu,open}=mount(request as StudioRequest);
 expect(shortcut()).toBeNull();
 const dialog=await open(),codex=within(dialog.getByRole('region',{name:'Codex'}));
 expect(codex.getByText('Reconnect needed')).toBeTruthy();
 expect(codex.getByTitle('/old/mh')).toBeTruthy();
 await user.click(codex.getByRole('button',{name:'Reconnect'}));
 await codex.findByText('Configured');
 expect(shortcut()).toBeNull();
 agent={...agent,connection:'connected'};
 await user.click(dialog.getByRole('button',{name:'Refresh sync status'}));
 await codex.findByText('Has run',{exact:true});
 expect(shortcut()?.textContent).toBe('');
 expect(within(dialog.getByRole('region',{name:'Kimi Code'})).getByText('Configured')).toBeTruthy();
 await user.click(dialog.getByRole('button',{name:'Close'}));
 await waitFor(()=>expect(document.activeElement).toBe(menu));
 await user.click(ui.getByRole('button',{name}));
 const reopened=within(await ui.findByRole('dialog',{name}));
 await user.click(reopened.getByRole('button',{name:'Pause automatic sync for Codex'}));
 await reopened.findByText('Paused',{exact:true});
 expect(shortcut()).toBeNull();
 await user.click(reopened.getByRole('button',{name:'Close'}));
 await waitFor(()=>expect(document.activeElement).toBe(menu));
});

it('keeps failed setup in the manager and exposes the exact manual command when copying fails',async()=>{
 const request=vi.fn(async(_path:string,body?:unknown)=>{
  if(body)throw Error('invalid configuration');
  return {enabled:true,agents:[{agent:'codex',configured:false}]};
 });
 const {open}=mount(request as StudioRequest);
 vi.spyOn(navigator.clipboard,'writeText').mockRejectedValueOnce(Error('denied'));
 const dialog=await open();
 expect(shortcut()).toBeNull();
 fireEvent.click(dialog.getByRole('button',{name:'Set up Codex'}));
 await dialog.findByRole('alert');
 const codex=within(dialog.getByRole('region',{name:'Codex'}));
 expect(codex.getByText('Not configured')).toBeTruthy();
 fireEvent.click(codex.getByText('Manual setup and configuration file'));
 fireEvent.click(codex.getByRole('button',{name:'Copy setup command for Codex'}));
 await dialog.findByText('Copy failed. Select and copy the text above.');
 expect(codex.getByText('mh hook install --agent codex')).toBeTruthy();
});

it('offers repair for a blocked legacy Hook without showing a topbar shortcut',async()=>{
 const {open}=mount(vi.fn(async()=>({enabled:true,legacyBlocked:true,agents:[{agent:'claude-code',configured:true,enabled:false},{agent:'kimi-code',configured:true,enabled:true,requiresUpdate:true}]})) as StudioRequest);
 const dialog=await open();
 expect(shortcut()).toBeNull();
 expect(dialog.getByText(/Pausing any Agent stops delivery from legacy Hooks/)).toBeTruthy();
 expect(dialog.getByRole('button',{name:'Reconnect'})).toBeTruthy();
});

it('does not let a stale refresh restore the shortcut after switching sync off',async()=>{
 const active:AgentSyncStatus={enabled:true,agents:[{agent:'codex',configured:true,connection:'connected'}]};
 let delayRead=false,resolveRead!:(value:AgentSyncStatus)=>void;
 const request=vi.fn(async(_path:string,body?:unknown)=>{
  if(body)return {...active,enabled:false};
  if(!delayRead)return active;
  return new Promise<AgentSyncStatus>(resolve=>{resolveRead=resolve;});
 });
 const {open}=mount(request as StudioRequest);
 const dialog=await open();
 expect(shortcut()).not.toBeNull();
 delayRead=true;fireEvent.click(dialog.getByRole('button',{name:'Refresh sync status'}));
 fireEvent.click(dialog.getByRole('button',{name:'Turn off automatic sync'}));
 await dialog.findByText('Off');
 await act(async()=>resolveRead(active));
 expect(dialog.getByRole('button',{name:'Turn on automatic sync'})).toBeTruthy();
 expect(shortcut()).toBeNull();
});
