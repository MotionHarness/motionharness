// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {UiProvider} from '@motionharness/ui/provider';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {AiMarkerProvider,type AiMarkerServices,sameMarkerFrame} from '../src/studio/ai-markers.js';
import {AiMarkerTarget} from '../src/components/timeline/AiMarkerTarget.js';
import {CanvasMarkers} from '../src/components/canvas/CanvasMarkers.js';
import {CanvasStage} from '../src/studio/CanvasStage.js';
import {TimeMarkerEditor} from '../src/components/timeline/TimeMarkerEditor.js';
import {createCanvasMarkerDrag} from '../src/studio/canvas-marker-drag.js';
import {MarkerRegion} from '../src/components/markers/MarkerRegion.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {TimeRemapPanel} from '../src/components/timeline/TimeRemapPanel.js';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {CompositionTimeline} from '../src/studio/CompositionTimeline.js';
import {createTimelineState} from '../src/studio/timeline.js';
import {RetimeControls} from '../src/components/timeline/RetimeControls.js';
import {useState} from 'react';
import {LayerTree} from '../src/components/layers/LayerTree.js';
import {instanceTree} from '../src/studio/instance-tree.js';
import {ProWorkflowProvider} from '../src/components/workspace/pro-workflow-feature.js';

const composition=defineComposition({id:'ai-markers',component:defineComponent({id:'root',parameters:{title:field.text({default:'Title',label:'Title'}),progress:field.number({default:0,label:'Progress'})},component:()=>null}),width:200,height:100,fps:30,duration:3});
const schema=discoverComposition(composition);
function fixture(){
 const initial=createCompositionDocument(schema),instanceId=initial.rootInstanceId;
 const document=editCompositionMarkers(initial,schema,{operation:'upsert',expectedRevision:initial.revision,markers:[
  {id:'object',timeSpace:'object',label:'Title request',notes:'Original instruction',target:{kind:'parameter',instanceId,parameter:'title'},origin:'user'},
  {id:'canvas',timeSpace:'project',start:1,label:'Monitor request',anchor:{x:50,y:40},target:{kind:'instance',instanceId},origin:'user'},
  {id:'second',timeSpace:'project',start:1.01,label:'Second point',anchor:{x:80,y:60},origin:'agent'},
 ]});
 return {document,instanceId};
}
function services(document:ReturnType<typeof fixture>['document'],overrides:Partial<AiMarkerServices>={},markerSchema=schema):AiMarkerServices{
 return {active:false,locked:false,markers:listCompositionMarkers(document,markerSchema),selected:[],showCanvas:true,showTimeline:true,setShowCanvas:vi.fn(),setShowTimeline:vi.fn(),add:vi.fn(async()=>{}),select:vi.fn(),open:vi.fn(),leave:vi.fn(),commit:vi.fn(async()=>{}),error:vi.fn(),manage:vi.fn(),...overrides};
}
function layerFixture(){
 const layer=defineComponent({id:'layer',parameters:{title:field.text({default:'Title',label:'Title'})},component:()=>null});
 const root=defineComponent({id:'scene',parameters:{layers:field.componentList({label:'Layer',component:layer,initialItems:[{},{}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'scene-markers',component:root,width:200,height:100,fps:30,duration:3}));
 const initial=createCompositionDocument(schema),instanceId=instanceTree(initial,schema).children[0].id;
 const document=editCompositionMarkers(initial,schema,{operation:'upsert',expectedRevision:initial.revision,markers:[
  {id:'scene',timeSpace:'project',start:1.0758293982270388,label:'Scene region',anchor:{x:170,y:80},target:{kind:'instance',instanceId:initial.rootInstanceId},origin:'user'},
  {id:'layer',timeSpace:'project',start:1,label:'Layer point',anchor:{x:50,y:40},target:{kind:'instance',instanceId},origin:'user'},
  {id:'global',timeSpace:'project',start:1.5,label:'Global point',origin:'user'},
  {id:'object',timeSpace:'object',label:'Object note',target:{kind:'instance',instanceId},origin:'user'},
 ]});
 return {document,schema,instanceId};
}
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}});vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId=1;pointerType='mouse';});Object.defineProperties(HTMLElement.prototype,{setPointerCapture:{value:vi.fn(),configurable:true,writable:true},releasePointerCapture:{value:vi.fn(),configurable:true,writable:true},hasPointerCapture:{value:()=>false,configurable:true,writable:true}});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();for(const key of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])delete (HTMLElement.prototype as unknown as Record<string,unknown>)[key];});

