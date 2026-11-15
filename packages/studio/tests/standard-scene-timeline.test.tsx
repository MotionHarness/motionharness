// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {StandardState} from '@motionharness/core/standard-viewport';
import {useMemo,type ComponentProps} from 'react';
import {createStandardAudioLayout} from '../src/standard/audio-layout.js';
import {SceneTimeline as TimelineView} from '../src/standard/scene-timeline.js';
import {useStandardTimelineAudio} from '../src/standard/useTimelineAudio.js';
import {useStandardAudioEditor,type StandardAudioActions} from '../src/standard/useAudioEditor.js';
import {StandardAudioControls} from '../src/standard/AudioControls.js';
import {TimelineTransport} from '../src/components/timeline/TimelineTransport.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {createTimelineState} from '../src/studio/timeline.js';
import {StudioFeaturesProvider,studioFeatures,type StudioProduct} from '../src/studio/studio-product.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
const mocks=vi.hoisted(()=>({dispose:vi.fn(),duration:vi.fn(async()=>.5)}));
vi.mock('../src/standard/audio-data.js',()=>({createStandardAudioCache:()=>({duration:mocks.duration,dispose:mocks.dispose})}));
vi.mock('../src/standard/audio-waveform.js',()=>({StandardAudioWaveform:({index}:{index:number})=><canvas data-audio-waveform={index}/>}));
function SceneTimeline({audioTracks,editAudio,deleteAudio,cancelDelete,...props}:Omit<ComponentProps<typeof TimelineView>,'audio'|'editor'|'audioLayout'>&StandardAudioActions&{audioTracks:()=>Promise<readonly {src:string;start:number}[]>}){
 const audio=useStandardTimelineAudio(audioTracks,props.state.generation);
 const editor=useStandardAudioEditor({...props,editAudio,deleteAudio,cancelDelete});
 const audioLayout=useMemo(()=>createStandardAudioLayout(),[]);
 return <StudioThemeProvider persist={false}><div className="studio-transport"><TimelineTransport state={{duration:props.view.duration,time:0,playing:false}} timeline={props.view} fps={30} locked={props.locked} playback={()=>{}} operation={props.operation}
  audioControls={editor.hasAudio?<StandardAudioControls editor={editor} audio={audio} revision={props.state.document.revision} locked={props.locked}/>:undefined}/></div><TimelineView {...props} audioLayout={audioLayout} audio={audio} editor={editor}/></StudioThemeProvider>;
}
beforeEach(()=>{
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId=1;});
 vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));
 vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(100);
});
it('uses scaled screen coordinates and the final release position, without changing another use',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{});
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={editAudio}/>);
 await waitFor(()=>expect(ui.container.querySelector('[data-audio-clip="0"]')).toBeTruthy());
 const surface=ui.container.querySelector('.studio-standard-timeline-surface')! as HTMLElement;
 surface.getBoundingClientRect=()=>({left:20,width:100} as DOMRect); // 200 local pixels at scale(.5).
 const button=ui.container.querySelector('[data-audio-clip="0"] .studio-audio-clip-move')!;
 fireEvent.click(button);fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));
 fireEvent.pointerDown(button,{button:0,clientX:25});fireEvent.pointerMove(window,{clientX:50});
 fireEvent.pointerUp(window,{clientX:125});
 await waitFor(()=>expect(editAudio).toHaveBeenCalledExactlyOnceWith(0,{start:2},0));
 expect((state.document.audio[1] as {start:number}).start).toBe(1);
});
it('does not commit a drag round trip, and cancels an active gesture on Escape',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{});
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={editAudio}/>);
 await waitFor(()=>expect(ui.container.querySelector('[data-audio-clip="0"]')).toBeTruthy());
 const button=ui.container.querySelector('[data-audio-clip="0"] .studio-audio-clip-move')!;
 fireEvent.click(button);fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));
 fireEvent.pointerDown(button,{button:0,clientX:20});fireEvent.pointerMove(window,{clientX:40});fireEvent.pointerUp(window,{clientX:20});
 expect(editAudio).not.toHaveBeenCalled();
 fireEvent.pointerDown(button,{button:0,clientX:20});fireEvent.pointerMove(window,{clientX:40});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(window,{clientX:60});
 expect(editAudio).not.toHaveBeenCalled();
});
it('moves a sound vertically without writing audio parameters and cancels a vertical preview on Escape',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{});
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={editAudio}/>);
 const clip=await ui.findByRole('button',{name:'编辑音频0.wav'});
 fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));
 fireEvent.pointerDown(clip,{button:0,clientX:20,clientY:10});fireEvent.pointerMove(window,{clientX:20,clientY:56});fireEvent.pointerUp(window,{clientX:20,clientY:56});
 expect(ui.container.querySelector('[data-audio-clip="0"]')?.getAttribute('data-lane')).toBe('1');
 expect(editAudio).not.toHaveBeenCalled();
 fireEvent.pointerDown(clip,{button:0,clientX:20,clientY:56});fireEvent.pointerMove(window,{clientX:20,clientY:10});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(window,{clientX:20,clientY:10});
 expect(ui.container.querySelector('[data-audio-clip="0"]')?.getAttribute('data-lane')).toBe('1');expect(editAudio).not.toHaveBeenCalled();
});
it('retains the drag surface height until release so scrolling cannot change the final row',async()=>{
 const {state,tracks,view}=fixture(),ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={async()=>{}}/>);
 const clip=await ui.findByRole('button',{name:'编辑音频0.wav'});fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));
 fireEvent.pointerDown(clip,{button:0,clientX:20,clientY:10});fireEvent.pointerMove(window,{clientX:20,clientY:102});fireEvent.pointerUp(window,{clientX:20,clientY:102});
 const surface=ui.container.querySelector('.studio-standard-clips') as HTMLElement;
 expect(surface.style.height).toBe('138px');
 fireEvent.pointerDown(clip,{button:0,clientX:20,clientY:102});fireEvent.pointerMove(window,{clientX:20,clientY:56});
 expect(surface.style.height).toBe('138px');
 fireEvent.pointerUp(window,{clientX:20,clientY:56});
 expect(ui.container.querySelector('[data-audio-clip="0"]')?.getAttribute('data-lane')).toBe('1');expect(surface.style.height).toBe('92px');
});
it('preserves sub-frame precision when the inspector is blurred without an edit',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{});
 (await tracks())[0].start=1/30;
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={editAudio}/>);
 const clip=await ui.findByRole('button',{name:'编辑音频0.wav'});fireEvent.click(clip);
 fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));fireEvent.click(ui.getByRole('button',{name:'音频控制'}));
 const start=ui.getByLabelText('位置') as HTMLInputElement;
 expect(start.valueAsNumber).toBe(.0333);fireEvent.focus(start);fireEvent.blur(start);
 expect(editAudio).not.toHaveBeenCalled();
 fireEvent.change(start,{target:{value:'0.125'}});fireEvent.blur(start);
 expect(editAudio).toHaveBeenCalledExactlyOnceWith(0,{start:.125},0);
});
it('selects locked audio without moving or seeking, and opens a separate read-only panel from the transport',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{}),deleteAudio=vi.fn(async()=>{}),seek=vi.fn();
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={seek} operation={()=>{}} markers={null} editAudio={editAudio} deleteAudio={deleteAudio}/>);
 expect((ui.getByRole('button',{name:'音频控制'}) as HTMLButtonElement).disabled).toBe(true);
 expect((ui.getByRole('button',{name:'解锁全部音频'}) as HTMLButtonElement).disabled).toBe(false);
 const clip=await ui.findByRole('button',{name:'编辑音频0.wav'});
 fireEvent.pointerDown(clip,{button:0,clientX:20});fireEvent.pointerMove(window,{clientX:80});fireEvent.pointerUp(window,{clientX:80});fireEvent.click(clip);
 expect(editAudio).not.toHaveBeenCalled();expect(seek).not.toHaveBeenCalled();
 const toolbar=within(ui.container.querySelector('.studio-transport')! as HTMLElement);
 expect(toolbar.getByRole('button',{name:'解锁全部音频'}).getAttribute('aria-pressed')).toBe('true');
 expect(ui.queryByRole('dialog',{name:'音频控制'})).toBeNull();
 expect(ui.container.querySelector('.studio-standard-timeline [data-standard-audio-editor]')).toBeNull();
 expect((ui.container.querySelector('[data-audio-clip="0"] [data-edge="end"]') as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(toolbar.getByRole('button',{name:'音频控制'}));
 const panel=ui.getByRole('dialog',{name:'音频控制'});
 expect(ui.container.querySelector('.studio-standard-timeline')?.contains(panel)).toBe(false);
 expect(within(panel).getAllByRole('spinbutton')).toHaveLength(6);
 for(const input of within(panel).getAllByRole('spinbutton'))expect((input as HTMLInputElement).disabled).toBe(true);
 const remove=within(panel).getByRole('button',{name:'删除这次音频引用'});fireEvent.click(remove);
 expect(deleteAudio).not.toHaveBeenCalled();
});
it('unlocks every audio clip without a selection and keeps the shared lock independent of selection',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{});
 const props={state,audioTracks:tracks,view,locked:false,seek:()=>{},operation:()=>{},markers:null,editAudio};
 const ui=render(<SceneTimeline {...props}/>);
 fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));
 expect(ui.queryByRole('dialog',{name:'音频控制'})).toBeNull();
 await ui.findByRole('button',{name:'编辑音频0.wav'});
 for(const index of [0,1])expect((ui.container.querySelector(`[data-audio-clip="${index}"] [data-edge="end"]`) as HTMLButtonElement).disabled).toBe(false);
 fireEvent.click(ui.getByRole('button',{name:'编辑音频0.wav'}));
 fireEvent.click(ui.getByRole('button',{name:'编辑音频1.wav'}));
 expect(ui.getByRole('button',{name:'锁定全部音频'})).toBeTruthy();
 const next={...state,generation:'edited',document:{...state.document,revision:1,audio:(await tracks()).map((track,index)=>index?track:{...track,volume:-6})}};
 ui.rerender(<SceneTimeline {...props} state={next}/>);
 expect(ui.getByRole('button',{name:'锁定全部音频'})).toBeTruthy();
 fireEvent.pointerDown(ui.container.querySelector('.studio-standard-timeline-surface')!,{button:0,clientX:10});fireEvent.pointerUp(window,{clientX:10});
 expect((ui.getByRole('button',{name:'音频控制'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(ui.getByRole('button',{name:'锁定全部音频'}));
 for(const index of [0,1]){
  const clip=await ui.findByRole('button',{name:`编辑音频${index}.wav`});
  fireEvent.pointerDown(clip,{button:0,clientX:20});fireEvent.pointerMove(window,{clientX:80});fireEvent.pointerUp(window,{clientX:80});
  await waitFor(()=>expect((ui.container.querySelector(`[data-audio-clip="${index}"] [data-edge="end"]`) as HTMLButtonElement|null)?.disabled).toBe(true));
 }
 expect(editAudio).not.toHaveBeenCalled();
 fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));ui.unmount();
 const reopened=render(<SceneTimeline {...props} state={next}/>);
 expect(reopened.getByRole('button',{name:'解锁全部音频'})).toBeTruthy();
 expect((reopened.getByRole('button',{name:'音频控制'}) as HTMLButtonElement).disabled).toBe(true);
});
it('hides the audio controls when the project has no audio',()=>{
 const {state,view}=fixture();
 const ui=render(<SceneTimeline state={{...state,document:{...state.document,audio:[]}}} audioTracks={async()=>[]} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={async()=>{}}/>);
 expect(ui.queryByRole('button',{name:'音频控制'})).toBeNull();
 expect(ui.queryByRole('button',{name:'解锁全部音频'})).toBeNull();
});
it.each(['local','template'] as StudioProduct[])('offers the Agent hint and AI markers on the silent lane only with an Agent (%s)',async product=>{
 const {state,view}=fixture(),agent=studioFeatures(product).agent;
 const markers={add:vi.fn(async()=>{})} as unknown as AiMarkerServices;
 const ui=render(<StudioFeaturesProvider value={studioFeatures(product)}><AiMarkerProvider value={markers}><SceneTimeline state={{...state,document:{...state.document,audio:[]}}} audioTracks={async()=>[]} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={async()=>{}}/></AiMarkerProvider></StudioFeaturesProvider>);
 expect(ui.getByText('无音轨')).toBeTruthy();
 expect(ui.queryByText(/Agent/)!==null).toBe(agent);
 fireEvent.contextMenu(ui.container.querySelector('.studio-standard-timeline-surface')!,{clientX:40,clientY:10});
 expect(await ui.findByRole('menuitem',{name:'整理音频'})).toBeTruthy();
 expect(ui.queryByRole('menuitem',{name:'在此处添加 AI 标记'})!==null).toBe(agent);
});
it('explains the shared audio controls before selection and dismisses the tooltip when opening the panel',async()=>{
 const user=userEvent.setup(),{state,tracks,view}=fixture();
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={async()=>{}}/>);
 const group=ui.getByRole('group',{name:'音频控制'}),button=ui.getByRole('button',{name:'音频控制'});
 await user.hover(group);
 const tooltip=await ui.findByRole('tooltip');
 expect(tooltip.textContent).toContain('锁头统一锁定或解锁所有音频。');
 expect(tooltip.textContent).toContain('选中音频后，点击右侧调整时间、音量等参数。');
 expect((button as HTMLButtonElement).disabled).toBe(true);
 expect(ui.queryByRole('dialog',{name:'音频控制'})).toBeNull();
 await user.unhover(group);await waitFor(()=>expect(ui.queryByRole('tooltip')).toBeNull());
 await user.click(await ui.findByRole('button',{name:'编辑音频0.wav'}));
 await user.hover(button);await ui.findByRole('tooltip');
 await user.click(button);await ui.findByRole('dialog',{name:'音频控制'});
 await waitFor(()=>expect(ui.queryByRole('tooltip')).toBeNull());
 expect(ui.getByRole('button',{name:'解锁全部音频'}).getAttribute('aria-pressed')).toBe('true');
 await user.click(within(ui.getByRole('dialog',{name:'音频控制'})).getByRole('button',{name:'关闭'}));
 await user.hover(button);await ui.findByRole('tooltip');
});
it('saves panel parameters and deletes only after unlocking, while blocking duplicate writes',async()=>{
 const {state,tracks,view}=fixture();let finish!:()=>void;
 const editAudio=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),deleteAudio=vi.fn(async()=>{});
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={editAudio} deleteAudio={deleteAudio}/>);
 fireEvent.click(await ui.findByRole('button',{name:'编辑音频0.wav'}));fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));fireEvent.click(ui.getByRole('button',{name:'音频控制'}));
 const volume=ui.getByRole('spinbutton',{name:'音量'});
 fireEvent.change(volume,{target:{value:'-5'}});fireEvent.blur(volume);
 expect(editAudio).toHaveBeenCalledExactlyOnceWith(0,{volume:-5},0);
 expect((ui.getByRole('button',{name:'锁定全部音频'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(ui.getByRole('button',{name:'删除这次音频引用'}));expect(deleteAudio).not.toHaveBeenCalled();
 await act(async()=>{finish();});
 fireEvent.click(ui.getByRole('button',{name:'删除这次音频引用'}));
 expect(deleteAudio).toHaveBeenCalledExactlyOnceWith(0,0);
});
it('cancels an active drag when the audio is relocked',async()=>{
 const {state,tracks,view}=fixture(),editAudio=vi.fn(async()=>{});
 const ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null} editAudio={editAudio}/>);
 const clip=await ui.findByRole('button',{name:'编辑音频0.wav'});
 fireEvent.click(clip);fireEvent.click(ui.getByRole('button',{name:'解锁全部音频'}));
 fireEvent.pointerDown(clip,{button:0,clientX:20});fireEvent.pointerMove(window,{clientX:80});
 fireEvent.click(ui.getByRole('button',{name:'锁定全部音频'}));fireEvent.pointerUp(window,{clientX:100});
 expect(editAudio).not.toHaveBeenCalled();
 expect((ui.container.querySelector('[data-audio-clip="0"] [data-edge="end"]') as HTMLButtonElement).disabled).toBe(true);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each([false,true])('clears a reordered selection while preserving the shared unlock (reference IDs: %s)',identified=>{
 const {state}=fixture();
 const audio=[{src:'hit.wav',start:0,...(identified?{referenceId:'first'}:{})},{src:'hit.wav',start:2,...(identified?{referenceId:'second'}:{})}];
 const initial={...state,document:{...state.document,audio}};
 const hook=renderHook(({current})=>useStandardAudioEditor({state:current,locked:false,editAudio:async()=>{}}),{initialProps:{current:initial}});
 act(()=>hook.result.current.select(0));act(()=>hook.result.current.toggleLock());
 expect(hook.result.current.audioLocked).toBe(false);
 const edited=[{...audio[0],start:.5},audio[1]];
 hook.rerender({current:{...initial,document:{...initial.document,revision:1,audio:edited}}});
 expect(hook.result.current.audioLocked).toBe(false);
 hook.rerender({current:{...initial,document:{...initial.document,revision:2,audio:[edited[1],edited[0]]}}});
 expect(hook.result.current.selected).toBeUndefined();
 expect(hook.result.current.audioLocked).toBe(false);
});
function fixture(simultaneous=false){
 const audio=Array.from({length:20},(_,index)=>({src:`${index}.wav`,start:simultaneous?0:index}));
 const state={generation:'test',document:{revision:0,settings:{duration:30},audio}} as unknown as StandardState;
 const tracks=async()=>audio,view=createTimelineState({duration:30,fps:30,width:200,pixelsPerSecond:100});
 return {state,tracks,view};
}
it('mounts only horizontally visible clips after resolving real durations and packing a row',async()=>{
 const {state,tracks,view}=fixture(),ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null}/>);
 await waitFor(()=>expect(ui.container.querySelector('.studio-standard-clips')?.getAttribute('data-audio-lanes')).toBe('1'));
 expect(ui.container.querySelectorAll('[data-audio-clip]')).toHaveLength(2);
 expect(ui.container.querySelector('[data-audio-clip="0"]')?.getAttribute('title')).toContain('0.00–0.50');
 ui.unmount();expect(mocks.dispose).toHaveBeenCalled();
});
it('mounts overlapping rows on demand while preserving the complete scroll height',async()=>{
 const {state,tracks,view}=fixture(true),ui=render(<SceneTimeline state={state} audioTracks={tracks} view={view} locked={false} seek={()=>{}} operation={()=>{}} markers={null}/>);
 await waitFor(()=>expect(ui.container.querySelector('.studio-standard-clips')?.getAttribute('data-audio-lanes')).toBe('20'));
 expect(ui.container.querySelectorAll('[data-audio-clip]').length).toBeLessThan(8);
 const panel=ui.container.querySelector('.studio-standard-timeline')!;Object.defineProperty(panel,'scrollTop',{value:496,writable:true});fireEvent.scroll(panel);
 await waitFor(()=>expect(ui.container.querySelector('[data-audio-clip="0"]')).toBeNull());
 expect(ui.container.querySelector('[data-audio-clip="10"]')).toBeTruthy();
 expect((ui.container.querySelector('.studio-standard-clips') as HTMLElement).style.height).toBe('920px');
});
