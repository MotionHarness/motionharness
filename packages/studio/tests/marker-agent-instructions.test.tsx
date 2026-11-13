// @vitest-environment jsdom
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {MarkerAgentInstructions} from '../src/components/timeline/MarkerAgentInstructions.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
import type {StudioRequest} from '../src/studio/transport.js';
import type {AgentSyncStatus} from '../src/studio/agent-sync.js';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it.each([
 {locale:'zh-CN' as const,label:'复制读取提示词',prompt:'请读取工程中的 AI 标记，按评论逐项修改。',copied:'已复制'},
 {locale:'en' as const,label:'Copy marker prompt',prompt:'Read the AI markers in this project and address each comment.',copied:'Copied'},
])('copies the example instruction in $locale',async({locale,label,prompt,copied})=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const ui=render(<UiProvider><StudioI18nProvider locale={locale}><MarkerAgentInstructions/></StudioI18nProvider></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:label}));
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith(prompt));
 expect(await ui.findByRole('button',{name:copied})).toBeTruthy();expect(ui.getByRole('status').textContent).toBe(copied);
});

function withSync(request:StudioRequest,showManualInstruction=true,locale:'zh-CN'|'en'='zh-CN'){
 return render(<UiProvider><StudioI18nProvider locale={locale}><AiMarkerProvider value={{request} as AiMarkerServices}><MarkerAgentInstructions showManualInstruction={showManualInstruction}/></AiMarkerProvider></StudioI18nProvider></UiProvider>);
}
// Shapes follow `mh hook status`: a configured Hook is pending until it runs.
const hook={agent:'codex',configured:true,enabled:true,requiresUpdate:false,file:'/home/user/.codex/hooks.json',issue:null};
const unconfigured:AgentSyncStatus={enabled:true,legacyBlocked:false,agents:[{agent:'codex',configured:false,enabled:true,requiresUpdate:false,connection:'unavailable',issue:null}]};
const pending:AgentSyncStatus={enabled:true,legacyBlocked:false,agents:[{...hook,connection:'pending'}]};
const connected:AgentSyncStatus={enabled:true,legacyBlocked:false,agents:[{...hook,connection:'connected'}]};

it('shows configuration honestly and turns delivery off without a dialog or marker mutation',async()=>{
 let state=pending;
 const request=vi.fn(async(_path:string,body?:unknown)=>body?{...state,enabled:false}:state);
 const ui=withSync(request as StudioRequest);
 expect((await ui.findByText('等待运行')).getAttribute('title')).toBe('Codex · 等待运行');
 expect(ui.queryByText('已运行')).toBeNull();
 expect(ui.getByRole('region',{name:'本次手动读取'})).toBeTruthy();
 state=connected;fireEvent.click(ui.getByRole('button',{name:'刷新同步状态'}));
 expect((await ui.findByText('已运行')).getAttribute('title')).toBe('Codex · 已运行');
 expect(ui.getByText('Agent 同步')).toBeTruthy();
 expect(ui.getByRole('region',{name:'AI 标记自动同步'}).querySelectorAll('p')).toHaveLength(0);
 expect(ui.getByRole('button',{name:'关于 AI 标记自动同步'})).toBeTruthy();
 expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
 expect(ui.queryByText('请读取工程中的 AI 标记，按评论逐项修改。')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'关闭自动同步'}));
 await ui.findByText('已关闭');
 expect(request).toHaveBeenLastCalledWith('agent-sync',{enabled:false});
 expect(ui.queryByRole('dialog')).toBeNull();
 expect(ui.getByRole('button',{name:'开启自动同步'})).toBeTruthy();
 expect(ui.getByRole('region',{name:'本次手动读取'})).toBeTruthy();
});

it('keeps the last known state when disabling fails',async()=>{
 const request=vi.fn(async(_path:string,body?:unknown)=>{if(body)throw Error('offline');return connected;});
 const ui=withSync(request as StudioRequest);await ui.findByText('已运行');
 fireEvent.click(ui.getByRole('button',{name:'关闭自动同步'}));
 await ui.findByText('未能更新同步设置，请重试');expect(ui.getByText('已运行')).toBeTruthy();
 expect(ui.getByRole('button',{name:'关闭自动同步'})).toBeTruthy();
 expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
});

