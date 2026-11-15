// @vitest-environment jsdom
import {useRef} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {useTimelineMarquee} from '../src/studio/useTimelineMarquee.js';
import {emptyTimelineSelection,hitTimelineSelection,isTimelineSelectionInput,mergeTimelineSelection,type TimelineSelectable,type TimelineSelection} from '../src/studio/timeline-selection.js';
import {timelineRangeBounds,timelineMarkerItems} from '../src/studio/timeline-selection-geometry.js';

beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>setTimeout(()=>fn(0),16));vi.stubGlobal('cancelAnimationFrame',clearTimeout);});
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
const items:TimelineSelectable[]=[{kind:'instance',id:'clip',bounds:{x:40,y:45,width:90,height:30}},{kind:'marker',marker:{id:'note',occurrenceTime:1},bounds:{x:50,y:20,width:14,height:18}},{kind:'instance',id:'elsewhere',bounds:{x:160,y:45,width:30,height:30}}];
function fixture(base=emptyTimelineSelection()){
 const commit=vi.fn(),click=vi.fn(),hit=vi.fn(box=>hitTimelineSelection(box,items));
 function Surface(){const root=useRef<HTMLDivElement>(null),marquee=useTimelineMarquee({root,selection:base,canStart:event=>!isTimelineSelectionInput(event.target as Element),hit,commit,click});return <div ref={root} data-testid="surface" {...marquee.handlers}><button>Clip</button><input aria-label="Text"/><output>{JSON.stringify(marquee.preview)}</output>{marquee.overlay}</div>;}
 const ui=render(<Surface/>),surface=ui.getByTestId('surface');surface.getBoundingClientRect=()=>new DOMRect(10,10,200,100);return {ui,surface,commit,click,hit};
}
it.each([false,true])('selects clips and markers atomically, in either direction (reverse=%s)',reverse=>{
 const {ui,surface,commit,click}=fixture();const start=reverse?{clientX:135,clientY:80}:{clientX:30,clientY:15},end=reverse?{clientX:30,clientY:15}:{clientX:135,clientY:80};
 fireEvent.pointerDown(surface,{button:0,...start});act(()=>vi.advanceTimersByTime(400));fireEvent.pointerMove(ui.getByRole('button'),end);act(()=>vi.advanceTimersByTime(16));
 expect(JSON.parse(ui.container.querySelector('output')!.textContent!)).toEqual({instances:['clip'],markers:[{id:'note',occurrenceTime:1}],keys:[]});expect(commit).not.toHaveBeenCalled();
 const overlay=window.document.body.querySelector<HTMLElement>('.studio-marquee-selection')!;expect(overlay.parentElement).toBe(window.document.body);
 fireEvent.pointerUp(surface,end);fireEvent.click(surface,{detail:1});expect(commit).toHaveBeenCalledExactlyOnceWith({instances:['clip'],markers:[{id:'note',occurrenceTime:1}],keys:[]});expect(click).not.toHaveBeenCalled();expect(window.document.querySelector('.studio-marquee-selection')).toBeNull();
});
it('does not start on objects or fields and never switches them to marquee',()=>{
 const {ui,surface,commit,hit}=fixture();for(const target of [ui.getByRole('button'),ui.getByRole('textbox')]){fireEvent.pointerDown(target,{button:0,clientX:50,clientY:20});fireEvent.pointerMove(surface,{clientX:135,clientY:80});fireEvent.pointerUp(surface,{clientX:135,clientY:80});}expect(commit).not.toHaveBeenCalled();expect(hit).not.toHaveBeenCalled();
});
it('adds to the initial selection and discards previews on Escape or lost focus',()=>{
 const base:TimelineSelection={instances:['original'],markers:[],keys:[]};const {ui,surface,commit}=fixture(base);
 for(const cancel of [()=>fireEvent.keyDown(window,{key:'Escape'}),()=>fireEvent.blur(window)]){fireEvent.pointerDown(surface,{button:0,clientX:30,clientY:15,shiftKey:true});fireEvent.pointerMove(surface,{clientX:135,clientY:80});act(()=>vi.advanceTimersByTime(16));expect(JSON.parse(ui.container.querySelector('output')!.textContent!).instances).toEqual(['original','clip']);cancel();fireEvent.pointerUp(surface,{clientX:135,clientY:80});}
 expect(commit).not.toHaveBeenCalled();expect(base.instances).toEqual(['original']);
});
it('coalesces motion and retains capture ownership when a child loses capture',()=>{
 const {ui,surface,commit,hit}=fixture();fireEvent.pointerDown(surface,{button:0,clientX:30,clientY:15});for(let i=0;i<20;i++)fireEvent.pointerMove(surface,{clientX:115+i,clientY:80});expect(hit).not.toHaveBeenCalled();act(()=>vi.advanceTimersByTime(16));expect(hit).toHaveBeenCalledTimes(1);fireEvent.lostPointerCapture(ui.getByRole('button'));fireEvent.pointerUp(surface,{clientX:135,clientY:80});expect(commit).toHaveBeenCalledTimes(1);
});
it('accounts for a scrolling ancestor and clips the marquee to its viewport',()=>{
 const {surface,commit}=fixture();let top=10;surface.getBoundingClientRect=()=>new DOMRect(10,top,200,300);Object.defineProperties(surface,{clientWidth:{value:100},clientHeight:{value:150}});
 fireEvent.pointerDown(surface,{button:0,clientX:30,clientY:20});top=-30;fireEvent.pointerMove(surface,{clientX:135,clientY:80});fireEvent.pointerUp(surface,{clientX:135,clientY:80});expect(commit).toHaveBeenCalledExactlyOnceWith({instances:['clip'],markers:[{id:'note',occurrenceTime:1}],keys:[]});
});
it('uses horizontal time bounds as well as row bounds, independent of mounted DOM',()=>{
 const view={width:200,scroll:100,pixelsPerSecond:100},ruler={x:300,y:0,width:400,height:32};
 const a=timelineRangeBounds(view,ruler,1.2,1.6,70,34)!,b=timelineRangeBounds(view,ruler,2,2.5,110,34)!;
 expect(a).toEqual({x:340,y:70,width:80,height:34});expect(hitTimelineSelection({x:330,y:60,width:100,height:100},[{kind:'instance',id:'a',bounds:a},{kind:'instance',id:'b',bounds:b}]).instances).toEqual(['a']);
 const markers=timelineMarkerItems([{id:'repeat',start:0,timeSpace:'project',occurrences:[{start:.5,end:.5},{start:1.5,end:1.5},{start:2.5,end:2.5}]} as any],view,ruler,()=>({y:12,height:18}));expect(markers).toHaveLength(2);expect(hitTimelineSelection({x:380,y:10,width:40,height:30},markers).markers).toEqual([{id:'repeat',occurrenceTime:1.5}]);
 expect(mergeTimelineSelection({instances:['a'],markers:[],keys:[]},{instances:['a','b'],markers:[],keys:[]},true).instances).toEqual(['a','b']);
});
it('retains keys from distinct effect tracks that reuse the same local key ID',()=>{
 const first={instanceId:'clip',parameter:'effects',effectId:'blur',name:'radius',keyframeId:'shared',occurrenceTime:1};
 const keys=[first,{...first,effectId:'shadow'},{...first,name:'amount'}];
 const selection=mergeTimelineSelection(emptyTimelineSelection(),{instances:[],markers:[],keys},false);
 expect(selection.keys).toEqual(keys);
 expect(mergeTimelineSelection(selection,{instances:[],markers:[],keys:[{...first,channel:'parameter'}]},true).keys).toHaveLength(3);
});
