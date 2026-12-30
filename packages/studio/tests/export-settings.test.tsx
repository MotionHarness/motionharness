import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExportSettingsDialog,type ExportOptions } from "../src/components/history/ExportSettingsDialog.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { useEffect, type ReactNode } from 'react';
import type { StudioExportActionContext } from '../src/studio/export-actions.js';
import { useLocalExportCapabilities } from '../src/studio/useLocalExportCapabilities.js';
import type { StudioRequest } from '../src/studio/transport.js';
import { Dialog, DialogContent } from '@motionharness/ui/dialog';
function SettingsWrapper({children}:{children:ReactNode}){return <StudioThemeProvider><Dialog open><DialogContent>{children}</DialogContent></Dialog></StudioThemeProvider>;}
const input=(label:string)=>screen.getByLabelText(label) as HTMLInputElement;
function edit(label:string,value:string){const field=input(label);fireEvent.focus(field);fireEvent.change(field,{target:{value}});fireEvent.blur(field);}
const settings={width:1280,height:720,fps:30,duration:6.4};
const plan=async(request:ExportOptions)=>({request,frameCount:Math.ceil(request.duration*request.fps-1e-8),encodedDuration:Math.ceil(request.duration*request.fps-1e-8)/request.fps,targetBitrate:2400000,estimatedBytes:12000});
function mount(props:Partial<Parameters<typeof ExportSettingsDialog>[0]>={}){return render(<ExportSettingsDialog format="mp4" settings={settings} time={0} plan={plan} start={async()=>{}} close={()=>{}} {...props}/>,{wrapper:SettingsWrapper});}
const select=(name:string)=>screen.getByRole('combobox',{name});
const openSelect=(name:string)=>fireEvent.keyDown(select(name),{key:'ArrowDown'});
const option=(name:string)=>screen.findByRole('option',{name});
async function choose(name:string,value:string){
 openSelect(name);
 fireEvent.keyDown(await option(value),{key:'Enter'});
}
const chooseFormat=(name:string)=>choose('输出格式',name);
const chooseBlur=(name:'关'|'标准'|'高质量')=>choose('运动模糊',name);
it('shows native image and audio formats while optional encoders are being discovered',async()=>{
 let complete!:(value:unknown)=>void;
 const request:StudioRequest=<T,>()=>new Promise<T>(resolve=>{complete=value=>resolve(value as T);});
 const start=vi.fn(async()=>{});
 function LocalSettings(){return <ExportSettingsDialog format="mp4" settings={settings} time={0} plan={plan} start={start} close={()=>{}} capabilities={useLocalExportCapabilities(request)}/>;}
 render(<LocalSettings/>,{wrapper:SettingsWrapper});
 openSelect('输出格式');
 expect(await option('PNG 序列 · ZIP')).toBeTruthy();
 expect(screen.queryByRole('option',{name:'GIF · 动图'})).toBeNull();
 fireEvent.keyDown(await option('WAV · 混音'),{key:'Enter'});
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({format:'wav'}),undefined));
 await act(async()=>complete({formats:['png','apng','png-sequence','wav','gif'],motionBlur:true}));
 openSelect('输出格式');
 expect(await option('GIF · 动图')).toBeTruthy();
 expect(screen.queryByRole('option',{name:'MP4 · 视频'})).toBeNull();
});
it('submits the export form of the correct Studio when two dialogs are mounted',async()=>{
 const first=vi.fn(async()=>{}),second=vi.fn(async()=>{});
 mount({start:first});mount({start:second});
 const buttons=document.querySelectorAll<HTMLButtonElement>('.studio-export-start');
 expect(buttons).toHaveLength(2);expect(buttons[0]!.form).not.toBe(buttons[1]!.form);
 fireEvent.click(buttons[1]!);
 await waitFor(()=>expect(second).toHaveBeenCalledOnce());expect(first).not.toHaveBeenCalled();
});
it('does not offer native motion blur when the host has no capability',()=>{
 mount();expect(screen.queryByRole('combobox',{name:'运动模糊'})).toBeNull();
});
it('defaults motion blur off, sends the selected preset, and restores it from the dialog draft',async()=>{
 const draft:{current:import('../src/components/history/ExportSettingsDialog.js').ExportSettingsDraft|undefined}={current:undefined};
 const start=vi.fn(async(_options:ExportOptions)=>{});const first=mount({draft,start,capabilities:{motionBlur:true}});
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledOnce());expect(start.mock.calls[0]?.[0]).not.toHaveProperty('motionBlur');
 await chooseBlur('标准');
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenLastCalledWith(expect.objectContaining({motionBlur:{shutterAngle:180,samples:4}}),undefined));
 await chooseBlur('高质量');
 first.unmount();mount({draft,start,capabilities:{motionBlur:true}});
 expect(select('运动模糊').textContent).toBe('高质量');
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenLastCalledWith(expect.objectContaining({motionBlur:{shutterAngle:180,samples:8}}),undefined));
 await chooseBlur('关');
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledTimes(4));expect(start.mock.calls[3]?.[0]).not.toHaveProperty('motionBlur');
});
it('renders an explicit effect preview without file delivery, invalidates changed settings, and cancels pending work',async()=>{
 const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:test-preview'),revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
 const start=vi.fn(async()=>{}),choose=vi.fn(async()=>null);
 let signal:AbortSignal|undefined;
 const renderPreview=vi.fn(async(_request:ExportOptions,_selection:unknown,abort:AbortSignal)=>{signal=abort;return {blob:new Blob(['png']),format:'png' as const};});
 const view=mount({start,chooseDestination:choose,renderPreview,capabilities:{motionBlur:true}});
 await chooseBlur('标准');
 fireEvent.click(screen.getByRole('button',{name:'预览当前帧效果'}));
 await screen.findByAltText('导出效果');expect(start).not.toHaveBeenCalled();expect(choose).not.toHaveBeenCalled();
 expect(renderPreview).toHaveBeenCalledWith(expect.objectContaining({motionBlur:{shutterAngle:180,samples:4}}),{kind:'frame',time:0},expect.any(AbortSignal),expect.any(Function));
 await chooseBlur('高质量');expect(screen.queryByAltText('导出效果')).toBeNull();
 renderPreview.mockImplementation(async(_request,_selection,abort)=>{signal=abort;await new Promise<void>((_resolve,reject)=>abort.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));return {blob:new Blob(),format:'png'};});
 fireEvent.click(screen.getByRole('button',{name:'预览当前帧效果'}));await screen.findByRole('button',{name:'取消预览'});
 fireEvent.click(screen.getByRole('button',{name:'取消预览'}));await waitFor(()=>expect(signal?.aborted).toBe(true));
 await waitFor(()=>expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(false));
 expect(screen.queryByRole('alert')).toBeNull();view.unmount();expect(revoke).toHaveBeenCalledWith('blob:test-preview');create.mockRestore();revoke.mockRestore();
});
it('exports the remaining range from the single range editor and preserves the opposite endpoint',async()=>{
 const start=vi.fn(async()=>{});mount({start});
 edit('导出起点（秒）','2.5');
 expect(input('导出终点（秒）').value).toBe('6.4');
 expect(screen.queryByLabelText('开始时间（秒）')).toBeNull();expect(screen.queryByLabelText('时长（秒）')).toBeNull();
 await waitFor(()=>expect(screen.getByRole('status',{name:'导出配置摘要'}).textContent).toContain('3.9 秒'));
 edit('导出终点（秒）','4');edit('导出起点（秒）','3');
 expect(input('导出终点（秒）').value).toBe('4');expect(start).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({start:3,duration:1}),undefined));
});
it('retains the last valid range while typing and rejects invalid drafts before choosing a file or starting',async()=>{
 const start=vi.fn(async()=>{}),choose=vi.fn(async()=>null);mount({start,chooseDestination:choose});
 for(const value of ['', '-1', '6.4', '7']){
  const field=input('导出起点（秒）');fireEvent.focus(field);fireEvent.change(field,{target:{value}});
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('slider',{name:'导出起点'}).getAttribute('aria-valuenow')).toBe('0');
  fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
  expect(screen.getByRole('alert').textContent).toContain('起点需早于终点');
  expect(start).not.toHaveBeenCalled();expect(choose).not.toHaveBeenCalled();
 }
});
it('keeps PNG sampling independent and restores the previous MP4 selection on format switches',async()=>{
 const start=vi.fn(async()=>{});mount({start});
 edit('导出起点（秒）','1');edit('导出终点（秒）','3');
 await chooseFormat('PNG · 单帧');
 edit('画面时间（秒）','6.4');
 expect(screen.queryByRole('button',{name:'播放选区'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({format:'png',start:6.4,duration:1/30}),undefined));
 await chooseFormat('MP4 · 视频');
 expect(input('导出起点（秒）').value).toBe('1');expect(input('导出终点（秒）').value).toBe('3');
});
it('summarizes host-normalized output, small file size and destination before submitting that request',async()=>{
 const start=vi.fn(async()=>{}),check=vi.fn(async(request:ExportOptions)=>({...await plan({...request,fps:60}),frameCount:120,encodedDuration:2}));
 mount({plan:check,start});edit('导出起点（秒）','1');edit('导出终点（秒）','3');
 const summary=screen.getByRole('status',{name:'导出配置摘要'});
 await waitFor(()=>expect(summary.textContent).toContain('MP4 · H.264 · 成片时长：2 秒'));
 expect(summary.textContent).toContain('1280 × 720 · 60 fps');expect(summary.textContent).toContain('11.7 KB');expect(summary.textContent).toContain('用浏览器下载');
 expect(summary.textContent).not.toContain('Mbps');expect(summary.querySelector('[title]')?.getAttribute('title')).toContain('120 帧');
 expect(start).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({start:1,duration:2,fps:60}),undefined));
});
it('preserves the dialog and host validation error without starting a task',async()=>{
 const start=vi.fn(async()=>{});mount({format:'png',time:.5,plan:async()=>{throw new Error('Invalid range');},start});
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Invalid range'));expect(start).not.toHaveBeenCalled();
});
it('changes output quality without resetting the range or submitting, and passes the selected destination',async()=>{
 const start=vi.fn(async()=>{}),check=vi.fn(plan),output={name:'film.mp4',write:vi.fn(async()=>{})};mount({start,plan:check,chooseDestination:async()=>output});
 edit('导出起点（秒）','1');edit('导出终点（秒）','3');
 await choose('导出质量','极高质量');
 await waitFor(()=>expect(check).toHaveBeenLastCalledWith(expect.objectContaining({quality:'master',start:1,duration:2})));
 await choose('导出质量','极高质量');
 expect(screen.getByRole('status',{name:'导出配置摘要'}).textContent).toContain('成片时长：2 秒');
 fireEvent.click(screen.getByRole('button',{name:'选择保存位置'}));await screen.findByText('film.mp4',{selector:'b'});
 expect(start).not.toHaveBeenCalled();expect(output.write).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({quality:'master',start:1,duration:2}),output));
});