it('offers setup only when needed and refreshes after returning from the Agent',async()=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 let result=unconfigured;
 const request=vi.fn(async()=>result);const ui=withSync(request as StudioRequest);
 await ui.findByText('未接通');
 expect(ui.queryByText('支持 Codex、Claude Code 和 Kimi Code。复制启用提示词并发给 Agent。')).toBeNull();
 expect(ui.queryByRole('button',{name:'关闭自动同步'})).toBeNull();
 expect(ui.getByRole('region',{name:'本次手动读取'})).toBeTruthy();
 fireEvent.click(ui.getByRole('button',{name:'复制启用提示词'}));
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith(expect.stringContaining('mh hook install --agent')));
 // The manual fallback stays available until the Hook runs.
 result=pending;fireEvent(window,new Event('focus'));
 await ui.findByText('等待运行');expect(ui.queryByRole('button',{name:'复制启用提示词'})).toBeNull();
 expect(ui.getByRole('button',{name:'关闭自动同步'})).toBeTruthy();
 expect(ui.getByRole('region',{name:'本次手动读取'})).toBeTruthy();
 result=connected;fireEvent(window,new Event('focus'));
 await ui.findByText('已运行');expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
});

it('reports unavailable status rather than treating a failed read as unconfigured',async()=>{
 const ui=withSync(vi.fn(async()=>{throw Error('unavailable');}) as StudioRequest);
 await ui.findByText('状态不可用');expect(ui.queryByRole('button',{name:'关闭自动同步'})).toBeNull();
 fireEvent.click(ui.getByText('本次手动读取',{selector:'summary b'}));
 expect(ui.getByRole('button',{name:'复制读取提示词'})).toBeTruthy();
});

it('does not let a stale status refresh undo a confirmed switch',async()=>{
 let calls=0,resolveRead!:(value:AgentSyncStatus)=>void;
 const request=vi.fn(async(_path:string,body?:unknown)=>{
  if(body)return {...connected,enabled:false};
  if(calls++===0)return connected;
  return new Promise<AgentSyncStatus>(resolve=>{resolveRead=resolve;});
 });
 const ui=withSync(request as StudioRequest);await ui.findByText('已运行');
 fireEvent.click(ui.getByRole('button',{name:'刷新同步状态'}));
 fireEvent.click(ui.getByRole('button',{name:'关闭自动同步'}));await ui.findByText('已关闭');
 resolveRead(connected);await waitFor(()=>expect(ui.getByText('已关闭')).toBeTruthy());
 expect(ui.queryByText('已运行')).toBeNull();expect(ui.getByRole('button',{name:'开启自动同步'})).toBeTruthy();
});

it('preserves the example and offers manual copying when clipboard access fails',async()=>{
 vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn(async()=>{throw new Error('Denied');})}});
 const ui=render(<UiProvider><MarkerAgentInstructions/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'复制读取提示词'}));
 await waitFor(()=>expect(ui.getByRole('status').textContent).toBe('复制失败，请选择上方文字复制'));
 expect(ui.getByText('请读取工程中的 AI 标记，按评论逐项修改。')).toBeTruthy();
});

