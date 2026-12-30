import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useEffect, useState, type ComponentProps } from 'react';
import { ExportPanel } from '../src/studio/ExportPanel.js';
import type { StudioExport } from '../src/studio/ExportDialog.js';
import * as exportFiles from '../src/studio/export-file.js';
import {setLocale} from '@motionharness/core/i18n';
const accepted=(id:string):StudioExport=>({id,phase:'preparing',locked:true,cancelRequested:false,rendered:false,saved:false});
const exportResult={status:async(id:string)=>accepted(id),artifactUrl:()=>'/artifact'};
function ExportDialog({reopenKey=0,...result}:Omit<ComponentProps<typeof ExportPanel>['result'],keyof typeof exportResult>&{reopenKey?:number}){
 const [open,setOpen]=useState(false);
 useEffect(()=>{if(reopenKey)setOpen(true);},[reopenKey]);
 return <ExportPanel open={open} setOpen={setOpen} fileName="project" result={{...exportResult,...result}} configuration={{format:'mp4',settings:{width:800,height:450,fps:30,duration:1},time:0,plan:async request=>({request,frameCount:30,encodedDuration:1,targetBitrate:null,estimatedBytes:null}),start:async()=>accepted('next')}}/>;
}
import { StudioThemeProvider } from "../src/lib/theme.js";
it('restores preview cancellation after a reload without presenting it as a delivered export',()=>{
 const cancel=vi.fn(),task={id:'preview-reload',previewOnly:true,phase:'rendering',locked:true,cancelRequested:false,rendered:false,saved:false};
 const view=render(<ExportDialog task={task} cancel={cancel}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('heading',{name:'导出 MP4'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'取消预览'}));expect(cancel).toHaveBeenCalledOnce();
 view.rerender(<ExportDialog task={{...task,phase:'cancelled',locked:false}} cancel={cancel}/>);
 expect(screen.queryByRole('link',{name:'下载导出文件'})).toBeNull();
 expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(false);
});
it('CLI verification renders stay quiet while Studio exports still open their result',()=>{
 const task={id:'cli-verification',owner:'cli-123',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true};
 const ui=render(<ExportDialog task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 expect(screen.queryByRole('dialog')).toBeNull();
 ui.rerender(<ExportDialog task={{...task,id:'studio-export',owner:undefined}} cancel={()=>{}}/>);
 expect(screen.getByRole('dialog')).toBeTruthy();
});
it('returns from a preview to settings with the previous delivery still on Recent',()=>{
 const task={id:'delivered',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true};
 const ui=render(<ExportDialog task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'导出设置'}));
 ui.rerender(<ExportDialog task={{...task,id:'preview',phase:'rendering',locked:true,previewOnly:true}} cancel={()=>{}}/>);
 ui.rerender(<ExportDialog task={task} cancel={()=>{}}/>);
 expect(screen.getByRole('button',{name:'导出设置'}).getAttribute('aria-pressed')).toBe('true');
 const recent=screen.getByRole('button',{name:'最近导出'});
 expect(recent.hasAttribute('disabled')).toBe(false);
 fireEvent.click(recent);
 expect(recent.getAttribute('aria-pressed')).toBe('true');
});
it('localizes retained export failures when switching languages',()=>{
 const task={id:'failed-i18n',phase:'failed',locked:false,cancelRequested:false,rendered:false,saved:false,error:'Original asset is unavailable for export'};
 render(<ExportDialog task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe('导出所需的素材原件不可用');
 expect(screen.getByRole('alert').querySelector('p')?.textContent).toContain('替换素材');
 act(()=>setLocale('en'));
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe(task.error);
});
it("keeps cancellation locked through cleanup and reveals the artifact only on completed saved output",()=>{
 const cancel=vi.fn(),task={id:'job',phase:'rendering',locked:true,cancelRequested:false,rendered:false,saved:false,progress:{completed:2,total:10}};
 const view=render(<ExportDialog task={task} cancel={cancel}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('button',{name:'继续编辑'})).toBeTruthy();expect(screen.queryByRole('link')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'取消导出'}));expect(cancel).toHaveBeenCalledOnce();
 view.rerender(<ExportDialog task={{...task,phase:'cancelling',cancelRequested:true}} cancel={cancel}/>);expect(screen.getByRole('button',{name:'等待清理完成…'}).hasAttribute('disabled')).toBe(true);
 view.rerender(<ExportDialog task={{...task,phase:'completed',locked:false,rendered:true,saved:true}} cancel={cancel}/>);expect(screen.getByRole('link',{name:'下载导出文件'}).getAttribute('href')).toBe('/artifact');
 fireEvent.click(screen.getAllByRole('button',{name:'关闭'})[0]);expect(screen.queryByRole('dialog')).toBeNull();
});