it('offers ProRes only when the host declares it, preserving the video range and a MOV destination',async()=>{
 const start=vi.fn(async()=>{}),choose=vi.fn(async()=>({name:'overlay.mov',write:async()=>{}}));
 const absent=mount();openSelect('输出格式');await option('MP4 · 视频');
 expect(screen.queryByRole('option',{name:'ProRes · MOV'})).toBeNull();absent.unmount();
 mount({capabilities:{proRes:true},start,chooseDestination:choose});
 edit('导出起点（秒）','1.2');edit('导出终点（秒）','4.4');
 await chooseFormat('ProRes · MOV');
 expect(input('导出起点（秒）').value).toBe('1.2');expect(input('导出终点（秒）').value).toBe('4.4');
 expect(screen.getByLabelText('视频背景').textContent).toContain('保留透明');
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({format:'mov',codec:'prores-4444',alpha:'straight',start:1.2,duration:3.2}),expect.objectContaining({name:'overlay.mov'})));
 expect(choose).toHaveBeenCalledWith('mov');
 await chooseFormat('PNG · 单帧');edit('画面时间（秒）','5');
 await chooseFormat('ProRes · MOV');
 expect(input('导出起点（秒）').value).toBe('1.2');expect(input('导出终点（秒）').value).toBe('4.4');
});

