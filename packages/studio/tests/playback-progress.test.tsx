// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {TimeMarkerLane} from '../src/components/timeline/TimeMarkerLane.js';
import {PlaybackProgress} from '../src/components/timeline/PlaybackProgress.js';
import {TimelineTransport} from '../src/components/timeline/TimelineTransport.js';
import {applyPlaybackOperation,createPlaybackState,type PlaybackOperation} from '../src/studio/playback.js';
import {createTimelineState} from '../src/studio/timeline.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});vi.stubGlobal('PointerEvent',MouseEvent);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('shares play, pause, time entry and keyboard seeking through one clock',()=>{
 function Player(){
  const [state,setState]=useState(()=>createPlaybackState({duration:4}));
  const playback=(operation:PlaybackOperation)=>setState(current=>applyPlaybackOperation(current,operation));
  return <><TimelineTransport state={state} fps={30} timeline={createTimelineState({duration:4,fps:30,width:400})} locked={false} playback={playback} operation={()=>{}}/>
   <PlaybackProgress state={state} fps={30} locked={false} playback={playback}/></>;
 }
 render(<Player/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'播放时间线'}));
 expect(screen.getByRole('button',{name:'暂停播放'})).toBeTruthy();
 const slider=screen.getByRole('slider',{name:'播放位置'});
 fireEvent.keyDown(slider,{key:'End'});
 expect(slider.getAttribute('aria-valuenow')).toBe('4');
 expect((screen.getByRole('spinbutton',{name:'Time (seconds)'}) as HTMLInputElement).value).toBe('4');
 expect(screen.getByRole('button',{name:'播放时间线'})).toBeTruthy();
 fireEvent.keyDown(slider,{key:'Home'});
 fireEvent.keyDown(slider,{key:'ArrowRight'});
 expect(Number(slider.getAttribute('aria-valuenow'))).toBeCloseTo(1/30);
});

it('reflects external playback advances and prevents seeking while locked',()=>{
 const playback=vi.fn(),props={state:createPlaybackState({duration:4,time:1}),fps:30,locked:false,playback};
 const view=render(<PlaybackProgress {...props}/>,{wrapper:StudioThemeProvider});
 const slider=screen.getByRole('slider',{name:'播放位置'});
 expect(slider.getAttribute('aria-valuenow')).toBe('1');
 view.rerender(<PlaybackProgress {...props} state={createPlaybackState({duration:4,time:2.5})} locked/>);
 expect(slider.getAttribute('aria-valuenow')).toBe('2.5');
 fireEvent.keyDown(slider,{key:'End'});
 expect(playback).not.toHaveBeenCalled();
});

it('keeps marker clicks separate from progress seeking and lets users choose overlapping requests',()=>{
 const playback=vi.fn(),select=vi.fn(),open=vi.fn();
 const markers=['first','second'].map(id=>({id,label:id,timeSpace:'project',start:1,origin:'user',occurrences:[{start:1,end:1}]})) as any;
 const ui=render(<PlaybackProgress state={createPlaybackState({duration:4})} fps={30} locked={false} playback={playback}
  renderMarkers={view=><TimeMarkerLane markers={markers} view={view} selected={[]} select={select} open={open} resolveOverlaps/>}/>,{wrapper:StudioThemeProvider});
 const surface=ui.container.querySelector('.studio-playback-surface') as HTMLElement,lane=ui.container.querySelector('[data-time-markers]') as HTMLElement;
 // Geometry deliberately includes a CSS scale: rendered 200 px represents 400 logical px.
 vi.spyOn(surface,'getBoundingClientRect').mockReturnValue(new DOMRect(20,0,200,30));
 vi.spyOn(lane,'getBoundingClientRect').mockReturnValue(new DOMRect(20,0,200,19));
 fireEvent.pointerDown(ui.getByRole('button',{name:'first · 1 s'}),{button:0,clientX:70,pointerId:1});
 fireEvent.click(ui.getByRole('button',{name:'first · 1 s'}),{clientX:70,detail:1});
 expect(ui.getByRole('menuitem',{name:/first · 1s/})).toBeTruthy();
 fireEvent.click(ui.getByRole('menuitem',{name:/second · 1s/}));
 expect(select).toHaveBeenCalledWith('second',1,false);expect(open).toHaveBeenCalledWith('second',expect.anything(),'pin');
 expect(playback).not.toHaveBeenCalled();
 const slider=ui.getByRole('slider',{name:'播放位置'});
 slider.setPointerCapture=vi.fn();slider.hasPointerCapture=()=>false;
 fireEvent.pointerDown(slider,{button:0,clientX:170,pointerId:2});
 expect(playback).toHaveBeenLastCalledWith({type:'seek',time:3});
 fireEvent.pointerUp(slider,{button:0,clientX:170,pointerId:2});
});

it('offers every coincident marker to the keyboard without opening the pointer chooser',()=>{
 const select=vi.fn(),open=vi.fn(),markers=['first','second'].map(id=>({id,label:id,timeSpace:'project',start:1,origin:'user',occurrences:[{start:1,end:1}]})) as any;
 const ui=render(<PlaybackProgress state={createPlaybackState({duration:4})} fps={30} locked={false} playback={vi.fn()}
  renderMarkers={view=><TimeMarkerLane markers={markers} view={view} selected={[]} select={select} open={open} resolveOverlaps/>}/>,{wrapper:StudioThemeProvider});
 fireEvent.keyDown(ui.getByRole('button',{name:'second · 1 s'}),{key:'Enter'});
 expect(select).toHaveBeenCalledWith('second',1,false);expect(ui.queryByRole('menu')).toBeNull();
});