it("remembers a dismissed terminal result across remounts but permits reopening and new jobs",()=>{
 let dismissed:string|null=null;
 const dismissal={read:()=>dismissed,write:(id:string|null)=>{dismissed=id;}};
 const task={id:'completed-a',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true};
 const first=render(<ExportDialog dismissal={dismissal} task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getAllByRole('button',{name:'关闭'})[0]);first.unmount();
 const next=render(<ExportDialog dismissal={dismissal} task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});expect(screen.queryByRole('dialog')).toBeNull();
 next.rerender(<ExportDialog dismissal={dismissal} task={task} cancel={()=>{}} reopenKey={1}/>);expect(screen.getByRole('dialog')).toBeTruthy();
 fireEvent.click(screen.getAllByRole('button',{name:'关闭'})[0]);
 next.rerender(<ExportDialog dismissal={dismissal} task={{...task,id:'completed-b'}} cancel={()=>{}} reopenKey={1}/>);expect(screen.getByRole('dialog')).toBeTruthy();
});

it('retains the result dialog until a local file save acknowledges success or failure',async()=>{
 let reject!:(cause:Error)=>void;const save=vi.fn(()=>new Promise<void>((_,no)=>{reject=no;}));
 const task={id:'saving-copy',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true};
 vi.spyOn(exportFiles,'supportsExportFilePicker').mockReturnValue(true);
 vi.spyOn(exportFiles,'chooseExportFile').mockResolvedValue({name:'output.mp4',write:save});
 render(<ExportDialog task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'选择位置并保存'}));
 await waitFor(()=>expect(save).toHaveBeenCalledOnce());
 expect(screen.getByRole('button',{name:'关闭'}).hasAttribute('disabled')).toBe(true);fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});expect(screen.getByRole('dialog')).toBeTruthy();
 await act(async()=>reject(new Error('Disk full')));await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Disk full'));
 expect(screen.getByRole('link',{name:'下载导出文件'}).getAttribute('href')).toBe('/artifact');
 expect(screen.getAllByRole('button',{name:'关闭'})[0].hasAttribute('disabled')).toBe(false);
});

it('retains an automatically delivered export while its preselected destination is still writing',async()=>{
 let finish!:()=>void;const save=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),setOpen=vi.fn();
 vi.spyOn(exportFiles,'supportsExportFilePicker').mockReturnValue(true);
 vi.spyOn(exportFiles,'chooseExportFile').mockResolvedValue({name:'automatic.mp4',write:save});
 const start=vi.fn(async()=>accepted('automatic-delivery')),cancel=vi.fn();
 const previous={...accepted('previous'),phase:'completed',locked:false,rendered:true,saved:true};
 const panel=(task:StudioExport)=><ExportPanel open setOpen={setOpen} fileName="project"
  configuration={{format:'mp4',settings:{width:800,height:450,fps:30,duration:1},time:0,plan:async request=>({request,frameCount:30,encodedDuration:1,targetBitrate:null,estimatedBytes:null}),start}}
  result={{...exportResult,task,cancel,artifactUrl:id=>`/artifact/${id}`}}/>;
 const ui=render(panel(previous),{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'导出设置'}));
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));await screen.findByRole('heading',{name:'正在导出'});
 expect(screen.queryByRole('link',{name:'下载导出文件'})).toBeNull();expect(save).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'取消导出'}));expect(cancel).toHaveBeenCalledWith('automatic-delivery');
 ui.rerender(panel({id:'automatic-delivery',phase:'completed',locked:false,cancelRequested:false,rendered:true,saved:true}));
 await waitFor(()=>expect(save).toHaveBeenCalledExactlyOnceWith('/artifact/automatic-delivery',expect.any(AbortSignal)));setOpen.mockClear();
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});expect(setOpen).not.toHaveBeenCalled();
 expect(screen.getByRole('button',{name:'关闭'}).hasAttribute('disabled')).toBe(true);
 await act(async()=>finish());await screen.findByText('automatic.mp4');
 fireEvent.click(screen.getAllByRole('button',{name:'关闭'})[0]);expect(setOpen).toHaveBeenLastCalledWith(false);
});

