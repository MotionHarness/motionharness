// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {useMarkerAttachments} from '../src/studio/useMarkerAttachments.js';
import {prepareMarkerAttachment,type MarkerAttachmentDraft} from '../src/studio/marker-attachments.js';
import {PointNote,type AgentNote} from '../src/components/agent/AgentInput.js';
import {StudioThemeProvider} from '../src/lib/theme.js';

vi.mock('../src/studio/marker-attachments.js',async original=>({...await original<object>(),prepareMarkerAttachment:vi.fn()}));
const reference={$asset:'a'.repeat(64),kind:'file' as const,name:'reference.txt'};
const draft=(url?:string):MarkerAttachmentDraft=>({reference,...(url?{url}:{}),upload:{reference,base64:'YQ=='}});
beforeEach(()=>{
 vi.mocked(prepareMarkerAttachment).mockReset().mockImplementation(async file=>({...draft(),reference:{...reference,name:file.name}}));
 vi.stubGlobal('URL',class extends URL{static revokeObjectURL=vi.fn();});
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('matchMedia',()=>({matches:true}));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('releases partial previews when a later file fails, then retries the entire batch',async()=>{
 const first=new File(['a'],'first.png'),second=new File(['b'],'second.txt');
 vi.mocked(prepareMarkerAttachment).mockResolvedValueOnce(draft('blob:partial')).mockRejectedValueOnce(Error('Second read failed'));
 const {result,unmount}=renderHook(()=>useMarkerAttachments());
 await act(async()=>{expect(await result.current.add([first,second])).toBe(false);});
 expect(result.current.attachments).toHaveLength(0);expect(await result.current.settled()).toBe(false);
 expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:partial');
 await act(async()=>{expect(await result.current.retry()).toBe(true);});
 expect(vi.mocked(prepareMarkerAttachment).mock.calls.map(([file])=>file)).toEqual([first,second,first,second]);
 expect(result.current.attachments).toHaveLength(2);expect(result.current.error).toBe('');expect(await result.current.settled()).toBe(true);
 unmount();expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
});

it('serializes accepted batches before enforcing the six-reference limit',async()=>{
 let complete!:(value:MarkerAttachmentDraft)=>void;
 vi.mocked(prepareMarkerAttachment).mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
 const {result}=renderHook(()=>useMarkerAttachments({initial:Array.from({length:5},()=>draft())}));
 let first!:Promise<boolean>,second!:Promise<boolean>;
 act(()=>{first=result.current.add([new File(['a'],'sixth.txt')]);second=result.current.add([new File(['b'],'seventh.txt')]);});
 await waitFor(()=>expect(prepareMarkerAttachment).toHaveBeenCalledTimes(1));
 await act(async()=>{complete(draft());expect(await first).toBe(true);expect(await second).toBe(false);});
 expect(result.current.attachments).toHaveLength(6);expect(prepareMarkerAttachment).toHaveBeenCalledTimes(1);
 expect(result.current.hasFailed).toBe(true);expect(result.current.preparing).toBe(false);
});

it.each(['reset','unmount'])('releases a late preview after %s without reviving the abandoned batch',async operation=>{
 let complete!:(value:MarkerAttachmentDraft)=>void;
 vi.mocked(prepareMarkerAttachment).mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
 const {result,unmount}=renderHook(()=>useMarkerAttachments());
 let pending!:Promise<boolean>;
 act(()=>{pending=result.current.add([new File(['a'],'old.png')]);});
 await waitFor(()=>expect(prepareMarkerAttachment).toHaveBeenCalledOnce());
 act(()=>{if(operation==='reset')result.current.reset();else unmount();});
 await act(async()=>{complete(draft('blob:late'));expect(await pending).toBe(false);});
 expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:late');
 if(operation==='reset'){
  expect(result.current.attachments).toHaveLength(0);expect(result.current.preparing).toBe(false);expect(result.current.hasFailed).toBe(false);
  await act(async()=>{await result.current.add([new File(['b'],'current.txt')]);});
  expect(result.current.attachments.map(item=>item.reference.name)).toEqual(['current.txt']);
 }
});

it.each(['retry','cancel'])('preserves failed ordinary-note references until explicit %s, including after a later success',async resolution=>{
 const failed=new File(['a'],'failed.txt'),good=new File(['b'],'good.txt'),submit=vi.fn(async(_note:AgentNote)=>{});
 vi.mocked(prepareMarkerAttachment).mockRejectedValueOnce(Error('First read failed'));
 const ui=render(<StudioThemeProvider><PointNote pending={{time:1,number:1,color:'#169cff',x:20,y:30}} locked={false} onCancelPending={()=>{}} submit={submit}/></StudioThemeProvider>);
 const field=ui.getByRole('textbox');fireEvent.change(field,{target:{value:'Use both references'}});
 fireEvent.paste(field,{clipboardData:{files:[failed]}});await ui.findByRole('alert');
 fireEvent.paste(field,{clipboardData:{files:[good]}});await ui.findByText('good.txt');
 expect(ui.getByRole('alert').textContent).toContain('First read');
 fireEvent.keyDown(field,{key:'Enter'});expect(submit).not.toHaveBeenCalled();
 if(resolution==='retry')fireEvent.click(ui.getByRole('button',{name:'重试'}));else fireEvent.click(ui.getByRole('button',{name:'取消添加'}));
 await waitFor(()=>expect(ui.queryByRole('alert')).toBeNull());
 fireEvent.keyDown(field,{key:'Enter'});await waitFor(()=>expect(submit).toHaveBeenCalledOnce());
 expect(submit.mock.calls[0]?.[0]).toMatchObject({notes:'Use both references',attachments:expect.any(Array)});
 expect(submit.mock.calls[0][0].attachments).toHaveLength(resolution==='retry'?2:1);
});
