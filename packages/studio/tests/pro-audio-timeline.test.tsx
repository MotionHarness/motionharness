// @vitest-environment jsdom
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {compositionTimeRanges,createCompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {ProAudioTimeline} from '../src/components/timeline/ProAudioTimeline.js';

vi.mock('../src/studio/audio-waveform-cache.js',()=>({audioWaveformCache:()=>({ranges:()=>({
 read:()=>({status:'ready',intervals:[{start:0,end:2}]}),subscribe:()=>()=>{},
})})}));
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
