// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MonitorStatus} from '../src/components/canvas/MonitorStatus.js';
import {monitorState} from '../src/studio/monitor-state.js';
import {SaveIndicator} from '../src/components/workspace/WorkspaceActions.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {AssetCenterNavigation} from '../src/components/assets/AssetCenterNavigation.js';
import {createStudioTransport,projectFailure} from '../src/studio/transport.js';
import {setLocale} from '@motionharness/core/i18n';
vi.mock('../src/components/moments/OpeningBall.js',()=>({OpeningBall:()=> <canvas/>}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();setLocale('zh-CN');});

it('announces a source update only after the new picture is presented, then clears it',()=>{
 vi.useFakeTimers();
 const ready=monitorState({hasFrame:true});
 const view=render(<MonitorStatus state={ready} presentedGeneration="1"/>);
 expect(screen.queryByRole('status')).toBeNull();
 view.rerender(<MonitorStatus state={monitorState({hasFrame:false,preparing:true})}/>);
 expect(view.container.querySelector('.studio-preview-loading')).toBeTruthy();
 expect(screen.getByRole('status').textContent).toContain('正在更新预览');
 view.rerender(<MonitorStatus state={ready} presentedGeneration="2"/>);
 expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 expect(screen.getByRole('status').textContent).toBe('源码已更新');
 act(()=>vi.advanceTimersByTime(5001));
 expect(screen.queryByRole('status')).toBeNull();
});

it('guides a source repair without an ineffective retry or a claim that an old frame is visible',()=>{
 const state=monitorState({hasFrame:false,preparing:true,sourceError:'scene failed\nfull diagnostic'});
 const view=render(<StudioThemeProvider><SaveIndicator label="已保存" tone="ok" phase="saved"/><MonitorStatus state={state} retry={vi.fn()}/></StudioThemeProvider>);
 const alert=screen.getByRole('alert');
 expect(screen.getByText('已保存')).toBeTruthy();
 expect(alert.querySelector('strong')?.textContent).toBe('新版源码无法预览');
 expect(alert.querySelector('p')?.textContent).toContain('如果 Agent 还在修改');
 expect(within(alert).queryByRole('button',{name:'重试预览'})).toBeNull();
 expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 const details=alert.querySelector('details')!;
 expect(details.open).toBe(false);
 fireEvent.click(details.querySelector('summary')!);
 expect(details.querySelector('pre')?.textContent).toBe('scene failed\nfull diagnostic');
});

it('starts compact when a valid picture remains and opens its source diagnostics without a retry',()=>{
 const state=monitorState({hasFrame:false,sourceError:'Syntax error',showingPrevious:true});
 const view=render(<MonitorStatus state={state} retry={vi.fn()}/>,{wrapper:StudioThemeProvider});
 expect(view.container.querySelector('[data-error-placement="edge"]')).toBeTruthy();
 expect(screen.queryByRole('alert')).toBeNull();
 expect(view.container.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBe('新版源码无法预览，正在显示上一版');
 fireEvent.click(screen.getByRole('button',{name:/正在显示上一版/}));
 expect(screen.getByRole('alert').querySelector('pre')?.textContent).toBe('Syntax error');
 expect(screen.queryByRole('button',{name:'重试预览'})).toBeNull();
});

it('centers a missing-original error and opens the available asset center on the named original',()=>{
 const state=monitorState({hasFrame:false,previewError:'Frame preparation failed: Original unavailable: 封面 (最终).png (404)'});
 const open=vi.fn(),retry=vi.fn();
 const view=render(<StudioThemeProvider><AssetCenterNavigation.Provider value={{open}}>
  <MonitorStatus state={state} retry={retry}/>
 </AssetCenterNavigation.Provider></StudioThemeProvider>);
 expect(view.container.querySelector('[data-error-placement="center"]')).toBeTruthy();
 expect(screen.getByText('封面 (最终).png')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'打开素材中心'}));
 expect(open).toHaveBeenCalledWith('封面 (最终).png');
 expect(screen.getByRole('button',{name:'重试预览'})).toBeTruthy();
 expect(screen.getByRole('alert').querySelector('details')?.open).toBe(false);
});