it('removes deleted markers from interaction immediately and cancels their visual exit on undo or seek',()=>{
 vi.useFakeTimers();
 try{
  const {document}=fixture(),removed=editCompositionMarkers(document,schema,{operation:'remove',ids:['canvas'],expectedRevision:document.revision});
  const select=vi.fn(),renderCanvas=(value:typeof document,time=1)=><AiMarkerProvider value={services(value,{select})}><CanvasMarkers document={value} time={time} viewport={{x:0,y:0,scale:1}}/></AiMarkerProvider>;
  const ui=render(renderCanvas(document));
  ui.rerender(renderCanvas(removed));
  expect(ui.queryByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeNull();
  const trace=ui.container.querySelector('[data-leaving-marker-id="canvas"]')!;
  expect(trace.getAttribute('aria-hidden')).toBe('true');
  expect(trace.querySelector('.studio-marker-token-check')).toBeNull();
  fireEvent.click(trace);expect(select).not.toHaveBeenCalled();
  ui.rerender(renderCanvas(document));
  expect(ui.container.querySelector('[data-leaving-marker-id]')).toBeNull();
  expect(ui.getByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeTruthy();
  ui.rerender(renderCanvas(removed));
  act(()=>vi.advanceTimersByTime(601));
  expect(ui.container.querySelector('[data-leaving-marker-id]')).toBeNull();
  ui.rerender(renderCanvas(document));ui.rerender(renderCanvas(removed));ui.rerender(renderCanvas(removed,2));
  expect(ui.container.querySelector('[data-leaving-marker-id]')).toBeNull();
 }finally{vi.useRealTimers();}
});

it('exits after one annotation and consumes that click without activating the underlying control',()=>{
 const {document,instanceId}=fixture(),add=vi.fn<AiMarkerServices['add']>(async()=>{}),action=vi.fn();
 function App(){
  const [active,setActive]=useState(true);
  return <UiProvider><AiMarkerProvider value={services(document,{active,add:async(...args)=>{setActive(false);await add(...args);}})}><output>{active?'Armed':'Selection'}</output><AiMarkerTarget target={{kind:'parameter',instanceId,parameter:'title'}}><button onClick={action}>Edit title</button></AiMarkerTarget></AiMarkerProvider></UiProvider>;
 }
 const ui=render(<App/>),control=ui.getByRole('button',{name:'Edit title'});
 fireEvent.pointerDown(control,{button:0});expect(ui.getByText('Selection')).toBeTruthy();fireEvent.click(control);
 expect(add).toHaveBeenCalledTimes(1);expect(action).not.toHaveBeenCalled();
 fireEvent.pointerDown(control,{button:0});fireEvent.click(control);
 expect(add).toHaveBeenCalledTimes(1);expect(action).toHaveBeenCalledTimes(1);
});

it('the Pro timeline adds one mark per activation and subsequent clicks navigate normally',()=>{
 const {document}=fixture(),add=vi.fn<AiMarkerServices['add']>(async()=>{}),seek=vi.fn();
 function App(){
  const [active,setActive]=useState(true),api=services(document,{active,add:async(...args)=>{setActive(false);await add(...args);}});
  return <StudioThemeProvider><AiMarkerProvider value={api}><button onClick={()=>setActive(true)}>Arm again</button><CompositionTimeline document={document} schema={schema} time={0} seek={seek} move={vi.fn()} view={createTimelineState({duration:3,fps:30,width:300,pixelsPerSecond:100})}/></AiMarkerProvider></StudioThemeProvider>;
 }
 const ui=render(<App/>),ruler=ui.getByRole('slider',{name:'Timeline position'});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(20,0,300,100));
 Object.assign(ruler,{setPointerCapture:vi.fn(),hasPointerCapture:()=>false,releasePointerCapture:vi.fn()});
 fireEvent.pointerDown(ruler,{button:0,clientX:120});fireEvent.click(ruler);
 expect(add).toHaveBeenCalledTimes(1);expect(seek).not.toHaveBeenCalled();
 fireEvent.pointerDown(ruler,{button:0,clientX:160});fireEvent.pointerUp(ruler,{button:0,clientX:160});fireEvent.click(ruler);
 expect(add).toHaveBeenCalledTimes(1);expect(seek).toHaveBeenCalled();
 fireEvent.click(ui.getByRole('button',{name:'Arm again'}));fireEvent.pointerDown(ruler,{button:0,clientX:180});fireEvent.click(ruler);
 expect(add).toHaveBeenCalledTimes(2);
});

it('time and speed controls create a native timing target without editing speed',()=>{
 const {document,instanceId}=fixture(),api=services(document,{active:true}),commit=vi.fn();
 const ui=render(<UiProvider><AiMarkerProvider value={api}><TimeRemapPanel document={document} schema={schema} instanceId={instanceId} locked={false} commit={commit}/></AiMarkerProvider></UiProvider>);
 fireEvent.pointerDown(ui.getByRole('spinbutton',{name:'播放速度'}),{button:0});
 expect(api.add).toHaveBeenCalledWith({target:{kind:'timing',instanceId,channel:'time-remap'}},expect.anything());
 expect(commit).not.toHaveBeenCalled();
});

it('right-click speed annotations retain the menu time while the annotation tool is active',async()=>{
 const {document,instanceId}=fixture(),api=services(document,{active:true}),commit=vi.fn();
 const ui=render(<UiProvider><AiMarkerProvider value={api}><RetimeControls document={document} schema={schema} instanceId={instanceId} view={{width:300,pixelsPerSecond:100,scroll:0}} time={1} locked={false} commit={commit}/></AiMarkerProvider></UiProvider>);
 const host=ui.getByLabelText('片段速度');vi.spyOn(host,'getBoundingClientRect').mockReturnValue(new DOMRect(20,0,300,40));
 fireEvent.contextMenu(host,{clientX:120,clientY:20});const item=await ui.findByRole('menuitem',{name:'添加 AI 标记'});
 fireEvent.pointerDown(item,{button:0,clientX:150,clientY:70});fireEvent.click(item);
 expect(api.add).toHaveBeenCalledExactlyOnceWith({time:1,target:{kind:'timing',instanceId,channel:'time-remap'}},expect.anything());expect(commit).not.toHaveBeenCalled();
});


it('the Pro timeline shows timed layer annotations on both the ruler and their own row',async()=>{
 const {document,schema,instanceId}=layerFixture();
 const session={read:()=>({selection:{instances:[],keys:[],markers:[]},playback:{time:0}}),dispatch:vi.fn()} as any;
 function App(){
  const markers=useTimeMarkers({document,schema,session,selected:[],locked:false,label:'Note',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:vi.fn()});
  const props={document,schema,time:0,seek:vi.fn(),renderMarkers:markers.renderProjectMarkers,renderInstanceMarkers:(id:string,view:Parameters<typeof markers.renderMarkerLane>[0])=>markers.renderMarkerLane(view,id)};
  return <CompositionTimeline {...props} move={vi.fn()} hiddenInstances={[document.rootInstanceId]} view={createTimelineState({duration:3,fps:30,width:600,pixelsPerSecond:200})}/>;
 }
 const ui=render(<StudioThemeProvider><App/></StudioThemeProvider>);
 const lane=ui.getByTestId(`timeline-${instanceId}`);
 const ruler=ui.container.querySelector<HTMLElement>('.studio-timeline-ruler-wrap')!;
 await waitFor(()=>expect(ruler.querySelector('[data-time-marker-id="scene"]')).toBeTruthy());
 expect(within(lane).getByRole('button',{name:'Layer point · 1 s'})).toBeTruthy();
 expect(within(ruler).getByRole('button',{name:'Layer point · 1 s'})).toBeTruthy();
 expect(within(ruler).getByRole('button',{name:'Global point · 1.5 s'})).toBeTruthy();
 expect(ui.queryByTestId(`timeline-${document.rootInstanceId}`)).toBeNull();
 expect(ui.container.querySelector('[data-time-marker-id="object"]')).toBeNull();
 expect(document.timeMarkers?.scene.target).toEqual({kind:'instance',instanceId:document.rootInstanceId});
});

it('keeps the ruler copy when hiding or restoring a layer without changing saved notes',()=>{
 const {document,schema,instanceId}=layerFixture(),before=structuredClone(document);
 const session={read:()=>({selection:{instances:[],keys:[],markers:[]},playback:{time:0}}),dispatch:vi.fn()} as any;
 function App({hidden}:{hidden:readonly string[]}){
  const markers=useTimeMarkers({document,schema,session,selected:[],hiddenTimelineInstances:hidden,locked:false,label:'Note',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:vi.fn()});
  return <CompositionTimeline document={document} schema={schema} time={0} seek={vi.fn()} move={vi.fn()} hiddenInstances={[document.rootInstanceId,...hidden]} view={createTimelineState({duration:3,fps:30,width:600,pixelsPerSecond:200})} renderMarkers={markers.renderProjectMarkers} renderInstanceMarkers={(id,view)=>markers.renderMarkerLane(view,id)}/>;
 }
 const show=(hidden:readonly string[])=> <StudioThemeProvider><App hidden={hidden}/></StudioThemeProvider>;
 const ui=render(show([]));
 expect(ui.getByTestId(`timeline-${instanceId}`).querySelector('[data-time-marker-id="layer"]')).toBeTruthy();
 ui.rerender(show([instanceId]));
 expect(ui.queryByTestId(`timeline-${instanceId}`)).toBeNull();
 expect(ui.container.querySelector('.studio-timeline-ruler-wrap [data-time-marker-id="layer"]')).toBeTruthy();
 ui.rerender(show([]));
 expect(ui.getByTestId(`timeline-${instanceId}`).querySelector('[data-time-marker-id="layer"]')).toBeTruthy();
 expect(ui.container.querySelector('.studio-timeline-ruler-wrap [data-time-marker-id="layer"]')).toBeTruthy();
 expect(ui.container.querySelectorAll('[data-time-marker-id="layer"]')).toHaveLength(2);
 expect(document).toEqual(before);
});
it('keeps annotations on the ruler when their logical row is absent from the current timeline view',()=>{
 const {document,schema,instanceId}=layerFixture(),before=structuredClone(document);
 const session={read:()=>({selection:{instances:[],keys:[],markers:[]},playback:{time:0}}),dispatch:vi.fn()} as any;
 function App({visible}:{visible:ReadonlySet<string>}){
  const markers=useTimeMarkers({document,schema,session,selected:[],locked:false,label:'Note',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:vi.fn()});
  const view={width:600,pixelsPerSecond:200,scroll:0};
  return <UiProvider><div data-testid="ruler">{markers.renderProjectMarkers?.(view,visible)}</div><div data-testid="row">{markers.renderMarkerLane(view,instanceId,visible)}</div></UiProvider>;
 }
 const ui=render(<App visible={new Set()}/>);
 expect(ui.getByTestId('ruler').querySelector('[data-time-marker-id="layer"]')).toBeTruthy();
 expect(ui.getByTestId('row').querySelector('[data-time-marker-id="layer"]')).toBeNull();
 ui.rerender(<App visible={new Set([instanceId])}/>);
 expect(ui.getByTestId('row').querySelector('[data-time-marker-id="layer"]')).toBeTruthy();
 expect(ui.getByTestId('ruler').querySelector('[data-time-marker-id="layer"]')).toBeTruthy();
 expect(ui.container.querySelector('[data-time-marker-id="object"]')).toBeNull();
 expect(document).toEqual(before);
});
it('shows a hidden layer annotation in temporary search results without changing membership or saved notes',()=>{
 const {document,schema,instanceId}=layerFixture(),before=structuredClone(document);
 const session={read:()=>({selection:{instances:[],keys:[],markers:[]},playback:{time:0}}),dispatch:vi.fn()} as any;
 function App(){
  const hidden=[document.rootInstanceId,instanceId];
  const markers=useTimeMarkers({document,schema,session,selected:[],hiddenTimelineInstances:hidden,locked:false,label:'Note',pause:vi.fn(),seek:vi.fn(),error:vi.fn(),command:vi.fn()});
  return <CompositionTimeline document={document} schema={schema} time={0} seek={vi.fn()} move={vi.fn()} hiddenInstances={hidden} view={createTimelineState({duration:3,fps:30,width:600,pixelsPerSecond:200})} renderMarkers={markers.renderProjectMarkers} renderInstanceMarkers={(id,view,visible,includeHidden)=>markers.renderMarkerLane(view,id,visible,includeHidden)}/>;
 }
 const ui=render(<StudioThemeProvider><App/></StudioThemeProvider>);
 expect(ui.queryByTestId(`timeline-${instanceId}`)).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'搜索图层'}));
 fireEvent.change(ui.getByRole('textbox',{name:'搜索图层或属性'}),{target:{value:instanceId}});
 expect(ui.getByTestId(`timeline-${instanceId}`).querySelector('[data-time-marker-id="layer"]')).toBeTruthy();
 fireEvent.click(ui.getByRole('button',{name:'清除全部条件'}));
 expect(ui.queryByTestId(`timeline-${instanceId}`)).toBeNull();
 expect(ui.container.querySelector('.studio-timeline-ruler-wrap [data-time-marker-id="layer"]')).toBeTruthy();
 expect(document).toEqual(before);expect(session.dispatch).not.toHaveBeenCalled();
});

