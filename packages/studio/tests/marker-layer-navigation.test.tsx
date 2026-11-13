// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {TimeMarkerLane} from '../src/components/timeline/TimeMarkerLane.js';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {createStudioSession} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';
import type {MarkerLocation} from '../src/studio/ai-markers.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
import {CompositionTimeline} from '../src/studio/CompositionTimeline.js';
import {createTimelineState} from '../src/studio/timeline.js';
import {ParameterKeyframeNavigation,ParameterKeyframeNavigationProvider} from '../src/components/parameters/ParameterKeyframeNavigation.js';

const schema=discoverComposition(defineComposition({id:'marker-layer-navigation',width:100,height:100,duration:3,fps:30,
 component:defineComponent({id:'root',parameters:{title:field.text({label:'Title',default:'Title'}),x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:10}]}})},component:()=>null})}));
beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});
function fixture(){
 const initial=createCompositionDocument(schema);initial.instances[initial.rootInstanceId].name='Opening title';
 const document=editCompositionMarkers(initial,schema,{operation:'upsert',expectedRevision:initial.revision,markers:[{id:'note',timeSpace:'project',start:1,label:'Change title',target:{kind:'instance',instanceId:initial.rootInstanceId}}]});
 return {document,marker:listCompositionMarkers(document,schema)[0],instanceId:initial.rootInstanceId};
}

it('only reveals a layer from the hover bubble, preserving normal marker click behavior',()=>{
 vi.useFakeTimers();
 const {marker,instanceId}=fixture(),select=vi.fn(),open=vi.fn(),reveal=vi.fn();
 const ui=render(<UiProvider><TimeMarkerLane markers={[marker]} selected={[]} view={{width:300,pixelsPerSecond:100,scroll:0}} select={select} open={open} revealLayer={reveal} layerNames={new Map([[instanceId,'Opening title']])}/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'Change title · 1 s'}));
 expect(select).toHaveBeenCalledWith('note',1,false);expect(open).toHaveBeenCalled();expect(reveal).not.toHaveBeenCalled();
 const badge=ui.getByRole('button',{name:'关联图层：Opening title'});
 fireEvent.pointerEnter(badge);
 const bubble=ui.getByRole('dialog',{name:'关联图层'});
 expect(within(bubble).getByText('Opening title')).toBeTruthy();expect(bubble.textContent).not.toContain(instanceId);expect(reveal).not.toHaveBeenCalled();
 fireEvent.pointerLeave(badge);fireEvent.pointerEnter(bubble);
 act(()=>vi.advanceTimersByTime(200));
 expect(ui.getByRole('dialog',{name:'关联图层'})).toBeTruthy();
 fireEvent.click(within(bubble).getByRole('button',{name:'定位到时间线'}));
 expect(reveal).toHaveBeenCalledExactlyOnceWith({instanceId},1);expect(select).toHaveBeenCalledTimes(1);
});

it('offers no jump for a deleted association, while retaining its readable name',()=>{
 const {marker}=fixture(),reveal=vi.fn();
 const ui=render(<UiProvider><TimeMarkerLane markers={[marker]} selected={[]} view={{width:300,pixelsPerSecond:100,scroll:0}} select={vi.fn()} open={vi.fn()} revealLayer={reveal} layerNames={new Map()}/></UiProvider>);
 fireEvent.focus(ui.getByRole('button',{name:'关联图层：Opening title'}));
 expect(ui.getByText('关联图层已不存在')).toBeTruthy();expect(ui.queryByRole('button',{name:'定位到时间线'})).toBeNull();expect(reveal).not.toHaveBeenCalled();
});

