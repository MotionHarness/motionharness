// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {compositionTimeRanges,createCompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {ProAudioTimeline} from '../src/components/timeline/ProAudioTimeline.js';
import {createProAudioLayout} from '../src/studio/pro-audio-layout.js';

const intervals=vi.hoisted(()=>new Map<string,{start:number;end:number}[]>());
vi.mock('../src/studio/audio-waveform-cache.js',()=>({audioWaveformCache:()=>({ranges:({instanceId}:{instanceId:string})=>({
 read:()=>({status:'ready',intervals:intervals.get(instanceId)??[{start:0,end:2}]}),subscribe:()=>()=>{},
})})}));
afterEach(()=>intervals.clear());
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('mounts individual visible lanes within a large group, retains scroll extent and folds without editing',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));
 vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 const sound=defineAudioComponent({id:'lane-sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'hit.wav'}});
 const root=defineComponent({id:'lane-root',parameters:{sound:field.component({label:'Sound',component:sound})},component:()=>null});
 const composition=defineComposition({id:'lanes',component:root,width:100,height:100,fps:30,duration:4}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const owner=document.instances[document.rootInstanceId],original=document.instances[(owner.values.sound as {$instance:string}).$instance];
 owner.sounds=Array.from({length:99},(_,index)=>{const id=`extra-${index}`;document.instances[id]=structuredClone(original);return {$instance:id};});
 const before=structuredClone(document),commit=vi.fn(),renderAudio=vi.fn((_id:string)=>null),handlers=()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),geometry={width:400,scroll:0,pixelsPerSecond:100};
 let scroll=0;
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const top=this.hasAttribute('data-pro-audio')?-scroll:0,height=this.hasAttribute('data-pro-audio')?4769:200;
  return {top,bottom:top+height,height,left:0,right:400,width:400,x:0,y:top,toJSON(){}};
 });
 const ui=render(<div data-scroll-host="" style={{overflowY:'auto',height:200}}><ProAudioTimeline {...{document,schema,composition,geometry,handlers,commit,renderAudio}} resources={{} as CompositionResources} grid={100} ranges={compositionTimeRanges(document,schema)} dragging={false} locked={false} time={0} selected={[]} renderDetails={()=>null}/></div>);
 await waitFor(()=>expect(ui.container.querySelectorAll('.studio-pro-audio-row').length).toBeLessThan(8));
 expect(ui.container.querySelectorAll('[data-audio-clip-id]').length).toBeGreaterThan(0);
 expect(new Set(renderAudio.mock.calls.map(call=>call[0])).size).toBeLessThan(8);
 expect((ui.container.querySelector('.studio-pro-audio-lanes') as HTMLElement).style.height).toBe('4700px');
 scroll=2400;fireEvent.scroll(ui.container.querySelector('[data-scroll-host]')!);
 await waitFor(()=>expect(ui.container.querySelector('[data-audio-lane="0"]')).toBeNull());
 expect(ui.container.querySelector('[data-audio-lane="50"]')).toBeTruthy();
 expect(ui.container.querySelectorAll('.studio-pro-audio-row').length).toBeLessThan(12);
 fireEvent.click(ui.container.querySelector('[data-audio-owner]>button')!);
 expect(ui.container.querySelectorAll('.studio-pro-audio-row')).toHaveLength(0);
 expect(document).toEqual(before);expect(commit).not.toHaveBeenCalled();
});

it('keeps the remaining clips on their rows after a sound is deleted',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));
 vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:4000,width:4000,x:0,y:0,toJSON(){}}));
 const sound=defineAudioComponent({id:'kept-sound',asset:{$asset:'b'.repeat(64),kind:'audio',name:'cue.wav'}});
 const root=defineComponent({id:'kept-root',parameters:{sound:field.component({label:'Sound',component:sound})},component:()=>null});
 const composition=defineComposition({id:'kept',component:root,width:100,height:100,fps:30,duration:30}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const owner=document.instances[document.rootInstanceId],declared=(owner.values.sound as {$instance:string}).$instance,original=document.instances[declared];
 intervals.set(declared,[]);
 const clips={musicA:[0,10],voice1:[1,4],hit:[2,2.5],musicB:[10,20],voice2:[11,14],whoosh:[12,12.5],musicC:[20,30],voice3:[21,24]} as const;
 owner.sounds=Object.entries(clips).map(([id,[start,end]])=>{
  document.instances[id]={...structuredClone(original),timing:{start,duration:end-start}};intervals.set(id,[{start,end}]);return {$instance:id};
 });
 const props={schema,composition,geometry:{width:4000,scroll:0,pixelsPerSecond:100},handlers:()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),resources:{} as CompositionResources,grid:100,dragging:false,locked:false,time:0,selected:[],renderDetails:()=>null};
 const rowsOf=(container:HTMLElement)=>Object.fromEntries([...container.querySelectorAll<HTMLElement>('[data-audio-clip-id]')].map(clip=>[clip.dataset.audioClipId!,clip.closest<HTMLElement>('[data-audio-lane]')!.dataset.audioLane]));
 const audioLayout=createProAudioLayout();
 const ui=render(<ProAudioTimeline {...props} audioLayout={audioLayout} document={document} ranges={compositionTimeRanges(document,schema)}/>);
 await waitFor(()=>expect(ui.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(8));
 const before=rowsOf(ui.container);
 const next=structuredClone(document);next.revision++;
 next.instances[next.rootInstanceId].sounds=next.instances[next.rootInstanceId].sounds!.filter(ref=>ref.$instance!=='musicA');delete next.instances.musicA;
 ui.rerender(<ProAudioTimeline {...props} audioLayout={audioLayout} document={next} ranges={compositionTimeRanges(next,schema)}/>);
 await waitFor(()=>expect(ui.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(7));
 const {musicA:_removed,...expected}=before;
 expect(rowsOf(ui.container)).toEqual(expected);
 // Arrange audio forgets remembered rows and lays the sounds out afresh.
 act(()=>audioLayout.setRows(new Map([[`${next.rootInstanceId}/voice3`,6]])));
 await waitFor(()=>expect(rowsOf(ui.container).voice3).toBe('6'));
 fireEvent.click(ui.getByRole('button',{name:'整理音频'}));
 await waitFor(()=>expect(rowsOf(ui.container).voice3).not.toBe('6'));
 const fresh=render(<ProAudioTimeline {...props} document={next} ranges={compositionTimeRanges(next,schema)}/>);
 await waitFor(()=>expect(fresh.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(7));
 expect(rowsOf(ui.container)).toEqual(rowsOf(fresh.container));
});