it('does not remap all annotation rows on each playhead tick',()=>{
 const {document,schema}=layerFixture(),renderInstanceMarkers=vi.fn(()=>null);
 const props={document,schema,time:0,seek:vi.fn(),move:vi.fn(),hiddenInstances:[document.rootInstanceId],renderInstanceMarkers,view:createTimelineState({duration:3,fps:30,width:600,pixelsPerSecond:200})};
 const ui=render(<StudioThemeProvider><CompositionTimeline {...props}/></StudioThemeProvider>),calls=renderInstanceMarkers.mock.calls.length;
 expect(calls).toBeGreaterThan(0);
 ui.rerender(<StudioThemeProvider><CompositionTimeline {...props} time={1}/></StudioThemeProvider>);
 expect(renderInstanceMarkers).toHaveBeenCalledTimes(calls);
});

it('does not display badges in the layer list and still lets the annotation tool target that layer',()=>{
 const {document,schema,instanceId}=layerFixture(),api=services(document,{active:true},schema),select=vi.fn();
 const ui=render(<UiProvider><AiMarkerProvider value={api}><LayerTree document={document} schema={schema} selected={[]} select={select} locked={false} commit={vi.fn()}/></AiMarkerProvider></UiProvider>);
 expect(api.markers.filter(marker=>marker.target?.kind==='instance'&&marker.target.instanceId===instanceId)).toHaveLength(2);
 expect(ui.container.querySelector('[data-time-marker-id]')).toBeNull();
 const row=ui.getByRole('button',{name:'Layer 1'});
 fireEvent.pointerDown(row,{button:0});fireEvent.click(row);
 expect(api.add).toHaveBeenCalledExactlyOnceWith({target:{kind:'instance',instanceId}},expect.anything());
 expect(select).not.toHaveBeenCalled();
});

