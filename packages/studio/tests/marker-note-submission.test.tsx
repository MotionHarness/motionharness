// @vitest-environment jsdom
import {StrictMode} from 'react';
import {act,cleanup,fireEvent,render,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useMarkerNotes} from '../src/studio/useMarkerNotes.js';
import {captureMarkerAttachment,type MarkerAttachmentDraft} from '../src/studio/marker-attachments.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
import {CanvasMarkers} from '../src/components/canvas/CanvasMarkers.js';
import {TimeMarkerLane} from '../src/components/timeline/TimeMarkerLane.js';
import {StudioThemeProvider} from '../src/lib/theme.js';

vi.mock('../src/studio/marker-attachments.js',async original=>({...await original<typeof import('../src/studio/marker-attachments.js')>(),captureMarkerAttachment:vi.fn()}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
const frameFile=new File(['image'],'frame.jpg',{type:'image/jpeg'});
const attachment:MarkerAttachmentDraft={file:new File(['file'],'reference.txt'),kind:'file'};
const state={buildId:'source',document:{revision:1,timeMarkers:{} as Record<string,unknown>,settings:{width:200,height:100,fps:30,duration:10}}};
const draft={time:1,number:1,color:'#169cff',x:50,y:40};
const marker={id:'note',label:'AI 标记',notes:'Make this bigger',timeSpace:'project' as const,start:1,number:1,color:draft.color,anchor:{x:50,y:40}};
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return {promise,resolve};}
function setup(){
 const frame=deferred<File|undefined>();vi.mocked(captureMarkerAttachment).mockReset().mockReturnValue(frame.promise);
 const command=vi.fn(async(_body:Record<string,unknown>)=>{}),capture=vi.fn();
 const hook=renderHook(({current,pending})=>useMarkerNotes({state:current,draft:pending,capture,command}),{initialProps:{current:state,pending:draft as typeof draft|undefined}});
 return {...hook,frame,command,capture};
}
it('starts capture while typing and returns a saving marker before capture or persistence finishes',async()=>{
 const f=setup(),commit=deferred<void>();f.command.mockImplementation(()=>commit.promise);
 await waitFor(()=>expect(captureMarkerAttachment).toHaveBeenCalledWith(f.capture,1,{x:50,y:40},expect.any(AbortSignal),draft.color));
 act(()=>f.result.current.submit(marker,[]));
 expect(f.result.current.markers[0]).toMatchObject(marker);expect(f.result.current.saves.get('note')?.phase).toBe('saving');
 f.rerender({current:state,pending:undefined});
 expect(captureMarkerAttachment).toHaveBeenCalledTimes(1);expect(f.command).not.toHaveBeenCalled();
 await act(async()=>f.frame.resolve(frameFile));
 expect(f.command).toHaveBeenCalledTimes(1);expect(f.command.mock.calls[0][0]).toMatchObject({expectedBuildId:'source',expectedRevision:1,markers:[{id:'note',notes:marker.notes,screenshot:{upload:0,name:frameFile.name}}],files:[frameFile]});
 expect(f.command.mock.calls[0][0]).not.toHaveProperty('markers.0.attachments');
 expect(f.command.mock.calls[0][0]).not.toHaveProperty('markers.0.number');
 expect(f.result.current.saves.get('note')?.phase).toBe('saving');
 await act(async()=>commit.resolve());expect(f.result.current.markers).toEqual([]);
});
it('retains failed notes and retries with the same identity and upload',async()=>{
 const f=setup();f.command.mockRejectedValueOnce(Error('Offline'));
 act(()=>f.result.current.submit(marker,[]));await act(async()=>f.frame.resolve(frameFile));
 expect(f.result.current.saves.get('note')).toMatchObject({phase:'error',error:'Offline'});
 await expect(f.result.current.flush()).rejects.toThrow('尚未保存');
 act(()=>f.result.current.saves.get('note')!.retry());
 await waitFor(()=>expect(f.result.current.markers).toEqual([]));
 expect(f.command).toHaveBeenCalledTimes(2);expect(f.command.mock.calls[1]).toEqual(f.command.mock.calls[0]);
});
it('keeps the point screenshot alongside six user attachments',async()=>{
 const f=setup(),files=Array.from({length:6},()=>attachment);
 act(()=>f.result.current.submit(marker,files));
 f.rerender({current:state,pending:undefined});
 expect(f.command).not.toHaveBeenCalled();
 await act(async()=>f.frame.resolve(frameFile));
 expect(f.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
  markers:[expect.objectContaining({screenshot:{upload:6,name:frameFile.name},attachments:files.map((file,upload)=>({upload,name:file.file.name}))})],
  files:[...files.map(file=>file.file),frameFile],
 }));
});
it('includes the colored region screenshot alongside references and recaptures after a capture failure',async()=>{
 const f=setup(),anchor={x:20,y:10,width:80,height:50},region={...marker,anchor};
 const capture=vi.mocked(captureMarkerAttachment);
 await waitFor(()=>expect(capture).toHaveBeenCalledOnce());
 capture.mockResolvedValueOnce(undefined);
 const references=Array.from({length:6},()=>attachment);
 act(()=>f.result.current.submit(region,references));
 await waitFor(()=>expect(f.result.current.saves.get('note')).toMatchObject({phase:'error'}));
 expect(f.command).not.toHaveBeenCalled();
 expect(capture).toHaveBeenLastCalledWith(f.capture,1,anchor,expect.any(AbortSignal),draft.color);
 const screenshot=new File(['image'],'marked-frame-1s.jpg',{type:'image/jpeg'});
 capture.mockResolvedValueOnce(screenshot);
 act(()=>f.result.current.saves.get('note')!.retry());
 await waitFor(()=>expect(f.command).toHaveBeenCalledOnce());
 expect(f.command.mock.calls[0][0]).toMatchObject({markers:[{id:'note',anchor,screenshot:{upload:6,name:screenshot.name},attachments:references.map((file,upload)=>({upload,name:file.file.name}))}]});
 expect(f.command.mock.calls[0][0].files).toEqual([...references.map(file=>file.file),screenshot]);
 expect(capture).toHaveBeenCalledTimes(3);
});
it('rejects an outdated picture and captures the new source on explicit retry',async()=>{
 const f=setup();act(()=>f.result.current.submit(marker,[]));
 f.rerender({current:{...state,buildId:'new-source'},pending:undefined});
 await act(async()=>f.frame.resolve(frameFile));expect(f.command).not.toHaveBeenCalled();
 expect(f.result.current.saves.get('note')?.phase).toBe('error');
 act(()=>f.result.current.saves.get('note')!.retry());
 await waitFor(()=>expect(f.command).toHaveBeenCalledOnce());
 expect(f.command.mock.calls[0][0]).toMatchObject({expectedBuildId:'new-source'});
});
it('queues consecutive notes and accepts annotation-only revision advances',async()=>{
 const f=setup(),commit=deferred<void>();f.command.mockImplementationOnce(()=>commit.promise);
 act(()=>{f.result.current.submit(marker,[]);f.result.current.submit({...marker,id:'second',number:2},[]);});
 await act(async()=>f.frame.resolve(frameFile));expect(f.command).toHaveBeenCalledTimes(1);
 f.rerender({current:{...state,document:{...state.document,revision:2,timeMarkers:{note:marker},markerSequence:1}},pending:undefined} as any);
 await act(async()=>commit.resolve());
 await waitFor(()=>expect(f.command).toHaveBeenCalledTimes(2));
 expect(f.command.mock.calls[1][0]).toMatchObject({expectedRevision:2,markers:[{id:'second'}]});
});
it('reconciles a lost receipt from polling without duplicating the marker',async()=>{
 const f=setup();f.command.mockRejectedValueOnce(Error('Lost receipt'));
 act(()=>f.result.current.submit(marker,[attachment]));await act(async()=>f.frame.resolve(frameFile));
 expect(f.result.current.saves.get('note')?.phase).toBe('error');
 f.rerender({current:{...state,document:{...state.document,revision:2,timeMarkers:{note:marker}}},pending:undefined});
 expect(f.result.current.markers).toEqual([]);expect(f.command).toHaveBeenCalledOnce();
});
it('skips abandoned work while loading capture in StrictMode and cancels the live draft on unmount',async()=>{
 const capture=vi.mocked(captureMarkerAttachment).mockReset().mockResolvedValue(undefined);
 const f=renderHook(()=>useMarkerNotes({state,draft,capture:vi.fn(),command:vi.fn()}),{wrapper:StrictMode});
 await waitFor(()=>expect(capture).toHaveBeenCalledOnce());
 const signal=capture.mock.calls[0][3]!;
 expect(signal.aborted).toBe(false);
 f.unmount();expect(signal.aborted).toBe(true);
});
it('shows saving and retry feedback on the original canvas and timeline markers',()=>{
 const retry=vi.fn(),select=vi.fn(),open=vi.fn();
 const service={active:false,locked:false,markers:[{...marker,stale:false,occurrences:[{start:1,end:1}]}],selected:[],showCanvas:true,showTimeline:true,
  pendingSaves:new Map([['note',{phase:'saving' as const,retry}]]),select,open,leave:vi.fn()} as unknown as AiMarkerServices;
 const draw=(value:AiMarkerServices)=><StudioThemeProvider><AiMarkerProvider value={value}>
  <CanvasMarkers document={state.document} time={1} viewport={{x:0,y:0,scale:1} as any}/>
  <TimeMarkerLane markers={service.markers} selected={[]} view={{width:400,pixelsPerSecond:100,scroll:0}} select={select} open={open}/>
 </AiMarkerProvider></StudioThemeProvider>;
 const ui=render(draw(service));
 expect(ui.container.querySelectorAll('[data-save-state="saving"]')).toHaveLength(2);
 for(const button of ui.container.querySelectorAll('[data-time-marker-id]')){expect(button.getAttribute('aria-busy')).toBe('true');fireEvent.click(button);}
 expect(select).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();expect(retry).not.toHaveBeenCalled();
 ui.rerender(draw({...service,pendingSaves:new Map([['note',{phase:'error',error:'Offline',retry}]])}));
 for(const button of ui.container.querySelectorAll('[data-time-marker-id]'))fireEvent.click(button);
 expect(retry).toHaveBeenCalledTimes(2);
});
