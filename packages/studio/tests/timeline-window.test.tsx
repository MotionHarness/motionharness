// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useVirtualTimelineRows } from '../src/studio/useVirtualTimelineRows.js';
import { timelineIntervalIndex, visibleTimelineKeys } from '../src/studio/timeline-window.js';
import type { TimelineRow } from '../src/studio/timeline-rows.js';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('includes visible boundary keys and keys dragged in from outside the window',()=>{
 const markers=Array.from({length:1000},(_,time)=>({time,members:[{keyframeId:String(time)}]})) as TimelineRow['markers'];
 const view={scroll:500,width:10,pixelsPerSecond:1};
 expect(visibleTimelineKeys(markers,view).map(marker=>marker.time)).toEqual(Array.from({length:11},(_,index)=>500+index));
 expect(visibleTimelineKeys(markers,view,{ids:['100'],delta:405}).map(marker=>marker.time)).toContain(100);
 expect(visibleTimelineKeys(markers,view,{ids:['99'],delta:405}).map(marker=>marker.time)).not.toContain(100);
});
it('retains long marker ranges which start before the visible window',()=>{
 const query=timelineIntervalIndex([{start:0,end:1000,id:'long'}, {start:10,end:11,id:'old'}, {start:505,end:505,id:'point'}, {start:510,end:520,id:'edge'}, {start:600,end:601,id:'later'}]);
 expect(query(500,510).map(item=>item.id)).toEqual(['long','point','edge']);
});
it('retains fractional boundary points when pixel-to-time division rounds upward',()=>{
 const markers=[{time:.1,members:[{keyframeId:'edge'}]}] as TimelineRow['markers'];
 expect(visibleTimelineKeys(markers,{scroll:.1*3,width:30,pixelsPerSecond:3})).toHaveLength(1);
 expect(timelineIntervalIndex([{start:.1,end:.1}])(.1*3/3,10)).toHaveLength(1);
});
it('keeps logical scroll space, mounts nearby rows, and preserves a focused offscreen row',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(140);
 const rows=Array.from({length:200},(_,index)=>({id:`row-${index}`,instanceId:`row-${index}`,property:index%3===0})) as TimelineRow[];
 const retime=new Set(['row-1']);
 function Harness(){
  const window=useVirtualTimelineRows(rows,retime,false);
  return <div data-testid="viewport" ref={window.element} onFocusCapture={event=>window.focus(event.target)} onBlurCapture={window.blur}>
    <output data-testid="height">{window.offsets.at(-1)}</output>
    {window.indexes.map(index=><button key={rows[index].id} data-timeline-row-id={rows[index].id}>{rows[index].id}</button>)}
  </div>;
 }
 render(<Harness/>);
 const height=screen.getByTestId('height').textContent;
 expect(screen.getAllByRole('button').length).toBeLessThan(20);
 fireEvent.focus(screen.getByText('row-1'));
 const viewport=screen.getByTestId('viewport');viewport.scrollTop=3000;fireEvent.scroll(viewport);
 expect(screen.getAllByRole('button').length).toBeLessThan(25);
 expect(screen.getByText('row-1')).toBeTruthy();expect(screen.queryByText('row-0')).toBeNull();
 expect(screen.getByTestId('height').textContent).toBe(height);
 viewport.scrollTop=Number(height)-140;fireEvent.scroll(viewport);
 expect(screen.getByText('row-199')).toBeTruthy();expect(screen.getByTestId('height').textContent).toBe(height);
});
it('uses the enclosing timeline scroll panel rather than the full height of its row list',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockImplementation(function(this:HTMLElement){return this.dataset.testid==='outer'?140:8000;});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const outer=this.dataset.testid==='outer',top=outer?40:60-(this.parentElement?.scrollTop??0),height=outer?140:8000;
  return {x:0,y:top,left:0,right:300,width:300,top,bottom:top+height,height,toJSON(){}};
 });
 const rows=Array.from({length:200},(_,index)=>({id:`item-${index}`,instanceId:`item-${index}`,property:false})) as TimelineRow[];
 function Harness(){const window=useVirtualTimelineRows(rows,undefined,false);return <div data-testid="outer" style={{overflowY:'auto'}}><div ref={window.element}>{window.indexes.map(index=><button key={index}>{rows[index].id}</button>)}</div></div>;}
 render(<Harness/>);expect(screen.getAllByRole('button').length).toBeLessThan(20);
 const outer=screen.getByTestId('outer');outer.scrollTop=4000;fireEvent.scroll(outer);
 expect(screen.getAllByRole('button').length).toBeLessThan(30);expect(screen.queryByText('item-0')).toBeNull();expect(screen.getByText('item-85')).toBeTruthy();
});