it('the annotation tool captures a semantic target without executing the underlying control',()=>{
 const {document,instanceId}=fixture(),api=services(document,{active:true}),action=vi.fn();
 const ui=render(<UiProvider><AiMarkerProvider value={api}><AiMarkerTarget target={{kind:'parameter',instanceId,parameter:'title'}}><button onClick={action}>Change title</button></AiMarkerTarget></AiMarkerProvider></UiProvider>);
 const control=ui.getByRole('button',{name:'Change title'});fireEvent.pointerDown(control,{button:0});fireEvent.click(control);
 expect(api.add).toHaveBeenCalledWith({target:{kind:'parameter',instanceId,parameter:'title'}},expect.anything());expect(action).not.toHaveBeenCalled();
 expect(ui.getByRole('button',{name:'编辑 AI 标记：Title request'})).toBeTruthy();
});

it('right-click annotation works without enabling the tool',async()=>{
 const {document,instanceId}=fixture(),api=services(document);
 const ui=render(<UiProvider><AiMarkerProvider value={api}><AiMarkerTarget target={{kind:'instance',instanceId}}><span>Layer</span></AiMarkerTarget></AiMarkerProvider></UiProvider>);
 fireEvent.contextMenu(ui.getByText('Layer'),{clientX:70,clientY:30});fireEvent.click(await ui.findByRole('menuitem',{name:'添加 AI 标记'}));
 expect(api.add).toHaveBeenCalledWith({target:{kind:'instance',instanceId}},expect.anything());
});

