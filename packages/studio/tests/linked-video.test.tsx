// @vitest-environment jsdom
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {useRef} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import type {CompositionDocument,InstanceTimeRange} from '@motionharness/core/composition';
import {LinkedVideoBand,useLinkedVideo} from '../src/studio/linked-video.js';
import {createTimelineState} from '../src/studio/timeline.js';

afterEach(()=>{cleanup();vi.restoreAllMocks();});
const document={instances:{video:{},sound:{linkedVideo:true},music:{}}} as unknown as CompositionDocument;
const owners=new Map([['sound','video'],['music','video']]);
const range={start:2,end:6,visibleStart:2,visibleEnd:6,origin:2,ownerOrigin:0,editable:true} as InstanceTimeRange;
const view=createTimelineState({scroll:0,pixelsPerSecond:100,width:400,time:0,duration:10,fps:30} as Parameters<typeof createTimelineState>[0]);

let api:ReturnType<typeof useLinkedVideo>;
function Harness({rowTop}:{rowTop:number}){
 const rows=useRef<HTMLDivElement>(null);api=useLinkedVideo({document,owners,rows});
 return <div data-scroller="" style={{overflowY:'auto'}}>
  <div className="studio-timeline-ruler-row"/>
  <div ref={rows}><div className="studio-timeline-row" data-timeline-instance="video" data-top={rowTop}/></div>
  {api.video&&!api.rowShown&&<LinkedVideoBand range={range} label="Founder" view={view} pressed={api.pressed} direction={api.direction}/>}
 </div>;
}
function layout(){
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const [top,height]=this.hasAttribute('data-scroller')?[0,300]:this.classList.contains('studio-timeline-ruler-row')?[0,30]:this.dataset.top?[Number(this.dataset.top),36]:[0,0];
  return {top,bottom:top+height,height,left:0,right:400,width:400,x:0,y:top,toJSON(){}};
 });
}

it('shows the bound video as a band only while its row is off screen, and strengthens it while pressed',()=>{
 layout();
 const ui=render(<Harness rowTop={-200}/>);
 // Unbound sounds and no pointer: nothing to show.
 act(()=>api.linkVideo('music'));expect(api.video).toBeUndefined();
 act(()=>api.linkVideo('sound'));expect(api.video).toBe('video');expect(api.rowShown).toBe(false);
 const span=ui.container.querySelector<HTMLElement>('.studio-linked-video-span')!;
 expect([span.style.left,span.style.width]).toEqual(['200px','400px']);
 expect(ui.container.querySelector('.studio-linked-video-label')!.textContent).toBe('拖动会同步调整视频：Founder');
 // Pressing keeps the band after the pointer leaves the clip, until release.
 act(()=>api.linkVideo('sound',true));act(()=>api.linkVideo(undefined));
 expect(ui.container.querySelector('.studio-linked-video-band')!.hasAttribute('data-pressed')).toBe(true);
 expect(ui.container.querySelector('.studio-linked-video-label')!.textContent).toBe('正在同步调整视频：Founder');
 act(()=>{fireEvent.pointerUp(globalThis.window);});
 expect(api.video).toBeUndefined();expect(ui.container.querySelector('.studio-linked-video-band')).toBeNull();
 // A visible video row is highlighted in place, so no band is drawn.
 ui.rerender(<Harness rowTop={100}/>);act(()=>api.linkVideo('sound'));
 expect(api.rowShown).toBe(true);expect(ui.container.querySelector('.studio-linked-video-band')).toBeNull();
 // A row hidden under the sticky ruler counts as off screen.
 ui.rerender(<Harness rowTop={-10}/>);
 act(()=>{fireEvent.scroll(ui.container.querySelector('[data-scroller]')!);});
 expect(api.rowShown).toBe(false);
});

it('cuts the band off at the timeline edge instead of drawing an end it cannot show',()=>{
 const ui=render(<LinkedVideoBand range={{...range,visibleStart:-1,visibleEnd:20}} label="Founder" view={view} pressed={false}/>);
 const span=ui.container.querySelector<HTMLElement>('.studio-linked-video-span')!;
 // Both ends lie past the 400px timeline; the container clips them.
 expect(Number.parseFloat(span.style.left)).toBeLessThan(0);expect(Number.parseFloat(span.style.left)+Number.parseFloat(span.style.width)).toBeGreaterThan(400);
 expect(ui.container.querySelector<HTMLElement>('.studio-linked-video-label')!.style.left).toBe('8px');
 const outside=render(<LinkedVideoBand range={{...range,visibleStart:8,visibleEnd:9}} label="Founder" view={view} pressed={false}/>);
 expect(outside.container.querySelector('.studio-linked-video-band')).toBeNull();
});

it('reports the sounds bound to a video bar, and shows the band only while none of them is on screen',()=>{
 layout();
 const ui=render(<Harness rowTop={100}/>);
 act(()=>api.linkVideo('video'));
 expect(api.direction).toBe('sounds');expect(api.video).toBe('video');expect(api.sounds).toEqual(['sound']);
 // No clip of the sound is mounted here, so the band stands in for it.
 expect(api.rowShown).toBe(false);
 expect(ui.container.querySelector('.studio-linked-video-label')!.textContent).toBe('拖动会同步移动声音：Founder');
 act(()=>api.linkVideo('video',true));
 expect(ui.container.querySelector('.studio-linked-video-label')!.textContent).toBe('正在同步移动声音：Founder');
 act(()=>{fireEvent.pointerUp(globalThis.window);});act(()=>api.linkVideo(undefined));
 // A video with no bound sound reports nothing.
 act(()=>api.linkVideo('music'));expect(api.video).toBeUndefined();
});