function scrollHarness(height=400) {
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(height);
 const rows=Array.from({length:1000},(_,index)=>({id:`scroll-${index}`,instanceId:`scroll-${index}`,property:false})) as TimelineRow[];
 vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockReturnValue(rows.length*46);
 const rendered:Array<readonly number[]>=[];
 function Harness(){
  const window=useVirtualTimelineRows(rows,undefined,false);
  rendered.push(window.indexes);
  return <div data-testid="scroll-viewport" ref={window.element} onPointerDownCapture={event=>window.pointerStart(event.target)} onPointerUpCapture={window.pointerEnd}>
   <output data-testid="scroll-height">{window.offsets.at(-1)}</output>
   {window.indexes.map(index=><button key={index} data-timeline-row-id={rows[index].id}>{rows[index].id}</button>)}
  </div>;
 }
 render(<Harness/>);
 return {viewport:screen.getByTestId('scroll-viewport'),rendered};
}

it('reuses prepared rows without rendering again while scrolling inside the buffer',()=>{
 const {viewport,rendered}=scrollHarness();
 const previous=rendered.at(-1),count=rendered.length;
 for(const top of [20,100,200]){viewport.scrollTop=top;fireEvent.scroll(viewport);}
 expect(rendered).toHaveLength(count);expect(rendered.at(-1)).toBe(previous);
 expect(screen.getByText('scroll-12')).toBeTruthy();
});

it('fills a distant destination during its scroll event before background buffer work commits',()=>{
 const {viewport}=scrollHarness();
 const height=screen.getByTestId('scroll-height').textContent;
 act(()=>{
  viewport.scrollTop=15000;
  viewport.dispatchEvent(new Event('scroll'));
  // This assertion runs inside the event, before act can flush queued work.
  expect(screen.getByText('scroll-323')).toBeTruthy();
  expect(screen.getByText('scroll-331')).toBeTruthy();
  expect(screen.queryByText('scroll-0')).toBeNull();
  expect(screen.getAllByRole('button').length).toBeLessThan(30);
 });
 expect(screen.getByTestId('scroll-height').textContent).toBe(height);
 expect(screen.getAllByRole('button').length).toBeLessThan(80);
});

it('prepares farther in the scroll direction, caps DOM size, and handles a sudden reversal',()=>{
 let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
 const {viewport}=scrollHarness();
 now=16;viewport.scrollTop=600;fireEvent.scroll(viewport);
 const downEnd=Math.max(...screen.getAllByRole('button').map(node=>Number(node.textContent!.split('-')[1])));
 expect(downEnd*46).toBeGreaterThan(600+400+600);
 for(const top of [1200,1800,2400]){now+=16;viewport.scrollTop=top;fireEvent.scroll(viewport);expect(screen.getAllByRole('button').length).toBeLessThan(80);}
 now+=16;
 act(()=>{
  viewport.scrollTop=600;viewport.dispatchEvent(new Event('scroll'));
  expect(screen.getByText('scroll-12')).toBeTruthy();expect(screen.getByText('scroll-21')).toBeTruthy();
 });
 expect(screen.getAllByRole('button').length).toBeLessThan(80);
});

it('keeps a pointer-owning row mounted across a distant scroll and releases it afterwards',()=>{
 const {viewport}=scrollHarness();
 fireEvent.pointerDown(screen.getByText('scroll-1'));
 viewport.scrollTop=15000;fireEvent.scroll(viewport);
 expect(screen.getByText('scroll-1')).toBeTruthy();
 fireEvent.pointerUp(screen.getByText('scroll-1'));
 expect(screen.queryByText('scroll-1')).toBeNull();expect(screen.getByText('scroll-323')).toBeTruthy();
});