it('monitor annotations use the presented frame and invert the viewport transform',()=>{
 const {document,instanceId}=fixture(),api=services(document,{active:true}),commit=vi.fn();
 const ui=render(<StudioThemeProvider><AiMarkerProvider value={api}><CanvasStage document={document} schema={schema} time={2} annotationTime={1.1} buildId="b" viewport={{x:10,y:20,scale:2}} stageSize={{width:500,height:300}} pause={vi.fn()} commit={commit} reportError={vi.fn()}>{()=> <div data-mh-owner={instanceId}>Painted object</div>}</CanvasStage></AiMarkerProvider></StudioThemeProvider>);
 vi.spyOn(ui.getByTestId('composition-stage'),'getBoundingClientRect').mockReturnValue(new DOMRect(30,40,500,300));
 fireEvent.pointerDown(ui.getByText('Painted object'),{button:0,clientX:140,clientY:140});
 fireEvent.pointerUp(ui.getByText('Painted object'),{button:0,clientX:140,clientY:140});
 expect(api.add).toHaveBeenCalledWith({time:1.1,anchor:{x:50,y:40},candidateTarget:{kind:'instance',instanceId}},expect.anything());expect(commit).not.toHaveBeenCalled();
});

it('keeps split editor controls interactive while continuous Pro picking stays active',async()=>{
 vi.stubGlobal('CSS',{escape:(value:string)=>value});
 const {document}=fixture(),placed=listCompositionMarkers(document,schema)[1];
 if(placed.timeSpace!=='project')throw new Error('Expected a placed marker in this fixture');
 const split={...placed,intent:{kind:'pro-edit' as const}},api=services(document,{active:true,markers:[split]}),remove=vi.fn(),save=vi.fn();
 const ui=render(<StudioThemeProvider><ProWorkflowProvider projectType="pro" marking markers={{[split.id]:split}} locked={false} request={vi.fn()} onMarkingChange={vi.fn()} onDiscard={vi.fn()}
  editor={{id:split.id,close:vi.fn(),render:()=><><textarea aria-label="Split request"/><button onClick={save}>Save split</button><button onClick={remove}><span>Remove split</span></button></>}}>
  <AiMarkerProvider value={api}><CanvasStage document={document} schema={schema} time={1} annotationTime={1} buildId="b" viewport={{x:0,y:0,scale:1}} pause={vi.fn()} commit={vi.fn()} reportError={vi.fn()}>{()=> <div>Picture</div>}</CanvasStage></AiMarkerProvider>
 </ProWorkflowProvider></StudioThemeProvider>);
 for(const control of [await ui.findByRole('textbox',{name:'Split request'}),ui.getByText('Save split'),ui.getByText('Remove split')]){
  expect(fireEvent.pointerDown(control,{button:0,clientX:50,clientY:40})).toBe(true);
  fireEvent.pointerUp(control,{button:0,clientX:50,clientY:40});fireEvent.click(control);
 }
 expect(save).toHaveBeenCalledOnce();expect(remove).toHaveBeenCalledOnce();expect(api.add).not.toHaveBeenCalled();
 expect(fireEvent.contextMenu(ui.getByRole('textbox',{name:'Split request'}))).toBe(true);
 const picture=ui.getByText('Picture');fireEvent.pointerDown(picture,{button:0,clientX:80,clientY:60});fireEvent.pointerUp(picture,{button:0,clientX:80,clientY:60});
 expect(api.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({anchor:{x:80,y:60}}),expect.anything());
});

