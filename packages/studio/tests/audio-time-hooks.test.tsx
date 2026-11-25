// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,waitFor} from '@testing-library/react';
import {useState,useSyncExternalStore} from 'react';
import {UiProvider} from '@motionharness/ui/provider';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers} from '@motionharness/core/composition-markers';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {useRetimeControls} from '../src/studio/useRetimeControls.js';
import {createStudioSession} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';
import {TimeMarkerEditor} from '../src/components/timeline/TimeMarkerEditor.js';
import {TimeEditingToolbar} from '../src/components/timeline/TimeEditingToolbar.js';
beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const Child=defineComponent({id:'child',parameters:{},component:()=>null});
const Root=defineComponent({id:'root',parameters:{child:field.component({label:'Child',component:Child})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'hooks',component:Root,width:100,height:100,duration:4,fps:30}));
it('selects a created marker only after its committed revision arrives and renders current palette/fps',async()=>{
 const document=createCompositionDocument(schema),session=createStudioSession(document,schema,'build',createPlaybackController({duration:4}));
 let committed=document;
 const seek=vi.fn(),command=vi.fn(async(body:Record<string,unknown>)=>{
  committed=editCompositionMarkers(document,schema,{...body,expectedRevision:document.revision} as Parameters<typeof editCompositionMarkers>[2]);
  return {document:committed};
 });
 const {result,rerender,unmount}=renderHook(({document})=>useTimeMarkers({document,schema,session,selected:session.read().selection.markers,locked:false,label:'Cue',pause:vi.fn(),seek,error:vi.fn(),command}),{initialProps:{document}});
 await act(async()=>{await result.current.addTimelineMarker(1);});
 expect(session.read().selection.markers).toEqual([]);
 expect(seek).toHaveBeenCalledTimes(1);expect(seek).toHaveBeenCalledWith(1);
 act(()=>session.dispatch({type:'playback',operation:{type:'seek',time:2}}));
 act(()=>{session.sync(committed,schema,'build');rerender({document:committed});});
 const id=Object.keys(committed.timeMarkers!)[0];expect(session.read().selection.markers).toEqual([{id,occurrenceTime:1}]);expect(seek).toHaveBeenCalledWith(1);
 expect(seek).toHaveBeenCalledTimes(1);expect(session.read().playback.time).toBe(2);
 const updated={...committed,revision:committed.revision+1,settings:{...committed.settings,fps:60},markerTypes:{[committed.timeMarkers![id].color!]:'New type'}};
 act(()=>{session.sync(updated,schema,'build');rerender({document:updated});});
 const lane=result.current.renderProjectMarkers!({width:100,pixelsPerSecond:25,scroll:0})!;
 expect(lane.props.fps).toBe(60);expect(lane.props.revision).toBe(updated.revision);expect(lane.props.types).toEqual(updated.markerTypes);
 unmount();session.dispose();
});
it('opens, targets and closes retime controls and focuses a selected curve occurrence',async()=>{
 const document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.child as {$instance:string}).$instance;
 const select=vi.fn(),reveal=vi.fn(),activateCurve=vi.fn(),pause=vi.fn(),openPro=vi.fn(async()=>{});
 const {result}=renderHook(()=>useRetimeControls({document,schema,selection:{instances:[id],keys:[]},time:1,pause,openPro,select,reveal,activateCurve}));
 await act(async()=>{await result.current.openRetime(id);});
 expect(result.current.retimeTarget).toBe(id);expect(openPro).toHaveBeenCalledWith({instanceId:id});
 act(()=>result.current.openRetimeCurve(id,'key',2));
 expect(result.current.graphFocus).toEqual({instanceId:id,channel:'time-remap',keyframeId:'key',occurrenceTime:2});expect(select).toHaveBeenCalledWith(id);expect(reveal).toHaveBeenCalledWith(id);expect(activateCurve).toHaveBeenCalled();
 act(()=>result.current.closeAllRetime());expect(result.current.retimeInstances.size).toBe(0);
});
it('saves a pinned note before switching to another marker',async()=>{
 let document=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'a',timeSpace:'project',start:1,label:'First'},{id:'b',timeSpace:'project',start:2,label:'Second'}],expectedRevision:0});
 const composition=defineComposition({id:'hooks',component:Root,width:100,height:100,duration:4,fps:30});
 const session=createStudioSession(document,schema,'build',createPlaybackController({duration:4}));
 const command=vi.fn(async(body:Record<string,unknown>)=>({document}));
 function Harness(){const [doc,setDoc]=useState(document);const view=useSyncExternalStore(session.subscribe,session.read,session.read);
  const mutate=async(body:Record<string,unknown>)=>{document=editCompositionMarkers(document,schema,{...body,expectedRevision:body.expectedRevision??document.revision} as any);setDoc(document);session.sync(document,schema,'build');return command(body);};
  const markers=useTimeMarkers({document:doc,schema,session,selected:view.selection.markers,locked:false,label:'Cue',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:mutate});
  return <UiProvider>{markers.renderProjectMarkers!({width:400,pixelsPerSecond:100,scroll:0})}{markers.markerEditor&&<TimeMarkerEditor key={markers.markerEditor.id} target={markers.markerEditor} document={doc} schema={schema} composition={composition} close={markers.closeMarkerEditor} registerSave={markers.registerMarkerSave} locked={false} time={1} select={markers.selectMarker} resources={{} as any} preview={vi.fn()} command={(_,body)=>mutate(body)}/>}</UiProvider>;
 }
 const ui=render(<Harness/>);fireEvent.click(await ui.findByRole('button',{name:'First · 1 s'}));fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Keep this draft'}});fireEvent.click(ui.getByRole('button',{name:'Second · 2 s'}));
 await waitFor(()=>expect((ui.getByLabelText('AI 标记时间') as HTMLInputElement).value).toBe('2'));expect(document.timeMarkers!.a.notes).toBe('Keep this draft');expect(command).toHaveBeenCalledTimes(1);ui.unmount();session.dispose();
});
it('previews a group drag locally, commits only at release and restores on cancellation',async()=>{
 let document=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'a',timeSpace:'project',start:1,label:'A'},{id:'b',timeSpace:'project',start:2,label:'B'}],expectedRevision:0});
 const session=createStudioSession(document,schema,'build',createPlaybackController({duration:4}));session.dispatch({type:'select',markers:[{id:'a',occurrenceTime:1},{id:'b',occurrenceTime:2}]});
 const command=vi.fn(async(body:Record<string,unknown>)=>{document=editCompositionMarkers(document,schema,body as any);return {document};});
 const {result,rerender,unmount}=renderHook(({doc})=>useTimeMarkers({document:doc,schema,session,selected:session.read().selection.markers,locked:false,label:'Cue',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command}),{initialProps:{doc:document}});
 const lane=()=>result.current.renderProjectMarkers!({width:400,pixelsPerSecond:100,scroll:0})!;
 act(()=>{lane().props.drag.begin('a',1);lane().props.drag.move(.5);});expect(command).not.toHaveBeenCalled();expect(lane().props.markers.map((m:any)=>m.start)).toEqual([1.5,2.5]);
 act(()=>lane().props.drag.cancel());expect(lane().props.markers.map((m:any)=>m.start)).toEqual([1,2]);
 await act(async()=>{lane().props.drag.begin('a',1);lane().props.drag.move(.5);await lane().props.drag.finish();});expect(command).toHaveBeenCalledTimes(1);
 act(()=>{session.sync(document,schema,'build');rerender({doc:document});});expect(session.read().selection.markers.map(ref=>ref.occurrenceTime).sort()).toEqual([1.5,2.5]);unmount();session.dispose();
});
it('opens settings from the transport and commits a type draft before its gear enters management',async()=>{
 let document=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'a',start:1,label:'First',color:'#169cff',origin:'agent'}],expectedRevision:0});
 const composition=defineComposition({id:'hooks',component:Root,width:100,height:100,duration:4,fps:30}),session=createStudioSession(document,schema,'build',createPlaybackController({duration:4}));
 const command=vi.fn();
 function Harness(){const [doc,setDoc]=useState(document);const view=useSyncExternalStore(session.subscribe,session.read,session.read);
  const mutate=async(body:Record<string,unknown>)=>{document=editCompositionMarkers(document,schema,body as any);setDoc(document);session.sync(document,schema,'build');command(body);return {document};};
  const markers=useTimeMarkers({document:doc,schema,session,selected:view.selection.markers,locked:false,label:'AI 标记',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:mutate});
  return <UiProvider><TimeEditingToolbar pointActive={false} onPointActiveChange={()=>{}} locked={false} addingMarker={false} creationColor={markers.creationColor} retimeOpen={false} hasRetimeTarget={false} addMarker={()=>{}} closeRetime={()=>{}} addSpeedPoint={()=>{}} openMarkerSettings={(anchor,anchorElement)=>markers.setMarkerEditor({view:'settings',anchor,anchorElement})}/>
   {markers.markerEditor&&<TimeMarkerEditor key={markers.markerEditor.id??markers.markerEditor.view} target={markers.markerEditor} navigate={markers.setMarkerEditor} creationColor={markers.creationColor} onCreationColorChange={markers.setCreationColor} document={doc} schema={schema} composition={composition} close={markers.closeMarkerEditor} registerSave={markers.registerMarkerSave} locked={false} time={1} select={markers.selectMarker} resources={{} as any} preview={vi.fn()} command={(_,body)=>mutate(body)}/>}
  </UiProvider>;
 }
 const ui=render(<Harness/>);fireEvent.click(ui.getByRole('button',{name:'AI 标记设置'}));expect(ui.queryByRole('table')).toBeNull();
 fireEvent.change(await ui.findByLabelText('AI 标记类型名称'),{target:{value:'镜头节点'}});fireEvent.click(ui.getByRole('button',{name:'AI 标记管理'}));
 await waitFor(()=>expect(ui.getByRole('table',{name:'AI 标记列表'})).toBeTruthy());
 expect(document.markerTypes!['#169cff']).toBe('镜头节点');expect(document.timeMarkers!.a.origin).toBe('agent');expect(command).toHaveBeenCalledTimes(1);
 ui.unmount();session.dispose();
});
it('keeps pinned settings open when the pointer hovers a timeline marker',()=>{
 vi.useFakeTimers();
 const document=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'a',start:1,label:'First'}],expectedRevision:0});
 const session=createStudioSession(document,schema,'build',createPlaybackController({duration:4}));
 const {result,unmount}=renderHook(()=>useTimeMarkers({document,schema,session,selected:[],locked:false,label:'AI 标记',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:vi.fn()}));
 try{
  act(()=>result.current.setMarkerEditor({view:'settings',pinned:true}));
  act(()=>{result.current.renderMarkerLane({width:400,scroll:0,pixelsPerSecond:100})!.props.open('a',new DOMRect(100,0,14,18),'hover');vi.advanceTimersByTime(300);});
  expect(result.current.markerEditor?.view).toBe('settings');
 }finally{unmount();session.dispose();vi.useRealTimers();}
});

