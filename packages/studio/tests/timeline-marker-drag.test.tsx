// @vitest-environment jsdom
import {act, cleanup, fireEvent, render} from '@testing-library/react';
import {useState,useSyncExternalStore} from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {defineComponent, defineComposition, discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument, type CompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers} from '@motionharness/core/composition-markers';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {createStudioSession} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';

// Use the real lane without waiting for a lazy chunk while the gesture clock is fake.
vi.mock('../src/components/markers/deferred.js', async () => ({
  TimeMarkerLane: (await import('../src/components/timeline/TimeMarkerLane.js')).TimeMarkerLane,
}));
afterEach(() => {cleanup(); vi.useRealTimers(); vi.unstubAllGlobals();});

it.each(['point','selection','range end'] as const)('follows a parked %s drag through a zoomed timeline and saves at the scrolled position',async kind=>{
 const frames=new Map<number,FrameRequestCallback>();let frame=0;
 vi.useFakeTimers();
 vi.stubGlobal('PointerEvent',class extends MouseEvent {pointerId=1;});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++frame,callback);return frame;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
 const schema=discoverComposition(defineComposition({id:'marker-edge',width:100,height:100,fps:30,duration:10,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
 const selection=kind==='selection',start=selection?2.75:.75,end=kind==='point'?undefined:start+.65;
 let saved=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',expectedRevision:0,markers:[
  {id:'drag',start,end,label:'Dragged'},{id:'other',start:2.4,label:'Other'},
 ]});
 const session=createStudioSession(saved,schema,'build',createPlaybackController({duration:10}));
 session.dispatch({type:'timeline',operation:{type:'resize',width:200}});
 session.dispatch({type:'timeline',operation:{type:'zoom',pixelsPerSecond:100,anchorPixel:0}});
 if(selection){
  session.dispatch({type:'timeline',operation:{type:'scroll',delta:200}});
  session.dispatch({type:'select',markers:[{id:'drag',occurrenceTime:start},{id:'other',occurrenceTime:2.4}]});
 }
 const command=vi.fn(async(body:Record<string,unknown>)=>{
  saved=editCompositionMarkers(saved,schema,body as Parameters<typeof editCompositionMarkers>[2]);
  session.sync(saved,schema,'build');
  return {document:saved};
 });
 function Harness(){
  const {selection,timeline}=useSyncExternalStore(session.subscribe,session.read,session.read);
  const markers=useTimeMarkers({document:saved,schema,session,selected:selection.markers,locked:false,label:'Note',pause:()=>{},seek:()=>{},error:()=>{},command});
  return markers.renderProjectMarkers?.(timeline);
 }
 const ui=render(<Harness/>),lane=ui.container.querySelector('[data-time-markers]')!;
 lane.getBoundingClientRect=()=>({left:50,width:300} as DOMRect);
 const clientX=(pixel:number)=>50+pixel*1.5;
 const resize=kind==='range end',anchor=resize?end!:start;
 const originalScroll=session.read().timeline.scroll;
 const point=kind==='point',targetPixel=selection?5:point?204:195;
 const control=lane.querySelector(resize?'[data-time-marker-resize-id="drag"]':'[data-time-marker-id="drag"]')!;
 fireEvent.pointerDown(control,{button:0,clientX:clientX(anchor*100-originalScroll-(point?4:0))});
 act(()=>vi.advanceTimersByTime(200));
 fireEvent.pointerMove(window,{clientX:clientX(targetPixel)});
 for(const time of [16,32,48]){
  act(()=>{const pending=[...frames.values()];frames.clear();pending.forEach(callback=>callback(time));});
  expect(lane.querySelector('[data-time-marker-id="drag"]')).not.toBeNull();
 }
 const scrolled=session.read().timeline.scroll;
 expect(selection?originalScroll-scrolled:scrolled-originalScroll).toBeGreaterThan(10);
 expect(command).not.toHaveBeenCalled();
 fireEvent.pointerUp(window,{clientX:clientX(targetPixel)});
 await act(async()=>{});
 expect(frames.size).toBe(0);
 expect(command).toHaveBeenCalledOnce();
 const position=(scrolled+Math.min(200,targetPixel))/100;
 expect(resize?saved.timeMarkers!.drag.end:saved.timeMarkers!.drag.start).toBeCloseTo(position,10);
 if(selection){
  expect(saved.timeMarkers!.drag.end! - saved.timeMarkers!.drag.start!).toBeCloseTo(.65,10);
  expect(saved.timeMarkers!.other.start).toBeCloseTo(2.4+(position-start),10);
 }
 if(resize)expect(saved.timeMarkers!.drag.start).toBe(start);
 ui.unmount();session.dispose();
});