it('does not create a marker when inspecting a badge with the Pro marker tool armed',()=>{
 const {document,marker,instanceId}=fixture(),add=vi.fn(),reveal=vi.fn(),select=vi.fn();
 const services:AiMarkerServices={active:true,locked:false,markers:[marker],selected:[],showCanvas:true,showTimeline:true,setShowCanvas:vi.fn(),setShowTimeline:vi.fn(),add,select,open:vi.fn(),leave:vi.fn(),commit:vi.fn(),error:vi.fn(),manage:vi.fn()};
 const renderMarkers=(view:{width:number;pixelsPerSecond:number;scroll:number})=><TimeMarkerLane markers={[marker]} selected={[]} view={view} select={select} open={vi.fn()} revealLayer={reveal} layerNames={new Map([[instanceId,'Opening title']])}/>;
 const props={document,schema,time:0,locked:false,seek:vi.fn(),renderMarkers};
 const ui=render(<UiProvider><AiMarkerProvider value={services}><CompositionTimeline {...props} view={createTimelineState({duration:3,fps:30,width:300,pixelsPerSecond:100})} move={vi.fn()}/></AiMarkerProvider></UiProvider>);
 const badge=ui.getByRole('button',{name:'关联图层：Opening title'});
 fireEvent.pointerDown(badge,{button:0});fireEvent.pointerEnter(badge);
 const jump=ui.getByRole('button',{name:'定位到时间线'});fireEvent.pointerDown(jump,{button:0});fireEvent.click(jump);
 expect(add).not.toHaveBeenCalled();expect(select).not.toHaveBeenCalled();expect(reveal).toHaveBeenCalledExactlyOnceWith({instanceId},1);
});

it('uses the clicked project occurrence when revealing a repeated source marker',()=>{
 const {marker,instanceId}=fixture(),reveal=vi.fn();
 const repeated={...marker,timeSpace:'source' as const,start:1,source:{instanceId,asset:{$asset:'tone',kind:'audio' as const,name:'Tone'},stream:0,duration:3},occurrences:[{start:1,end:1},{start:2,end:2}]};
 const ui=render(<UiProvider><TimeMarkerLane markers={[repeated]} selected={[]} view={{width:300,pixelsPerSecond:100,scroll:0}} select={vi.fn()} open={vi.fn()} revealLayer={reveal} layerNames={new Map([[instanceId,'Opening title']])}/></UiProvider>);
 fireEvent.focus(ui.getAllByRole('button',{name:'关联图层：Opening title'})[1]);
 fireEvent.click(ui.getByRole('button',{name:'定位到时间线'}));
 expect(reveal).toHaveBeenCalledExactlyOnceWith({instanceId},2);
});

it.each(['instance','parameter'] as const)('creates a %s annotation with the right time semantics and reveals only on creation',async kind=>{
 const document=createCompositionDocument(schema),instanceId=document.rootInstanceId;
 const session=createStudioSession(document,schema,'one',createPlaybackController({duration:3}));
 session.dispatch({type:'playback',operation:{type:'seek',time:.8}});
 const reveal=vi.fn(),seek=vi.fn(),command=vi.fn(async(body:Record<string,unknown>)=>({document:editCompositionMarkers(document,schema,body as any)}));
 const location:MarkerLocation={target:kind==='instance'?{kind,instanceId}:{kind,instanceId,parameter:'title'}};
 function App(){const markers=useTimeMarkers({document,schema,session,selected:[],locked:false,label:'Note',pause:vi.fn(),seek,error:vi.fn(),command,reveal});return <button onClick={()=>void markers.addMarker(location)}>Create</button>;}
 const ui=render(<App/>);fireEvent.click(ui.getByText('Create'));
 await waitFor(()=>expect(command).toHaveBeenCalledTimes(1));
 const update=(command.mock.calls[0][0].markers as Record<string,unknown>[])[0];
 expect(update.timeSpace).toBe(kind==='instance'?'project':'object');expect(update.start).toBe(kind==='instance'?.8:undefined);
 expect(reveal).toHaveBeenCalledExactlyOnceWith({instanceId,...(kind==='parameter'?{parameter:'title'}:{})},kind==='instance'?.8:undefined);
 ui.unmount();session.dispose();
});

it('reveals the parameter track after navigating to its next keyframe without dropping the key selection',()=>{
 const document=createCompositionDocument(schema),instanceId=document.rootInstanceId;
 const session=createStudioSession(document,schema,'one',createPlaybackController({duration:3})),reveal=vi.fn();
 const ui=render(<UiProvider><ParameterKeyframeNavigationProvider document={document} schema={schema} session={session} reveal={reveal}><ParameterKeyframeNavigation tracks={[{instanceId,parameter:'x',channel:'parameter'}]} label="X"><span>X</span></ParameterKeyframeNavigation></ParameterKeyframeNavigationProvider></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'下一个X关键帧'}));
 expect(session.read().selection.keys).toHaveLength(1);expect(session.read().playback.time).toBe(1);expect(session.read().markerInstanceId).toBe(instanceId);
 expect(reveal).toHaveBeenCalledExactlyOnceWith({instanceId,parameter:'x'},1);
 ui.unmount();session.dispose();
});
