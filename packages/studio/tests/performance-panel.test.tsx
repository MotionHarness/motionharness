// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PerformancePanel } from '../src/components/performance/PerformancePanel.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { beginMetric, endMetric, recordPreviewMetric } from '@motionharness/core/performance';
import { useRef, useState } from 'react';
import { StudioScopeProvider } from '../src/studio/scope.js';
afterEach(()=>{cleanup();vi.useRealTimers();});
const context={buildId:'build',revision:1,width:1920,height:1080,fps:60,duration:12,instances:25};
const developerShortcut={key:'P',code:'KeyP',ctrlKey:true,altKey:true,shiftKey:true};
const enableDiagnostics=()=>fireEvent.keyDown(window,developerShortcut);
it.each(['standard','pro'] as const)('hides %s diagnostics until the developer shortcut and resets on remount',projectType=>{
 const view=render(<PerformancePanel context={{...context,projectType}} startPlayback={()=>{}} locked={false}/>,{wrapper:StudioThemeProvider});
 expect(screen.queryByRole('button',{name:'性能诊断'})).toBeNull();expect(beginMetric()).toBeUndefined();
 fireEvent.keyDown(window,{...developerShortcut,ctrlKey:false,metaKey:true,key:'∏'});
 expect(screen.getByRole('button',{name:'性能诊断'})).toBeTruthy();expect(beginMetric()).toBeUndefined();
 fireEvent.keyDown(window,developerShortcut);expect(screen.queryByRole('button',{name:'性能诊断'})).toBeNull();
 enableDiagnostics();view.unmount();
 render(<PerformancePanel context={{...context,projectType}} startPlayback={()=>{}} locked={false}/>,{wrapper:StudioThemeProvider});
 expect(screen.queryByRole('button',{name:'性能诊断'})).toBeNull();
});
it('ignores incomplete shortcuts, repeats, IME, prevented events and text editing',()=>{
 render(<><PerformancePanel context={context} startPlayback={()=>{}} locked={false}/><input aria-label="Text"/><div contentEditable role="textbox" aria-label="Editable"/></>,{wrapper:StudioThemeProvider});
 for(const patch of [{ctrlKey:false},{altKey:false},{shiftKey:false},{code:'KeyD'},{repeat:true},{isComposing:true}])fireEvent.keyDown(window,{...developerShortcut,...patch});
 const blocked=new KeyboardEvent('keydown',{...developerShortcut,cancelable:true});blocked.preventDefault();window.dispatchEvent(blocked);
 for(const name of ['Text','Editable'])fireEvent.keyDown(screen.getByRole('textbox',{name}),developerShortcut);
 expect(screen.queryByRole('button',{name:'性能诊断'})).toBeNull();
 enableDiagnostics();expect(screen.getByRole('button',{name:'性能诊断'})).toBeTruthy();
});
it('routes the developer shortcut only to the owning embedded Studio',()=>{
 function Embedded({name}:{name:string}){const root=useRef<HTMLDivElement>(null);return <StudioScopeProvider root={root}><div ref={root} data-testid={name}><button>{name}</button><PerformancePanel context={context} startPlayback={()=>{}} locked={false}/></div></StudioScopeProvider>;}
 render(<><Embedded name="First"/><Embedded name="Second"/><button>Outside</button></>,{wrapper:StudioThemeProvider});
 fireEvent.keyDown(screen.getByText('First'),developerShortcut);
 expect(screen.getByTestId('First').querySelector('[data-telemetry-id="performance.open"]')).not.toBeNull();
 expect(screen.getByTestId('Second').querySelector('[data-telemetry-id="performance.open"]')).toBeNull();
 fireEvent.keyDown(screen.getByText('Outside'),developerShortcut);
 expect(screen.getAllByRole('button',{name:'性能诊断'})).toHaveLength(1);
 fireEvent.keyDown(screen.getByText('Second'),developerShortcut);
 expect(screen.getAllByRole('button',{name:'性能诊断'})).toHaveLength(2);
});
it('stops preview sampling and disables future export recording when hidden',()=>{
 vi.useFakeTimers();const setRecording=vi.fn();
 function App(){const [recording,setRecord]=useState(false);return <PerformancePanel context={context} startPlayback={()=>{}} locked={false} exportService={{request:async<T,>()=>null as T,recording,setRecording:value=>{setRecording(value);setRecord(value);}}}/>;}
 render(<App/>,{wrapper:StudioThemeProvider});enableDiagnostics();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 fireEvent.mouseDown(screen.getByRole('tab',{name:'导出性能'}),{button:0,ctrlKey:false});
 fireEvent.click(screen.getByRole('switch',{name:'记录导出性能'}));expect(setRecording).toHaveBeenLastCalledWith(true);
 fireEvent.mouseDown(screen.getByRole('tab',{name:'预览性能'}),{button:0,ctrlKey:false});
 fireEvent.click(screen.getByRole('button',{name:'从头播放并采样 · 8s'}));expect(beginMetric()).toBeDefined();
 fireEvent.keyDown(window,developerShortcut);
 expect(beginMetric()).toBeUndefined();expect(setRecording).toHaveBeenLastCalledWith(false);
 expect(screen.queryByRole('button',{name:'性能诊断'})).toBeNull();expect(screen.queryByRole('dialog')).toBeNull();
 enableDiagnostics();fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 fireEvent.mouseDown(screen.getByRole('tab',{name:'导出性能'}),{button:0,ctrlKey:false});
 expect(screen.getByRole('switch',{name:'记录导出性能'}).getAttribute('aria-checked')).toBe('false');
});
it('samples from the requested current position and stops at the project end',()=>{
 vi.useFakeTimers();const play=vi.fn();
 render(<PerformancePanel context={context} currentTime={()=>10} startPlayback={play} locked={false}/>,{wrapper:StudioThemeProvider});
 enableDiagnostics();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));fireEvent.click(screen.getByRole('button',{name:'从当前位置采样'}));
 expect(play).toHaveBeenCalledWith(10);expect(beginMetric()).toBeDefined();
 act(()=>{vi.advanceTimersByTime(2100);});expect(beginMetric()).toBeUndefined();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));expect(screen.getByTestId('performance-report')).toBeTruthy();
});
it('presents Standard complete-frame measurements without inventing editable instance counts',()=>{
 vi.useFakeTimers();const {instances,...standard}=context;
 render(<PerformancePanel context={{...standard,projectType:'standard'}} startPlayback={()=>{}} locked={false}/>,{wrapper:StudioThemeProvider});
 enableDiagnostics();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 expect(screen.getByText(/Standard 场景/)).toBeTruthy();expect(screen.queryByText(/25 实例/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'从头播放并采样 · 8s'}));
 const token=beginMetric();recordPreviewMetric('commits',{},1);recordPreviewMetric('ready',{},1);endMetric(token,'standard.frame-wait');
 act(()=>{vi.advanceTimersByTime(8200);});fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 expect(screen.getByTestId('performance-report').textContent).toContain('场景帧请求往返');
 expect(screen.getByTestId('performance-report').textContent).toContain('长任务仅覆盖 Studio 界面线程');
});
it('does not sample until requested, closes while capturing, and produces a report',()=>{
 vi.useFakeTimers();const play=vi.fn();
 render(<PerformancePanel context={context} startPlayback={play} locked={false}/>,{wrapper:StudioThemeProvider});
 enableDiagnostics();
 expect(beginMetric()).toBeUndefined();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 fireEvent.click(screen.getByRole('button',{name:'从头播放并采样 · 8s'}));
 expect(play).toHaveBeenCalledOnce();expect(beginMetric()).toBeDefined();
 act(()=>{vi.advanceTimersByTime(8200);});
 expect(beginMetric()).toBeUndefined();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 expect(screen.getByTestId('performance-report').textContent).toContain('画面提交 / 秒');
 expect(screen.getByRole('button',{name:'导出 JSON'}).hasAttribute('disabled')).toBe(false);
});
it('cleans up a running capture on unmount',()=>{
 vi.useFakeTimers();const view=render(<PerformancePanel context={context} startPlayback={()=>{}} locked={false}/>,{wrapper:StudioThemeProvider});
 enableDiagnostics();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));fireEvent.click(screen.getByRole('button',{name:'从头播放并采样 · 8s'}));
 view.unmount();expect(beginMetric()).toBeUndefined();
});
it('keeps imported export reports when switching tabs or closing diagnostics',async()=>{
 const request=async<T,>()=>null as T;
 render(<PerformancePanel context={context} startPlayback={()=>{}} locked={false} exportService={{request}}/>,{wrapper:StudioThemeProvider});
 enableDiagnostics();
 fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 fireEvent.mouseDown(screen.getByRole('tab',{name:'导出性能'}),{button:0,ctrlKey:false});
 const file=new File([''],'baseline.json');Object.defineProperty(file,'text',{value:async()=>JSON.stringify({format:'MH_EXPORT_PERFORMANCE_V1',id:'retained',createdAt:'now',status:'cancelled',context:{project:'Retained baseline'},environment:{},request:{format:'mp4',width:320,height:180,fps:10,start:0,duration:1,quality:'high'},expectedFrames:10,stages:{},frames:[]})});
 await act(async()=>{fireEvent.change(screen.getByLabelText('导入基线报告'),{target:{files:[file]}});});
 expect(screen.getByText('Retained baseline')).toBeTruthy();
 fireEvent.mouseDown(screen.getByRole('tab',{name:'预览性能'}),{button:0,ctrlKey:false});
 fireEvent.mouseDown(screen.getByRole('tab',{name:'导出性能'}),{button:0,ctrlKey:false});
 expect(screen.getByText('Retained baseline')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'关闭'}));fireEvent.click(screen.getByRole('button',{name:'性能诊断'}));
 fireEvent.mouseDown(screen.getByRole('tab',{name:'导出性能'}),{button:0,ctrlKey:false});
 expect(screen.getByText('Retained baseline')).toBeTruthy();
});