it('uses the host action with the validated range, without opening a file picker or starting twice',async()=>{
 let finish!:()=>void;const send=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 const start=vi.fn(async()=>{}),choose=vi.fn(async()=>null);
 mount({start,chooseDestination:choose,actions:context=><button disabled={context.busy} onClick={()=>void context.run(send)}>发送到剪辑软件</button>});
 edit('导出起点（秒）','2');edit('导出终点（秒）','4');
 const action=screen.getByRole('button',{name:'发送到剪辑软件'});
 fireEvent.click(action);fireEvent.click(action);
 await waitFor(()=>expect(send).toHaveBeenCalledOnce());
 expect(send).toHaveBeenCalledWith(expect.objectContaining({start:2,duration:2}));
 expect(choose).not.toHaveBeenCalled();expect(start).not.toHaveBeenCalled();
 expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(true);
 await act(async()=>finish());
 await waitFor(()=>expect(action.hasAttribute('disabled')).toBe(false));
});

it('rejects an invalid range before sending to a host destination',async()=>{
 const send=vi.fn(async()=>{});
 mount({actions:context=><button onClick={()=>void context.run(send)}>发送到剪辑软件</button>});
 fireEvent.change(input('导出终点（秒）'),{target:{value:'0'}});
 fireEvent.click(screen.getByRole('button',{name:'发送到剪辑软件'}));
 expect(screen.getByRole('alert').textContent).toContain('起点需早于终点');expect(send).not.toHaveBeenCalled();
});

