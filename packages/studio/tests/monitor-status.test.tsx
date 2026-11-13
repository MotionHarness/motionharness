// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MonitorStatus} from '../src/components/canvas/MonitorStatus.js';
import {monitorState} from '../src/studio/monitor-state.js';
import {SaveIndicator} from '../src/components/workspace/WorkspaceActions.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {setLocale} from '@motionharness/core/i18n';
vi.mock('../src/components/moments/OpeningBall.js',()=>({OpeningBall:()=> <canvas/>}));
afterEach(()=>{cleanup();setLocale('zh-CN');});
it('keeps a usable picture unobscured while the target frame catches up, then clears feedback after a rebuild',()=>{
 const view=render(<MonitorStatus state={monitorState({hasFrame:true})}/>);
 expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 expect(screen.queryByRole('status')).toBeNull();
 view.rerender(<MonitorStatus state={monitorState({hasFrame:false,preparing:true})}/>);
 expect(view.container.querySelector('.studio-preview-loading')).toBeTruthy();
 expect(screen.getByRole('status').textContent).toContain('正在准备预览');
 view.rerender(<MonitorStatus state={monitorState({hasFrame:true})}/>);
 expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 expect(view.container.textContent).toBe('');
});
it('shows a failure instead of an endless loader, without changing the independent saved indicator',()=>{
 const state=monitorState({hasFrame:false,preparing:true,error:'scene failed\nfull diagnostic'});
 const view=render(<StudioThemeProvider><SaveIndicator label="已保存" tone="ok" phase="saved"/><MonitorStatus state={state}/></StudioThemeProvider>);
 expect(screen.getByText('已保存')).toBeTruthy();expect(screen.getByRole('alert').textContent).toContain('scene失败');
 expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 const details=view.container.querySelector('details')!;expect(details.open).toBe(false);
 fireEvent.click(details.querySelector('summary')!);expect(details.querySelector('pre')?.textContent).toBe('scene failed\nfull diagnostic');
});
it('keeps reconnect feedback in the same footer and serializes retries, retaining actionable diagnostics after failure',async()=>{
 let reject!:(error:Error)=>void;const retry=vi.fn(()=>new Promise<void>((_,r)=>reject=r));
 const view=render(<StudioThemeProvider><MonitorStatus state={monitorState({hasFrame:true,disconnected:true})} retry={retry}/></StudioThemeProvider>);
 expect(screen.getByRole('alert').textContent).toContain('工程连接已断开');
 expect(view.container.querySelector('.studio-reconnect-overlay')).toBeNull();
 const button=screen.getByRole('button',{name:'重试'});fireEvent.click(button);fireEvent.click(button);
 await act(async()=>{});expect(retry).toHaveBeenCalledOnce();expect((button as HTMLButtonElement).disabled).toBe(true);
 await act(async()=>reject(new Error('Host unavailable')));
 expect(screen.getByRole('button',{name:'重试'})).toBeTruthy();expect(screen.getByRole('alert').textContent).toContain('Host unavailable');
});
it('distinguishes an inactive empty monitor from a valid black or transparent completed frame',()=>{
 const view=render(<MonitorStatus state={monitorState({active:false,hasFrame:false})}/>);
 expect(screen.getByText('暂无预览')).toBeTruthy();expect(view.container.querySelector('.studio-preview-loading')).toBeNull();
 view.rerender(<MonitorStatus state={monitorState({hasFrame:true})}/>);
 expect(screen.queryByText('暂无预览')).toBeNull();
});