it('moves a range from the left and resizes it immediately from the right, keeping the start selected',async()=>{
 vi.useFakeTimers();vi.stubGlobal('PointerEvent',class extends MouseEvent {pointerId=1;});
 const schema=discoverComposition(defineComposition({id:'range-drag',width:100,height:100,fps:30,duration:8,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
 let saved=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'range',timeSpace:'project',start:1,end:3,label:'Range',notes:'Keep note'}],expectedRevision:0});
 const session=createStudioSession(saved,schema,'build',createPlaybackController({duration:8}));
 const command=vi.fn(async(body:Record<string,unknown>)=>({document:saved=editCompositionMarkers(saved,schema,body as Parameters<typeof editCompositionMarkers>[2])}));
 function Harness(){
  const view=useSyncExternalStore(session.subscribe,session.read,session.read);
  const [document,setDocument]=useState(saved);
  const markers=useTimeMarkers({document,schema,session,selected:view.selection.markers,locked:false,label:'Note',pause:()=>{},seek:()=>{},error:()=>{},command:async body=>{const result=await command(body);session.sync(result.document,schema,'build');setDocument(result.document);return result;}});
  return markers.renderProjectMarkers?.({width:800,pixelsPerSecond:100,scroll:0});
 }
 const ui=render(<Harness/>);
 const edge=ui.container.querySelector<HTMLButtonElement>('[data-time-marker-resize-id="range"]')!;
 fireEvent.pointerDown(edge,{button:0,clientX:300});fireEvent.pointerMove(window,{clientX:350});
 expect(ui.container.querySelector('[data-time-marker-id="range"]')?.getAttribute('style')).toContain('width: 250px');
 fireEvent.pointerUp(window,{clientX:400});
 await act(async()=>{});
 expect(saved.timeMarkers!.range).toMatchObject({start:1,end:4,notes:'Keep note'});
 expect(session.read().selection.markers).toEqual([{id:'range',occurrenceTime:1}]);
 const flag=ui.getByRole('button',{name:'Keep note · 1 s'});
 fireEvent.pointerDown(flag,{button:0,clientX:100});act(()=>vi.advanceTimersByTime(200));fireEvent.pointerUp(window,{clientX:200});
 await act(async()=>{});
 expect(saved.timeMarkers!.range).toMatchObject({start:2,end:5,notes:'Keep note'});
 expect(command).toHaveBeenCalledTimes(2);
 // Cancelling a right-edge drag restores the saved range without another command.
 fireEvent.pointerDown(ui.container.querySelector('[data-time-marker-resize-id="range"]')!,{button:0,clientX:500});
 fireEvent.pointerMove(window,{clientX:550});fireEvent.keyDown(window,{key:'Escape'});
 expect(command).toHaveBeenCalledTimes(2);
 expect(ui.getByRole('button',{name:'Keep note · 2 s'}).style.width).toBe('300px');
 ui.unmount();session.dispose();
});
it('retains a marker through lost capture, release and delayed document publication, then allows another drag', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('PointerEvent', class extends MouseEvent {pointerId = 1;});
  const schema = discoverComposition(defineComposition({id:'marker-drag', width:100, height:100, fps:30, duration:4,
    component:defineComponent({id:'root', parameters:{}, component:()=>null})}));
  const source = editCompositionMarkers(createCompositionDocument(schema), schema, {operation:'upsert', expectedRevision:0,
    markers:[{id:'cut', timeSpace:'project', start:1, label:'Cut'}]});
  const session = createStudioSession(source, schema, 'first', createPlaybackController({duration:4}));
  let resolve!: (state:{document:CompositionDocument})=>void;
  const command = vi.fn((_body:Record<string,unknown>)=>new Promise<{document:CompositionDocument}>(yes=>{resolve=yes;}));
  const error = vi.fn();
  function Harness({document}:{document:CompositionDocument}) {
    const view = useSyncExternalStore(session.subscribe,session.read,session.read);
    const markers = useTimeMarkers({document, schema, contextKey:'first', session, selected:view.selection.markers,
      locked:false, label:'Note', pause:()=>{}, seek:()=>{}, error, command});
    return markers.renderProjectMarkers?.({width:400, pixelsPerSecond:100, scroll:0});
  }
  const ui = render(<Harness document={source}/>);
  const flag = ui.getByRole('button',{name:'Cut · 1 s'});
  fireEvent.pointerDown(flag,{button:0,clientX:100}); act(()=>vi.advanceTimersByTime(200));
  fireEvent.pointerMove(window,{clientX:130});
  fireEvent.lostPointerCapture(flag.parentElement!);
  fireEvent.pointerUp(window,{clientX:150}); fireEvent.pointerUp(window,{clientX:170});
  expect(command).toHaveBeenCalledOnce();
  const saved = editCompositionMarkers(source,schema,command.mock.calls[0][0] as Parameters<typeof editCompositionMarkers>[2]);
  expect(saved.timeMarkers!.cut.start).toBe(1.5);
  await act(async()=>resolve({document:saved}));
  fireEvent.blur(window); fireEvent.keyDown(window,{key:'Escape'});
  ui.rerender(<Harness document={structuredClone(source)}/>);
  const pending = ui.getByRole('button',{name:'Cut · 1.5 s'});
  expect(pending.dataset.dragging).toBe('true');
  fireEvent.pointerDown(pending,{button:0,clientX:150}); act(()=>vi.advanceTimersByTime(200)); fireEvent.pointerUp(window,{clientX:180});
  expect(command).toHaveBeenCalledOnce();
  act(()=>session.sync(saved,schema,'first')); ui.rerender(<Harness document={saved}/>);
  const accepted = ui.getByRole('button',{name:'Cut · 1.5 s'});
  expect(accepted.dataset.dragging).toBeUndefined();
  expect(session.read().selection.markers).toEqual([{id:'cut',occurrenceTime:1.5}]);
  fireEvent.pointerDown(accepted,{button:0,clientX:150}); act(()=>vi.advanceTimersByTime(200)); fireEvent.pointerUp(window,{clientX:190});
  expect(command).toHaveBeenCalledTimes(2); expect(error.mock.calls.flat().filter(Boolean)).toEqual([]);
  ui.unmount(); session.dispose();
});