it.each(['completed','failed','cancelled'] as const)('observes an existing task without planning, then releases busy on %s',async phase=>{
 let finish!:()=>void;const pending=new Promise<void>((resolve,reject)=>{finish=()=>phase==='failed'?reject(new Error('已接受任务失败')):resolve();});
 const check=vi.fn(async()=>{throw new Error('Export is running');}),start=vi.fn(async()=>{}),choose=vi.fn(async()=>null);
 function Existing({context}:{context:StudioExportActionContext}){
  useEffect(()=>{void context.observe(()=>pending);},[]);
  return <span>正在恢复发送状态</span>;
 }
 const view=mount({plan:check,start,chooseDestination:choose,actions:context=><Existing context={context}/>});
 await act(async()=>{await new Promise(resolve=>setTimeout(resolve,200));});
 expect(check).not.toHaveBeenCalled();expect(choose).not.toHaveBeenCalled();expect(start).not.toHaveBeenCalled();
 expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(true);
 expect(screen.queryByRole('alert')).toBeNull();
 await act(async()=>finish());
 expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(false);
 if(phase==='failed')expect(screen.getByRole('alert').textContent).toContain('已接受任务失败');
 view.unmount();
});
it('keeps image, audio and video output settings separate when switching formats',async()=>{
 const start=vi.fn(async(_options:ExportOptions)=>{});mount({start,capabilities:{formats:['mp4','png','gif','apng','wav','png-sequence'],motionBlur:true,hevc:true}});
 await chooseBlur('标准');
 openSelect('输出格式');
 const gif=await option('GIF · 动图');
 expect(screen.queryByRole('option',{name:'WebP · 动图'})).toBeNull();
 fireEvent.keyDown(gif,{key:'Enter'});
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({format:'gif',fps:20,alpha:'straight'}),undefined));
 await chooseFormat('WAV · 混音');
 expect(screen.queryByRole('combobox',{name:'运动模糊'})).toBeNull();expect(screen.queryByRole('combobox',{name:'导出分辨率'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start.mock.calls.at(-1)?.[0].format).toBe('wav'));
 expect(start.mock.calls.at(-1)?.[0]).not.toHaveProperty('motionBlur');
 await chooseFormat('PNG 序列 · ZIP');
 expect(select('运动模糊').textContent).toBe('标准');
 await chooseFormat('MP4 · 视频');expect(select('视频编码')).toBeTruthy();
});
it('offers common non-integer frame rate presets by default and submits the selected rate',async()=>{
 const start=vi.fn(async(_options:ExportOptions)=>{});
 mount({start});
 openSelect('输出 FPS');
 expect(await option('23.976')).toBeTruthy();
 expect(await option('25')).toBeTruthy();
 expect(await option('29.97')).toBeTruthy();
 expect(await option('50')).toBeTruthy();
 expect(await option('59.94')).toBeTruthy();
 fireEvent.keyDown(await option('23.976'),{key:'Enter'});
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({format:'mp4',fps:23.976}),undefined));
});
it('keeps the frame rate dropdown reopenable after choosing custom and switches back to presets',async()=>{
 const draft:{current:import('../src/components/history/ExportSettingsDialog.js').ExportSettingsDraft|undefined}={current:undefined};
 const start=vi.fn(async(_options:ExportOptions)=>{});
 const first=mount({draft,start});
 await choose('输出 FPS','自定义');
 expect(select('输出 FPS').textContent).toBe('自定义');
 edit('自定义帧率','48');
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenLastCalledWith(expect.objectContaining({format:'mp4',fps:48}),undefined));
 first.unmount();
 mount({draft,start});
 expect(select('输出 FPS').textContent).toBe('自定义');
 expect(input('自定义帧率').value).toBe('48');
 await choose('输出 FPS','60');
 expect(select('输出 FPS').textContent).toBe('60');
 expect(screen.queryByLabelText('自定义帧率')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenLastCalledWith(expect.objectContaining({format:'mp4',fps:60}),undefined));
});
it('explains why MP4 fell back to H.265 when H.264 is unavailable on the host',async()=>{
 const start=vi.fn(async(_options:ExportOptions)=>{});
 mount({start,capabilities:{formats:['mp4','png'],mp4:false,hevc:true,mp4Issue:'FFmpeg has no working H.264 encoder'}});
 expect(select('视频编码').textContent).toContain('H.265 / HEVC');
 const note=screen.getByText(/当前环境缺少可用的 H\.264 编码器/);
 expect(note.getAttribute('title')).toContain('FFmpeg has no working H.264 encoder');
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({format:'mp4',codec:'hevc'}),undefined));
});