it('keeps setup and marker copy feedback independent',async()=>{
 const writeText=vi.fn(async(_value:string)=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const ui=withSync(vi.fn(async()=>({enabled:true,agents:[]})) as StudioRequest);
 await ui.findByText('未接通');
 expect(ui.getByRole('region',{name:'本次手动读取'}).querySelector('details')?.open).toBe(false);
 fireEvent.click(ui.getByText('本次手动读取',{selector:'summary b'}));
 fireEvent.click(ui.getByRole('button',{name:'复制启用提示词'}));
 await waitFor(()=>expect(ui.getByRole('region',{name:'AI 标记自动同步'}).querySelector('[role="status"]')?.textContent).toBe('已复制'));
 expect(ui.getByRole('button',{name:'复制读取提示词'})).toBeTruthy();
 expect(writeText.mock.calls[0][0]).toContain('mh hook install --agent');
 fireEvent.click(ui.getByRole('button',{name:'复制读取提示词'}));
 await waitFor(()=>expect(ui.getByRole('region',{name:'本次手动读取'}).querySelector('[role="status"]')?.textContent).toBe('已复制'));
 expect(writeText.mock.calls[1][0]).toBe('请读取工程中的 AI 标记，按评论逐项修改。');
});

it('exposes the setup prompt for manual copying only when setup copying fails',async()=>{
 vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn(async()=>{throw Error('Denied');})}});
 const ui=withSync(vi.fn(async()=>({enabled:true,agents:[]})) as StudioRequest);
 await ui.findByText('未接通');fireEvent.click(ui.getByRole('button',{name:'复制启用提示词'}));
 await ui.findByText('复制失败，请选择上方文字复制');
 expect(ui.getByRole('region',{name:'AI 标记自动同步'}).textContent).toContain('mh hook install --agent');
 expect(ui.getByRole('region',{name:'本次手动读取'}).querySelector('[role="status"]')).toBeNull();
});

it('uses the Agent setup prompt when sync is off and no Agent is configured',async()=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const request=vi.fn(async()=>({enabled:false,agents:[]}));const ui=withSync(request as StudioRequest);
 await ui.findByText('已关闭');expect(ui.queryByRole('button',{name:'开启自动同步'})).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'复制启用提示词'}));
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith(expect.stringContaining('mh hook enable')));
 expect(request).toHaveBeenCalledTimes(1);
});

it('shows manual instructions after re-enabling only if the Hook has yet to run',async()=>{
 for(const [state,status,manual] of [[connected,'已运行',false],[pending,'等待运行',true]] as const){
  let enabled=false;
  const request=vi.fn(async(_path:string,body?:{enabled:boolean})=>{if(body)enabled=body.enabled;return {...state,enabled};});
  const ui=withSync(request as StudioRequest);await ui.findByText('已关闭');
  expect(ui.getByRole('region',{name:'本次手动读取'})).toBeTruthy();
  fireEvent.click(ui.getByRole('button',{name:'开启自动同步'}));await ui.findByText(status);
  expect(Boolean(ui.queryByRole('region',{name:'本次手动读取'}))).toBe(manual);
  expect(request).toHaveBeenLastCalledWith('agent-sync',{enabled:true});
  ui.unmount();
 }
});

it('does not flash the manual fallback while checking a configured Agent',async()=>{
 let resolve!:(value:AgentSyncStatus)=>void;
 const ui=withSync(vi.fn(()=>new Promise<AgentSyncStatus>(done=>{resolve=done;})) as StudioRequest);
 expect(ui.getByText('正在检查')).toBeTruthy();expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
 resolve(connected);await ui.findByText('已运行');expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
});

it('keeps settings free of manual instructions even before setup',async()=>{
 let result:AgentSyncStatus={enabled:true,agents:[]};
 const ui=withSync(vi.fn(async()=>result) as StudioRequest,false);
 await ui.findByText('未接通');expect(ui.getByRole('button',{name:'复制启用提示词'})).toBeTruthy();
 expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
 result=pending;fireEvent(window,new Event('focus'));
 await ui.findByText('等待运行');expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();
});

it('localizes setup and manual instructions in English',async()=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const ui=withSync(vi.fn(async()=>({enabled:true,agents:[]})) as StudioRequest,true,'en');
 await ui.findByText('Not connected');
 expect(ui.getByText('Agent sync')).toBeTruthy();
 expect(ui.getByRole('region',{name:'Read markers for this turn'})).toBeTruthy();
 fireEvent.click(ui.getByText('Read markers for this turn',{selector:'summary b'}));
 fireEvent.click(ui.getByRole('button',{name:'Copy setup prompt'}));
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Enable automatic MotionHarness')));
 expect(ui.getByRole('button',{name:'Copy marker prompt'})).toBeTruthy();
});