it('reopens saved canvas marks instead of creating another mark while picking',()=>{
 const {document}=fixture(),api=services(document,{active:true});
 const ui=render(<StudioThemeProvider><AiMarkerProvider value={api}><CanvasStage document={document} schema={schema} time={1} annotationTime={1} buildId="b" pause={vi.fn()} commit={vi.fn()} reportError={vi.fn()}>{()=>null}</CanvasStage></AiMarkerProvider></StudioThemeProvider>);
 const mark=ui.getByRole('button',{name:'编辑 AI 标记：Monitor request'});fireEvent.pointerDown(mark,{button:0,clientX:50,clientY:40});fireEvent.pointerUp(mark,{button:0,clientX:50,clientY:40});fireEvent.click(mark);
 expect(api.open).toHaveBeenCalledWith('canvas',expect.anything());expect(api.add).not.toHaveBeenCalled();
});

it('monitor visibility follows frame intervals and viewport coordinates without floating point equality',()=>{
 const {document}=fixture(),api=services(document);
 const show=(time:number)=> <AiMarkerProvider value={api}><CanvasMarkers document={document} time={time} viewport={{x:10,y:20,scale:2}}/></AiMarkerProvider>;
 const ui=render(show(1.025));const pin=ui.getByRole('button',{name:'编辑 AI 标记：Monitor request'});
 expect(pin.style.left).toBe('110px');expect(pin.style.top).toBe('100px');
 expect(sameMarkerFrame(1,1.025,30)).toBe(true);ui.rerender(show(1.034));expect(ui.queryByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeNull();
 ui.rerender(<AiMarkerProvider value={{...api,showCanvas:false}}><CanvasMarkers document={document} time={1} viewport={{x:0,y:0,scale:1}}/></AiMarkerProvider>);expect(ui.queryByRole('button')).toBeNull();
 expect(document.timeMarkers?.canvas).toBeTruthy();
});

it('keeps a ranged point annotation visible throughout its duration and after seeking backwards',()=>{
 const initial=fixture().document,document=editCompositionMarkers(initial,schema,{operation:'upsert',markers:[{id:'canvas',end:2}],expectedRevision:initial.revision}),api=services(document);
 const show=(time:number)=><AiMarkerProvider value={api}><CanvasMarkers document={document} time={time} viewport={{x:0,y:0,scale:1}}/></AiMarkerProvider>;
 const ui=render(show(1.5));
 expect(ui.getByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeTruthy();
 ui.rerender(show(2.01));expect(ui.queryByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeNull();
 ui.rerender(show(1.25));expect(ui.getByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeTruthy();
 ui.rerender(show(.99));expect(ui.queryByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeNull();
});

it('monitor picking also accounts for an editor embedded at a different CSS scale',()=>{
 const {document,instanceId}=fixture(),api=services(document,{active:true});
 const ui=render(<StudioThemeProvider><AiMarkerProvider value={api}><CanvasStage document={document} schema={schema} time={2} annotationTime={1.1} buildId="b" viewport={{x:10,y:20,scale:2}} stageSize={{width:1000,height:600}} pause={vi.fn()} commit={vi.fn()} reportError={vi.fn()}>{()=> <div data-mh-owner={instanceId}>Scaled object</div>}</CanvasStage></AiMarkerProvider></StudioThemeProvider>);
 const stage=ui.getByTestId('composition-stage');
 vi.spyOn(stage,'getBoundingClientRect').mockReturnValue(new DOMRect(30,40,500,300));
 Object.defineProperty(stage,'clientWidth',{value:1000,configurable:true});Object.defineProperty(stage,'clientHeight',{value:600,configurable:true});
 fireEvent.pointerDown(ui.getByText('Scaled object'),{button:0,clientX:140,clientY:140});
 fireEvent.pointerUp(ui.getByText('Scaled object'),{button:0,clientX:140,clientY:140});
 expect(api.add).toHaveBeenCalledWith({time:1.1,anchor:{x:105,y:90},candidateTarget:{kind:'instance',instanceId}},expect.anything());
});

it('drags a normalized pixel region in the presented frame without activating scene controls',()=>{
 const {document,instanceId}=fixture(),api=services(document,{active:true,creationColor:'#ff3c38'}),commit=vi.fn();
 const ui=render(<StudioThemeProvider><AiMarkerProvider value={api}><CanvasStage document={document} schema={schema} time={2} annotationTime={1.1} buildId="b" viewport={{x:10,y:20,scale:2}} stageSize={{width:500,height:300}} pause={()=>{}} commit={commit} reportError={()=>{}}>{()=> <div data-mh-owner={instanceId}>Region target</div>}</CanvasStage></AiMarkerProvider></StudioThemeProvider>);
 vi.spyOn(ui.getByTestId('composition-stage'),'getBoundingClientRect').mockReturnValue(new DOMRect(30,40,500,300));
 const target=ui.getByText('Region target');fireEvent.pointerDown(target,{button:0,clientX:140,clientY:140});fireEvent.pointerMove(target,{clientX:240,clientY:200});
 const region=ui.container.querySelector('[data-marker-region="draft"]') as HTMLElement;
 expect(region.style.width).toBe('100px');expect(region.style.height).toBe('60px');expect(api.add).not.toHaveBeenCalled();
 fireEvent.pointerUp(target,{clientX:240,clientY:200});
 expect(api.add).toHaveBeenCalledWith({time:1.1,anchor:{x:50,y:40,width:50,height:30},candidateTarget:{kind:'instance',instanceId}},expect.anything());expect(commit).not.toHaveBeenCalled();
});

it('withdraws the anticipating marker when playback is paused before its frame',()=>{
 vi.useFakeTimers();
 try{
  const {document}=fixture(),api=services(document),show=(playing:boolean)=><AiMarkerProvider value={api}><CanvasMarkers document={document} time={.85} playing={playing} viewport={{x:0,y:0,scale:1}}/></AiMarkerProvider>;
  const ui=render(show(true));expect(ui.container.querySelector('[data-time-marker-id="canvas"]')?.getAttribute('data-marker-motion')).toBe('enter');
  ui.rerender(show(false));const ghost=ui.container.querySelector('[data-leaving-marker-id="canvas"]');expect(ghost?.classList.contains('studio-marker-withdraw')).toBe(true);expect(ghost?.getAttribute('aria-hidden')).toBe('true');
  act(()=>vi.advanceTimersByTime(241));expect(ui.container.querySelector('[data-leaving-marker-id]')).toBeNull();expect(ui.queryByRole('button',{name:'编辑 AI 标记：Monitor request'})).toBeNull();
 }finally{vi.useRealTimers();}
});

it('group movement clamps the whole selection and preserves both semantic targets and spacing',()=>{
 const {document}=fixture(),markers=listCompositionMarkers(document,schema);
 const drag=createCanvasMarkerDrag(document,markers,[{id:'canvas'},{id:'second'}],'canvas'),updates=drag.move(500,500);
 expect(updates.map(update=>update.anchor)).toEqual([{x:170,y:80},{x:200,y:100}]);expect(updates.every(update=>update.target===undefined)).toBe(true);
 expect(()=>createCanvasMarkerDrag(document,markers,[{id:'canvas'},{id:'object'}],'canvas')).toThrow(/同一帧/);
});
it('fades a cancelled region without leaving an interactive overlay or retaining it after the quick exit',()=>{
 vi.useFakeTimers();
 try{
  const viewport={x:0,y:0,scale:1},anchor={x:20,y:30,width:90,height:50};
  const ui=render(<MarkerRegion anchor={anchor} viewport={viewport} color="#169cff"/>);
  ui.rerender(<MarkerRegion viewport={viewport} color="#169cff"/>);
  const region=ui.container.querySelector('.studio-marker-region-leaving');expect(region?.getAttribute('aria-hidden')).toBe('true');
  expect(ui.container.querySelector('button')).toBeNull();
  act(()=>vi.advanceTimersByTime(121));expect(ui.container.querySelector('.studio-marker-region')).toBeNull();
 }finally{vi.useRealTimers();}
});
it('moving a region clamps its full bounds and retains its pixel dimensions',()=>{
 const {document}=fixture(),marker={id:'region',label:'Region',timeSpace:'project' as const,start:1,anchor:{x:20,y:30,width:90,height:50},stale:false,occurrences:[]};
 expect(createCanvasMarkerDrag(document,[marker],[],'region').move(500,-500)).toEqual([{id:'region',anchor:{x:110,y:0,width:90,height:50}}]);
});

it('object notes have no invented time field and auto-delete is saved without deleting immediately',async()=>{
 let {document}=fixture();const close=vi.fn();
 const ui=render(<UiProvider><TimeMarkerEditor document={document} schema={schema} composition={composition} target={{id:'object'}} time={1} locked={false} resources={{} as any} preview={vi.fn()} select={vi.fn()} close={close} command={async(_,body)=>{document=editCompositionMarkers(document,schema,body as any);return {document};}}/></UiProvider>);
 expect(ui.queryByLabelText('AI 标记时间')).toBeNull();expect(ui.getByText('修改目标')).toBeTruthy();
 fireEvent.click(ui.getByRole('checkbox',{name:'保留'}));
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document.timeMarkers?.object.onResolve).toBe('delete');expect(document.timeMarkers?.object.notes).toBe('Original instruction');
 expect(document.timeMarkers?.object.completion).toBeUndefined();
});

it('conflicting note updates preserve the local draft and prevent an outside save from overwriting them',async()=>{
 let {document}=fixture();const command=vi.fn(async()=>({document})),close=vi.fn();
 const show=()=> <UiProvider><TimeMarkerEditor document={document} schema={schema} composition={composition} target={{id:'object'}} time={1} locked={false} resources={{} as any} preview={vi.fn()} select={vi.fn()} close={close} command={command}/></UiProvider>;
 const ui=render(show());fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Local draft'}});
 document=editCompositionMarkers(document,schema,{operation:'upsert',markers:[{id:'object',notes:'New instruction from another editor'}],expectedRevision:document.revision});ui.rerender(show());
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('Local draft');fireEvent.click(ui.getByRole('button',{name:'保存'}));
 expect(command).not.toHaveBeenCalled();expect(close).not.toHaveBeenCalled();expect(ui.getByRole('alert')).toBeTruthy();
 fireEvent.click(ui.getByRole('button',{name:'载入最新 AI 标记'}));
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('New instruction from another editor');
});

it('completed instructions show their independent Agent status and can be reopened',async()=>{
 let {document}=fixture();document=editCompositionMarkers(document,schema,{operation:'complete',completions:[{id:'object',requestVersion:document.timeMarkers!.object.requestVersion!,summary:'Title updated and checked'}],expectedRevision:document.revision});
 const show=()=> <UiProvider><TimeMarkerEditor document={document} schema={schema} composition={composition} target={{id:'object'}} time={1} locked={false} resources={{} as any} preview={vi.fn()} select={vi.fn()} close={vi.fn()} command={async(_,body)=>{document=editCompositionMarkers(document,schema,body as any);return {document};}}/></UiProvider>;
 const ui=render(show());expect(ui.getByText('Agent 已修改')).toBeTruthy();expect(ui.getByText('Title updated and checked')).toBeTruthy();expect(ui.queryByText('Agent 创建')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'重新设为待处理'}));await waitFor(()=>expect(document.timeMarkers?.object.completion).toBeUndefined());ui.rerender(show());expect(ui.queryByText('Agent 已修改')).toBeNull();
});

it('keeps visibility controls and labeled management inside color settings without losing the type draft',()=>{
 const {document}=fixture(),command=vi.fn(async()=>({document}));
 function Settings(){
  const [showCanvas,setShowCanvas]=useState(true),[showTimeline,setShowTimeline]=useState(true);
  const api=services(document,{showCanvas,setShowCanvas,showTimeline,setShowTimeline});
  return <UiProvider><AiMarkerProvider value={api}><TimeMarkerEditor target={{view:'settings'}} document={document} schema={schema} composition={composition}
   time={1} locked={false} resources={{} as any} preview={vi.fn()} select={vi.fn()} close={vi.fn()} command={command}/></AiMarkerProvider></UiProvider>;
 }
 const ui=render(<Settings/>);
 expect(ui.getByRole('button',{name:'AI 标记管理'}).textContent).toBe('AI 标记管理');
 fireEvent.change(ui.getByRole('textbox',{name:'AI 标记类型名称'}),{target:{value:'需要修改'}});
 const timeline=ui.getByRole('checkbox',{name:'显示时间线 AI 标记'}),canvas=ui.getByRole('checkbox',{name:'显示画面 AI 标记'});
 expect(timeline.getAttribute('aria-checked')).toBe('true');
 fireEvent.click(timeline);fireEvent.click(canvas);
 expect(timeline.getAttribute('aria-checked')).toBe('false');expect(canvas.getAttribute('aria-checked')).toBe('false');
 expect((ui.getByRole('textbox',{name:'AI 标记类型名称'}) as HTMLInputElement).value).toBe('需要修改');
 expect(command).not.toHaveBeenCalled();
 fireEvent.click(timeline);expect(timeline.getAttribute('aria-checked')).toBe('true');
});