it('checks local connection, switches to stopped state when host is unreachable, and serializes checks',async()=>{
 let reject!:(error:Error)=>void;const retry=vi.fn(()=>new Promise<void>((_,r)=>reject=r));
 const state=monitorState({hasFrame:true,connection:{error:'TypeError: Failed to fetch'}});
 render(<MonitorStatus state={state} retry={retry}/>,{wrapper:StudioThemeProvider});
 const alert=screen.getByRole('alert');
 expect(alert.querySelector('strong')?.textContent).toBe('Studio 连不上本机工程');
 expect(alert.querySelector('p')?.textContent).toBe('点击「再次检测」确认连接；如果仍连不上，请尝试以下操作：');
 const steps=within(alert).getAllByRole('listitem');
 expect(steps).toHaveLength(2);
 expect(steps[0].textContent).toContain('请启动该工程，并打开 Studio');
 expect(steps[1].textContent).toContain('请在该工程目录运行 mh doctor，根据诊断结果修复问题');
 expect(steps[1].textContent).toContain('如果找不到 mh，请检查并修复 MotionHarness CLI 的本机全局安装');
 expect(steps[1].textContent).toContain('修复后请启动该工程并打开 Studio');
 expect(alert.querySelector('details')?.open).toBe(false);
 const button=screen.getByRole('button',{name:'再次检测'});
 expect(button.closest('[data-mh-ui]')).toBeTruthy();
 fireEvent.click(button);fireEvent.click(button);
 await act(async()=>{});expect(retry).toHaveBeenCalledOnce();expect((button as HTMLButtonElement).disabled).toBe(true);
 expect(button.textContent).toBe('正在检测…');
 await act(async()=>reject(new Error('Host unavailable')));
 expect(alert.querySelector('strong')?.textContent).toBe('本机服务已停止');
 expect(alert.querySelector('p')?.textContent).toContain('当前无法连接到本机 MotionHarness 服务');
 expect(alert.querySelector('p')?.textContent).toMatch(/上次检测 \d{2}:\d{2}:\d{2}，仍未连接到本机服务。/);
 expect(screen.getByRole('button',{name:'再次检测'})).toBeTruthy();
 expect(alert.querySelector('pre')?.textContent).toContain('Host unavailable');
 act(()=>setLocale('en'));
 expect(alert.querySelector('strong')?.textContent).toBe('Local service stopped');
 expect(screen.getByRole('button',{name:'Check again'})).toBeTruthy();
 expect(within(alert).getAllByRole('listitem')[1].textContent).toContain('Run mh doctor in the project folder and fix the issues it reports.');
});

it('starts expanded, keeps the compact warning through retries, and expands for a new failure after recovery',()=>{
 const state=(error:string)=>monitorState({hasFrame:true,connection:{error}});
 const first=state('TypeError: Failed to fetch');
 const view=render(<MonitorStatus state={first} retry={vi.fn()}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('alert')).toBeTruthy();
 const toggle=screen.getByRole('button',{name:'收起提示'});
 fireEvent.click(toggle);
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 expect(screen.queryByRole('alert')).toBeNull();
 expect(screen.getByRole('button',{name:/Studio 连不上本机工程.*怎么解决/})).toBe(toggle);
 view.rerender(<MonitorStatus state={state('Still unavailable')} busy retry={vi.fn()}/>);
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 fireEvent.click(toggle);
 expect(toggle.getAttribute('aria-expanded')).toBe('true');
 expect(screen.getByRole('alert').querySelector('pre')?.textContent).toBe('Still unavailable');
 fireEvent.click(toggle);
 view.rerender(<MonitorStatus state={monitorState({hasFrame:true})}/>);
 expect(screen.queryByRole('button',{name:/怎么解决/})).toBeNull();
 view.rerender(<MonitorStatus state={first}/>);
 expect(screen.getByRole('button',{name:'收起提示'}).getAttribute('aria-expanded')).toBe('true');
});

it('preserves the host permission code and copies the supplied command rather than inferring it from the diagnostic',async()=>{
 const command='mh open --browser "/my project"';
 const writeText=vi.fn().mockResolvedValue(undefined);
 vi.stubGlobal('navigator',{clipboard:{writeText}});
 const loader=createStudioTransport('/api',vi.fn().mockResolvedValue(Response.json({error:'permission denied',errorCode:'studio_local_network_denied',retry:command},{status:403})));
 const failure=await loader.request('state').then(()=>{throw new Error('Expected the request to fail');},projectFailure);
 const view=render(<MonitorStatus state={monitorState({hasFrame:false,connection:failure})}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByText('本机服务启动被权限拦截')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'复制打开命令'}));
 await waitFor(()=>expect(screen.getByRole('status').textContent).toBe('已复制'));
 expect(writeText).toHaveBeenCalledWith(command);
 view.rerender(<MonitorStatus state={monitorState({hasFrame:false,connection:{error:'permission denied'}})}/>);
 expect(screen.queryByRole('button',{name:'复制打开命令'})).toBeNull();
 expect(screen.getByText('Studio 连不上本机工程')).toBeTruthy();
});

it('keeps save-conflict guidance with the save indicator',()=>{
 render(<SaveIndicator phase="conflict" tone="warn" label="保存冲突" detail="The document changed outside this session"/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'保存冲突'}));
 expect(screen.getByRole('alert').querySelector('p')?.textContent).toContain('避免覆盖较新的版本');
});

it('distinguishes an inactive empty monitor from a valid black or transparent completed frame',()=>{
 const view=render(<MonitorStatus state={monitorState({active:false,hasFrame:false})}/>);
 expect(screen.getByText('暂无预览')).toBeTruthy();expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 view.rerender(<MonitorStatus state={monitorState({hasFrame:true})}/>);
 expect(screen.queryByText('暂无预览')).toBeNull();
});