it.each([
  {order:'request first',remove:false}, {order:'document first',remove:false},
  {order:'request first',remove:true}, {order:'document first',remove:true},
])('uses current markers when a later edit overtakes the drag acknowledgement: $order, remove=$remove', async ({order,remove}) => {
  vi.useFakeTimers();
  vi.stubGlobal('PointerEvent', class extends MouseEvent {pointerId = 1;});
  const schema = discoverComposition(defineComposition({id:'marker-concurrent-drag', width:100, height:100, fps:30, duration:4,
    component:defineComponent({id:'root', parameters:{}, component:()=>null})}));
  const source = editCompositionMarkers(createCompositionDocument(schema), schema, {operation:'upsert', expectedRevision:0,
    markers:[{id:'cut', timeSpace:'project', start:1, label:'Cut'}]});
  const session = createStudioSession(source, schema, 'first', createPlaybackController({duration:4}));
  let resolve!: (state:{document:CompositionDocument})=>void;
  const command = vi.fn((_body:Record<string,unknown>)=>new Promise<{document:CompositionDocument}>(yes=>{resolve=yes;}));
  const error = vi.fn();
  function Harness({document}:{document:CompositionDocument}) {
    const view = useSyncExternalStore(session.subscribe,session.read,session.read);
    const markers = useTimeMarkers({document, schema, contextKey:'first', session, selected:view.selection.markers,
      locked:false, label:'Note', pause:()=>{}, seek:()=>{}, error, command});
    return markers.renderProjectMarkers?.({width:400, pixelsPerSecond:100, scroll:0});
  }
  const ui = render(<Harness document={source}/>);
  fireEvent.pointerDown(ui.getByRole('button',{name:'Cut · 1 s'}),{button:0,clientX:100});
  act(()=>vi.advanceTimersByTime(200)); fireEvent.pointerUp(window,{clientX:150});
  const saved = editCompositionMarkers(source,schema,command.mock.calls[0][0] as Parameters<typeof editCompositionMarkers>[2]);
  const newer = editCompositionMarkers(saved,schema,remove
    ? {operation:'remove',expectedRevision:saved.revision,ids:['cut']}
    : {operation:'upsert',expectedRevision:saved.revision,markers:[{id:'cut',start:2}]});
  if(order==='request first') await act(async()=>resolve({document:saved}));
  act(()=>session.sync(newer,schema,'first')); ui.rerender(<Harness document={newer}/>);
  if(order==='document first') await act(async()=>resolve({document:saved}));
  if(remove) expect(ui.queryByRole('button',{name:/Cut/})).toBeNull();
  else expect(ui.getByRole('button',{name:'Cut · 2 s'}).dataset.dragging).toBeUndefined();
  expect(session.read().selection.markers).toEqual(remove?[]:[{id:'cut',occurrenceTime:2}]);
  expect(error.mock.calls.flat().filter(Boolean)).toEqual([]);
  ui.unmount(); session.dispose();
});
