// @vitest-environment jsdom
import {StudioI18nProvider} from '../src/lib/i18n.js';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { parseExportPerformance, exportReportIssues, type ExportPerformanceReport } from '@motionharness/core/export-performance';
import { ExportPerformancePanel, chartFrames } from '../src/components/performance/ExportPerformancePanel.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import type { StudioRequest } from '../src/studio/transport.js';
afterEach(cleanup);
const report:ExportPerformanceReport={format:'MH_EXPORT_PERFORMANCE_V1',id:'test',createdAt:'2026-10-03',status:'completed',context:{project:'Fixture',sourceHash:'s',documentHash:'d',assetsHash:'a',lockfileHash:'l'},environment:{cli:'0.0.15',cliBuild:'abc',os:'macos',architecture:'arm',machine:'m',browser:'c',sdk:'s'},request:{format:'mp4',width:320,height:180,fps:10,start:0,duration:.2,quality:'high'},expectedFrames:2,totalMs:1000,stages:{firstCaptureMs:100},frames:[{index:0,time:0,totalMs:20,encodedAtMs:30},{index:1,time:.1,totalMs:25,encodedAtMs:50}]};
it('rejects duplicate, negative and inconsistent frame data',()=>{
 expect(parseExportPerformance(report)).toEqual(report);
 for(const frames of [[report.frames[0],report.frames[0]],[{index:0,time:0,totalMs:-1}],[{index:1,time:2}]]) expect(()=>parseExportPerformance({...report,frames})).toThrow();
 expect(()=>parseExportPerformance({...report,format:'future'})).toThrow();
});
it('does not claim speedup for different settings, environment, or partial capture',()=>{
 expect(exportReportIssues(report,report)).toEqual([]);
 expect(exportReportIssues(report,{...report,request:{...report.request,width:640}})).toContain('导出设置不同：width');
 expect(exportReportIssues(report,{...report,status:'cancelled'})).toContain('报告未完成或逐帧采集不完整');
 expect(exportReportIssues(report,{...report,frames:[]})).toContain('报告未完成或逐帧采集不完整');
});
it('accepts native pipe timings without inventing encoded packet measurements',()=>{
 const native={...report,environment:{...report.environment,exportPipeline:'native-ffmpeg'},frames:report.frames.map(({encodedAtMs,...frame})=>({...frame,submitMs:2}))};
 expect(exportReportIssues(report,native)).toEqual([]);
 expect(parseExportPerformance(native).frames[0].encodedAtMs).toBeUndefined();
 expect(exportReportIssues(report,{...native,frames:[{index:0,time:0},native.frames[1]]})).toContain('报告未完成或逐帧采集不完整');
});
it('keeps narrow slow-frame spikes when reducing chart points',()=>{
 const rows=Array.from({length:10000},(_,index)=>({index,time:index/30,totalMs:index===5387?900:2}));
 expect(chartFrames(rows,'totalMs',100)).toContain(rows[5387]);expect(chartFrames(rows,'totalMs',100).length).toBeLessThan(500);
});
it('loads the normal export result and compares imported JSON without starting a job',async()=>{
 const paths:string[]=[];
 const request:StudioRequest=async<T,>(path:string)=>{paths.push(path);return report as T;};
 await act(async()=>{render(<ExportPerformancePanel service={{request,task:{id:'test',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true,recordPerformance:true}}}/>,{wrapper:StudioThemeProvider});});
 expect(paths).toEqual(['exports/test/performance']);
 expect(screen.getByTestId('export-performance-summary').textContent).toContain('1.00 s');
 const file=new File([''],'baseline.json',{type:'application/json'});Object.defineProperty(file,'text',{value:async()=>JSON.stringify({...report,totalMs:2000})});
 await act(async()=>{fireEvent.change(screen.getByLabelText('导入基线报告'),{target:{files:[file]}});});
 expect(screen.getByTestId('export-performance-comparison').textContent).toContain('50.0%');
 const incompatible=new File([''],'other.json');Object.defineProperty(incompatible,'text',{value:async()=>JSON.stringify({...report,request:{...report.request,start:1},frames:report.frames.map(f=>({...f,time:f.time+1}))})});
 await act(async()=>{fireEvent.change(screen.getByLabelText('导入基线报告'),{target:{files:[incompatible]}});});
 expect(screen.getByRole('alert').textContent).toContain('start');
 expect(screen.getByTestId('export-performance-summary').textContent).not.toContain('%');

 expect(screen.getByLabelText('逐帧指标')).toBeTruthy();
 expect(paths).toEqual(['exports/test/performance']);
});
it('imports legacy benchmark summaries without inventing per-frame measurements',()=>{
 const legacy={format:'MH_EXPORT_BENCHMARK_V1',id:'old',phase:'completed',plan:{frameCount:2,request:report.request},results:[{side:'baseline',valid:true,elapsedMs:2000},{side:'current',valid:true,elapsedMs:1000}]};
 expect(parseExportPerformance(legacy,'baseline')).toMatchObject({totalMs:2000,frames:[],status:'legacy-summary'});
 expect(parseExportPerformance(legacy,'current')).toMatchObject({totalMs:1000,frames:[]});
});

it('shows the WAV mix duration without video frame metrics',()=>{
 const wav={...report,request:{...report.request,format:'wav'},environment:{exportPipeline:'native'},expectedFrames:0,frames:[],stages:{audioMixMs:16}};
 const request:StudioRequest=async<T,>()=>null as T;
 render(<ExportPerformancePanel reports={{b:wav}} service={{request}}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByTestId('export-performance-summary').textContent).toContain('16.00 ms');
 expect(screen.queryByText('首帧截图')).toBeNull();expect(screen.queryByText('最慢的 10 帧')).toBeNull();
 expect(screen.getByTestId('export-performance-panel').textContent).not.toMatch(/0\/0 帧|FPS/);
});

it('explicitly enables recording from the diagnostic panel and opens ordinary export panel',async()=>{
 const setRecording=vi.fn(),openExport=vi.fn();
 const request:StudioRequest=async<T,>()=>null as T;
 render(<ExportPerformancePanel service={{request,recording:false,setRecording,openExport}}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('switch',{name:'记录导出性能'}));expect(setRecording).toHaveBeenCalledWith(true);
 fireEvent.click(screen.getByRole('button',{name:'打开导出'}));expect(openExport).toHaveBeenCalledOnce();
});

it('uses the Studio language for export results without translating a project name',async()=>{
 const project='样片 A';
 const request:StudioRequest=async<T,>()=>({...report,context:{...report.context,project}}) as T;
 await act(async()=>{render(<StudioI18nProvider locale="en"><ExportPerformancePanel service={{request,task:{id:'english',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true,recordPerformance:true}}}/></StudioI18nProvider>,{wrapper:StudioThemeProvider});});
 expect(screen.getByRole('heading',{name:'Export recording'})).toBeTruthy();
 expect(screen.getByText(project)).toBeTruthy();
 const panel=screen.getByTestId('export-performance-panel');
 expect(panel.textContent?.replace(project,'')).not.toMatch(/[㐀-鿿]/u);
});
