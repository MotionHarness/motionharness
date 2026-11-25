// @vitest-environment jsdom
import {useState,useSyncExternalStore} from 'react';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {PointNote} from '../src/components/agent/AgentInput.js';
import {MarkerQuickEdit} from '../src/components/markers/MarkerQuickEdit.js';
import {TimeMarkerLane} from '../src/components/timeline/TimeMarkerLane.js';
import {MarkerRangeProvider} from '../src/studio/marker-range.js';
import {createTimelineController} from '../src/studio/timeline.js';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {createStudioSession} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';

beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('matchMedia',()=>({matches:true}));
 vi.stubGlobal('CSS',{escape:(value:string)=>value});
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

function setup({duration=30,start=1,end,creating=false,width=900,pixelsPerSecond=100}:{duration?:number;start?:number;end?:number;creating?:boolean;width?:number;pixelsPerSecond?:number}={}){
 const schema=discoverComposition(defineComposition({id:'range',width:100,height:100,duration,fps:30,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
 let saved=createCompositionDocument(schema);
 if(!creating)saved=editCompositionMarkers(saved,schema,{operation:'upsert',markers:[{id:'note',start,...(end===undefined?{}:{end}),label:'Note',notes:'Original'}],expectedRevision:0});
 const timeline=createTimelineController({duration,fps:30,width,pixelsPerSecond,time:start});
 const source={read:()=>timeline.read().view,dispatch:(operation:Parameters<typeof timeline.dispatch>[0])=>{timeline.dispatch(operation);}};
 const command=vi.fn(async(_route:string,body:any)=>{saved=editCompositionMarkers(saved,schema,body);});
 const submit=vi.fn(async()=>{});
 function Fixture(){
  const [open,setOpen]=useState(true);
  const view=useSyncExternalStore(timeline.subscribe,source.read,source.read);
  const markers=listCompositionMarkers(saved,schema);
  return <StudioThemeProvider><MarkerRangeProvider timeline={source} project={draft=>listCompositionMarkers(editCompositionMarkers(saved,schema,{operation:'upsert',markers:[{id:draft.id,start:draft.start,end:draft.end??null}],expectedRevision:saved.revision}),schema)[0]}>
   <TimeMarkerLane markers={markers} selected={[]} view={view} timeline={source} resolveOverlaps select={()=>{}} open={()=>{}} draft={creating&&open?{time:start,number:1,color:'#169cff'}:undefined}/>
   {open&&(creating?<PointNote pending={{time:start,number:1,color:'#169cff'}} locked={false} submit={submit} onCancelPending={()=>setOpen(false)}/>:<MarkerQuickEdit marker={markers[0]} anchor={{id:'note',x:300,y:300}} types={{}} revision={saved.revision} locked={false} command={command} close={()=>setOpen(false)}/>) }
  </MarkerRangeProvider></StudioThemeProvider>;
 }
 const ui=render(<Fixture/>);
 return {...ui,timeline,command,submit,saved:()=>saved,range:()=>ui.getByRole('checkbox',{name:'范围'}),startInput:()=>ui.getByLabelText('AI 标记范围开始时间'),endInput:()=>ui.getByLabelText('AI 标记范围结束时间'),send:()=>fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'})};
}

it.each([false,true])('previews an unsaved range immediately for creating=%s and samples zoom only on enable',async creating=>{
 const f=setup({creating});
 expect(f.container.querySelector('.studio-marker-range')).toBeNull();fireEvent.click(f.range());
 expect((f.startInput() as HTMLInputElement).value).toBe('1');expect((f.endInput() as HTMLInputElement).value).toBe('4');
 expect(f.container.querySelector('.studio-marker-range')).not.toBeNull();expect(f.saved().timeMarkers?.note?.end).toBeUndefined();expect(f.command).not.toHaveBeenCalled();
 act(()=>f.timeline.dispatch({type:'zoom',pixelsPerSecond:200,anchorPixel:0}));expect((f.endInput() as HTMLInputElement).value).toBe('4');
 fireEvent.click(f.range());fireEvent.click(f.range());expect((f.endInput() as HTMLInputElement).value).toBe('2.5');
});

it('caps the automatic default at five seconds and permits a longer manually entered range',async()=>{
 const f=setup({pixelsPerSecond:10});fireEvent.click(f.range());expect((f.endInput() as HTMLInputElement).value).toBe('6');
 fireEvent.change(f.startInput(),{target:{value:'0.5'}});fireEvent.change(f.endInput(),{target:{value:'12'}});f.send();
 await waitFor(()=>expect(f.command).toHaveBeenCalledOnce());expect(f.saved().timeMarkers!.note).toMatchObject({start:.5,end:12});
});

it('keeps the chosen start and clamps a short-project default to the project end',()=>{
 const f=setup({duration:2,start:1.8});fireEvent.click(f.range());
 expect((f.startInput() as HTMLInputElement).value).toBe('1.8');expect((f.endInput() as HTMLInputElement).value).toBe('2');
 expect(f.container.querySelector('.studio-marker-range-end')).not.toBeNull();expect(f.saved().timeMarkers!.note.end).toBeUndefined();
});

it('uses the current project end after duration changes without changing visible geometry',()=>{
 const f=setup({duration:30,start:1.8,width:100,pixelsPerSecond:100});
 const lane=f.container.querySelector<HTMLElement>('[data-time-markers]')!;
 vi.spyOn(lane,'getBoundingClientRect').mockReturnValue({width:100} as DOMRect);
 const before=f.timeline.read().view;
 act(()=>f.timeline.dispatch({type:'configure',duration:2}));
 expect(f.timeline.read().view).toMatchObject({width:before.width,scroll:before.scroll,pixelsPerSecond:before.pixelsPerSecond});
 fireEvent.click(f.range());
 expect((f.endInput() as HTMLInputElement).value).toBe('2');
});

it('explains an empty forward range at the project end and leaves the checkbox unchecked',()=>{
 const f=setup({duration:2,start:2});fireEvent.click(f.range());
 expect(f.range().getAttribute('aria-checked')).toBe('false');expect(f.getByRole('alert').textContent).toContain('已到工程末尾');expect(f.queryByRole('spinbutton')).toBeNull();expect(f.command).not.toHaveBeenCalled();
});

it('reveals the full initial range near the visible right edge without shortening it',()=>{
 const f=setup({start:8.5});fireEvent.click(f.range());
 expect((f.endInput() as HTMLInputElement).value).toBe('11.5');const view=f.timeline.read().view;
 expect(view.scroll).toBeGreaterThan(0);expect(11.5*view.pixelsPerSecond-view.scroll).toBeLessThan(view.width);expect(8.5*view.pixelsPerSecond-view.scroll).toBeGreaterThanOrEqual(0);expect(f.command).not.toHaveBeenCalled();
});

it('extends a draft under a stationary pointer at the zoomed edge and stops scrolling on cancellation',()=>{
 vi.useFakeTimers();
 vi.stubGlobal('PointerEvent',class extends MouseEvent {pointerId=1;});
 const f=setup({creating:true,width:400});
 const lane=f.container.querySelector('[data-time-markers]')!;
 lane.getBoundingClientRect=()=>({left:0,width:400} as DOMRect);
 fireEvent.click(f.range());
 const end=f.endInput() as HTMLInputElement,originalEnd=Number(end.value);
 const handle=lane.querySelector('[data-marker-range-draft]')!;
 fireEvent.pointerDown(handle,{button:0,clientX:originalEnd*100});
 fireEvent.pointerMove(window,{clientX:398});
 act(()=>vi.advanceTimersByTime(64));
 const scroll=f.timeline.read().view.scroll;
 expect(scroll).toBeGreaterThan(0);
 expect(Number(end.value)).toBeCloseTo((scroll+398)/100,10);
 fireEvent.keyDown(window,{key:'Escape'});
 act(()=>vi.advanceTimersByTime(64));
 expect(f.timeline.read().view.scroll).toBe(scroll);
 expect(Number(end.value)).toBe(originalEnd);
 expect(f.submit).not.toHaveBeenCalled();
});

it('rejects empty, reversed and out-of-project input without saving and can retry corrected input',async()=>{
 const f=setup();fireEvent.click(f.range());
 for(const end of ['', '.5', '31']){fireEvent.change(f.endInput(),{target:{value:end}});f.send();expect(f.command).not.toHaveBeenCalled();expect(f.getByRole('alert').textContent).toContain('起止时间');}
 fireEvent.change(f.endInput(),{target:{value:'2'}});f.send();await waitFor(()=>expect(f.command).toHaveBeenCalledOnce());expect(f.saved().timeMarkers!.note.end).toBe(2);
});

it('discards the preview on Escape and restores the original custom range',()=>{
 const f=setup({end:12});fireEvent.change(f.startInput(),{target:{value:'2'}});fireEvent.change(f.endInput(),{target:{value:'4'}});
 fireEvent.keyDown(f.startInput(),{key:'Escape'});expect(f.queryByRole('textbox')).toBeNull();expect(f.command).not.toHaveBeenCalled();expect(f.saved().timeMarkers!.note).toMatchObject({start:1,end:12});
 const band=f.container.querySelector('.studio-marker-range')!.parentElement!;expect(band.style.left).toBe('100px');expect(band.style.width).toBe('800px');
});

it('shows concise seconds while preserving exact stored timing when fields are only focused',async()=>{
 const f=setup({start:1.123456789,end:12.987654321});
 expect((f.startInput() as HTMLInputElement).value).toBe('1.1235');expect((f.endInput() as HTMLInputElement).value).toBe('12.9877');
 fireEvent.focus(f.endInput());expect((f.endInput() as HTMLInputElement).value).toBe('12.9877');fireEvent.blur(f.endInput());
 f.send();await waitFor(()=>expect(f.queryByRole('textbox')).toBeNull());expect(f.command).not.toHaveBeenCalled();expect(f.saved().timeMarkers!.note).toMatchObject({start:1.123456789,end:12.987654321});
});

it('mounts the first Pro marker draft on the full timeline before any marker has been saved',async()=>{
 const schema=discoverComposition(defineComposition({id:'empty',width:100,height:100,duration:2,fps:30,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
 const document=createCompositionDocument(schema),session=createStudioSession(document,schema,'build',createPlaybackController({duration:2})),draft={time:.5,number:1,color:'#169cff'};
 function Fixture(){
  const markers=useTimeMarkers({draft,document,schema,session,selected:[],locked:false,label:'Note',pause:()=>{},seek:()=>{},error:()=>{},command:vi.fn()});
  return <StudioThemeProvider><MarkerRangeProvider timeline={{read:()=>session.read().timeline,dispatch:()=>{}}} project={()=>undefined}>
   {markers.renderProjectMarkers?.({width:400,pixelsPerSecond:200,scroll:0})}
   <PointNote pending={draft} locked={false} submit={vi.fn()} onCancelPending={()=>{}}/>
  </MarkerRangeProvider></StudioThemeProvider>;
 }
 const ui=render(<Fixture/>);await waitFor(()=>expect(ui.container.querySelector('[data-time-marker-draft]')).not.toBeNull());
 fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));expect(ui.container.querySelector('[data-time-marker-draft] .studio-marker-range')).not.toBeNull();expect(Object.keys(document.timeMarkers??{})).toHaveLength(0);
 ui.unmount();session.dispose();
});

it('restores a pending note range after another marker bubble is closed',()=>{
 const schema=discoverComposition(defineComposition({id:'switch',width:100,height:100,duration:8,fps:30,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
 const document=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'saved',start:1,label:'Saved'}],expectedRevision:0});
 const markers=listCompositionMarkers(document,schema),timeline=createTimelineController({duration:8,fps:30,width:800});
 function Fixture(){
  const [open,setOpen]=useState(false);
  return <StudioThemeProvider><MarkerRangeProvider timeline={{read:()=>timeline.read().view,dispatch:()=>{}}} project={draft=>({id:'saved',label:'Saved',timeSpace:'project',start:draft.start,end:draft.end,stale:false,occurrences:[{start:draft.start,end:draft.end??draft.start}]})}>
   <TimeMarkerLane markers={markers} selected={[]} view={timeline.read().view} select={()=>{}} open={()=>{}} draft={{time:0,number:2,color:'#169cff'}}/>
   <div data-new-note=""><PointNote pending={{time:0,number:2,color:'#169cff'}} locked={false} submit={vi.fn()} onCancelPending={()=>{}}/></div>
   <button onClick={()=>setOpen(true)}>Edit saved marker</button>
   {open&&<MarkerQuickEdit marker={markers[0]} anchor={{id:'saved',x:300,y:300}} types={{}} revision={document.revision} locked={false} command={vi.fn()} close={()=>setOpen(false)}/>}
  </MarkerRangeProvider></StudioThemeProvider>;
 }
 const ui=render(<Fixture/>),draft=ui.container.querySelector('[data-new-note]')!;
 fireEvent.change(draft.querySelector('textarea')!,{target:{value:'A pending request'}});
 fireEvent.click(draft.querySelector('[data-telemetry-id="markers.compose.range"]')!);expect(ui.container.querySelector('[data-time-marker-draft] .studio-marker-range')).not.toBeNull();
 fireEvent.click(ui.getByText('Edit saved marker'));const quick=ui.container.querySelector('[data-telemetry-id="markers.quick-edit"]')!;
 fireEvent.keyDown(quick.querySelector('textarea')!,{key:'Escape'});expect(ui.container.querySelector('[data-time-marker-draft] .studio-marker-range')).not.toBeNull();
});