it('retains the frame monitor before the first frame and displays encoded progress with derived time',()=>{
 const task={id:'monitor',phase:'rendering',locked:true,cancelRequested:false,rendered:false,saved:false,progress:{completed:5,total:10},request:{format:'mp4',width:800,height:450,fps:10,start:0,duration:1}};
 const view=render(<ExportDialog task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('region',{name:'编码前帧预览'}).textContent).toContain('等待帧预览');expect(screen.getByText('50%')).toBeTruthy();
 expect(screen.getByText('05 / 10')).toBeTruthy();expect(screen.getByText('0.500 秒')).toBeTruthy();
 view.rerender(<ExportDialog task={{...task,preview:{base64:'iVBORw0KGgo='}}} cancel={()=>{}}/>);
 expect(screen.queryByText('等待帧预览')).toBeNull();expect(screen.getByRole('img',{name:'导出中的实际画面'}).getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
 expect(screen.getByText('05 / 10')).toBeTruthy();expect(screen.getByText('0.500 秒')).toBeTruthy();
});

it('uses Escape to cancel the active jog before allowing the export panel to close', async () => {
 const task={id:'jog-dismiss',phase:'cancelled',locked:false,cancelRequested:false,rendered:false,saved:false};
 render(<ExportDialog task={task} cancel={()=>{}}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'再次导出'}));
 const wheel=screen.getByRole('spinbutton',{name:'预览微调转轮'});
 const pointer=(type:string,x:number)=>{
  const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:100});
  Object.defineProperties(event,{pointerId:{value:1},pointerType:{value:'touch'}});fireEvent(wheel,event);
 };
 pointer('pointerdown',100);pointer('pointermove',112);
 expect(Number(wheel.getAttribute('aria-valuenow'))).toBeCloseTo(.2);
 fireEvent.keyDown(wheel,{key:'Escape'});
 expect(screen.getByRole('dialog').getAttribute('data-state')).toBe('open');
 expect(wheel.getAttribute('aria-valuenow')).toBe('0');
 fireEvent.keyDown(wheel,{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});

it('keeps host-owned rendering in its action view across dismissal and remount, while ordinary CLI renders retain their result view', async()=>{
 const task={id:'owned-render',owner:'managed:job-a',phase:'rendering',locked:true,cancelRequested:false,rendered:false,saved:false};
 const cancel=vi.fn(),send=vi.fn(()=>new Promise<void>(()=>{}));
 function Managed({current}:{current:typeof task|undefined}){
  const [open,setOpen]=useState(true);
  return <><button onClick={()=>setOpen(true)}>查看任务</button><ExportPanel open={open} setOpen={setOpen} fileName="project"
   presentExport={value=>!value.owner?.startsWith('managed:')}
   configuration={{format:'mp4',settings:{width:800,height:450,fps:30,duration:1},time:0,plan:async request=>({request,frameCount:30,encodedDuration:1,targetBitrate:null,estimatedBytes:null}),start:async()=>accepted('file'),actions:context=><button onClick={()=>void context.run(send)}>外部任务</button>}}
   result={{...exportResult,task:current,cancel}}/></>;
 }
 const view=render(<Managed current={undefined}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'外部任务'}));await waitFor(()=>expect(send).toHaveBeenCalledOnce());
 view.rerender(<Managed current={task}/>);
 expect(screen.getByRole('button',{name:'外部任务'})).toBeTruthy();expect(screen.queryByRole('button',{name:'取消导出'})).toBeNull();
 expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(true);
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(cancel).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'查看任务'}));
 expect(screen.getByRole('button',{name:'外部任务'})).toBeTruthy();expect(screen.getByRole('button',{name:'开始导出'}).hasAttribute('disabled')).toBe(true);
 view.unmount();
 const reopened=render(<Managed current={task}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('button',{name:'外部任务'})).toBeTruthy();expect(screen.queryByRole('button',{name:'取消导出'})).toBeNull();
 reopened.rerender(<Managed current={{...task,owner:'cli-normal'}}/>);
 expect(screen.getByRole('button',{name:'取消导出'})).toBeTruthy();expect(screen.queryByRole('button',{name:'外部任务'})).toBeNull();
});