it('collapses timed user requests across lanes while preserving completed requests and full-track agent markers',()=>{
 const base=createCompositionDocument(schema),child=Object.keys(base.instances).find(id=>id!==base.rootInstanceId)!;
 let document=editCompositionMarkers(base,schema,{operation:'upsert',markers:[
  {id:'project',start:1,label:'Project'},
  {id:'child',start:2,end:3,label:'Child',target:{kind:'instance',instanceId:child}},
  {id:'agent',start:1,label:'Agent',origin:'agent'},
  {id:'object',timeSpace:'object',label:'Object',target:{kind:'instance',instanceId:child}},
 ],expectedRevision:base.revision});
 document=editCompositionMarkers(document,schema,{operation:'complete',completions:[{id:'child',requestVersion:document.timeMarkers!.child.requestVersion!,summary:'Done'}],expectedRevision:document.revision});
 const session=createStudioSession(document,schema,'build',createPlaybackController({duration:4})),seek=vi.fn();
 const {result,unmount}=renderHook(()=>useTimeMarkers({document,schema,session,selected:[],locked:false,label:'Cue',pause:vi.fn(),seek,error:vi.fn(),command:vi.fn()}));
 const geometry={width:400,pixelsPerSecond:100,scroll:0};
 const compact=result.current.renderCompactMarkers(geometry)!;
 expect(compact.props.markers.map((marker:any)=>marker.id).sort()).toEqual(['child','project']);
 const childMarker=compact.props.markers.find((marker:any)=>marker.id==='child');
 expect(childMarker.completion.summary).toBe('Done');expect(childMarker.target.instanceId).toBe(child);
 expect(result.current.renderMarkerLane(geometry)!.props.markers.some((marker:any)=>marker.id==='agent')).toBe(true);
 act(()=>compact.props.select('child',2,false));expect(seek).toHaveBeenCalledWith(2);expect(session.read().selection.markers).toEqual([{id:'child',occurrenceTime:2}]);
 const ui=render(compact,{wrapper:UiProvider});expect(ui.container.querySelectorAll('[data-time-marker-id]')).toHaveLength(2);
 act(()=>result.current.setShowTimeline(false));ui.rerender(result.current.renderCompactMarkers(geometry));expect(ui.container.querySelectorAll('[data-time-marker-id]')).toHaveLength(0);
 act(()=>result.current.setShowTimeline(true));ui.rerender(result.current.renderCompactMarkers(geometry));expect(ui.container.querySelectorAll('[data-time-marker-id]')).toHaveLength(2);
 ui.unmount();unmount();session.dispose();
});