it('replaces an uncommitted forward buffer when reversing into the still-mounted old buffer',()=>{
 let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
 const {viewport}=scrollHarness();
 now=16;viewport.scrollTop=10000;fireEvent.scroll(viewport);
 act(()=>{
  now+=16;viewport.scrollTop=11000;viewport.dispatchEvent(new Event('scroll'));
  // Leave the forward buffer queued, then reverse within the committed DOM.
  now+=1000;viewport.scrollTop=10000;viewport.dispatchEvent(new Event('scroll'));
  expect(screen.getByText('scroll-215')).toBeTruthy();
 });
 expect(screen.getByText('scroll-215')).toBeTruthy();expect(screen.getByText('scroll-223')).toBeTruthy();
});

it('prepares the wheel destination before native scrolling and retains the original screen until it moves',()=>{
 const {viewport}=scrollHarness();
 act(()=>{
  const wheel=new WheelEvent('wheel',{deltaY:15000,bubbles:true,cancelable:true});
  viewport.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(false);
  expect(screen.getByText('scroll-1')).toBeTruthy();expect(screen.getByText('scroll-323')).toBeTruthy();
  expect(screen.getAllByRole('button').length).toBeLessThan(50);
 });
 expect(screen.getByText('scroll-1')).toBeTruthy();expect(screen.getAllByRole('button').length).toBeLessThan(100);
 viewport.scrollTop=15000;fireEvent.scroll(viewport);
 expect(screen.queryByText('scroll-1')).toBeNull();expect(screen.getByText('scroll-323')).toBeTruthy();
});

it('keeps the original screen usable if another handler prevents a predicted wheel scroll',async()=>{
 const {viewport}=scrollHarness();
 viewport.addEventListener('wheel',event=>event.preventDefault());
 fireEvent.wheel(viewport,{deltaY:15000});
 await act(async()=>{});
 expect(viewport.scrollTop).toBe(0);expect(screen.getByText('scroll-1')).toBeTruthy();
 viewport.scrollTop=20;fireEvent.scroll(viewport);
 expect(screen.getByText('scroll-1')).toBeTruthy();expect(screen.queryByText('scroll-323')).toBeNull();
});

it('accumulates wheel destinations before native scroll acknowledgements and retains the in-flight screens',()=>{
 let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
 const {viewport}=scrollHarness();
 now=16;viewport.scrollTop=5000;fireEvent.scroll(viewport);
 act(()=>{
  now+=16;viewport.dispatchEvent(new WheelEvent('wheel',{deltaY:15000,bubbles:true,cancelable:true}));
  now+=16;viewport.dispatchEvent(new WheelEvent('wheel',{deltaY:-10000,bubbles:true,cancelable:true}));
  expect(screen.getByText('scroll-107')).toBeTruthy(); // Current native position.
  expect(screen.getByText('scroll-430')).toBeTruthy(); // First, unacknowledged wheel.
  expect(screen.getByText('scroll-215')).toBeTruthy(); // Accumulated destination.
 });
 expect(screen.getAllByRole('button').length).toBeLessThan(100);
 now+=16;viewport.scrollTop=10000;fireEvent.scroll(viewport);
 expect(screen.getByText('scroll-215')).toBeTruthy();expect(screen.queryByText('scroll-107')).toBeNull();expect(screen.queryByText('scroll-430')).toBeNull();
});

it('leaves horizontal and modified wheel gestures to the timeline pan and zoom handlers',()=>{
 const {viewport,rendered}=scrollHarness();
 const count=rendered.length;
 for(const event of [{deltaY:15000,ctrlKey:true},{deltaY:15000,metaKey:true},{deltaY:15000,altKey:true},{deltaY:15000,shiftKey:true},{deltaY:15000,deltaX:20}])fireEvent.wheel(viewport,event);
 const horizontal=document.createElement('div');horizontal.className='studio-timeline-scrollbar';viewport.append(horizontal);fireEvent.wheel(horizontal,{deltaY:15000});
 expect(rendered).toHaveLength(count);expect(screen.queryByText('scroll-323')).toBeNull();
});
