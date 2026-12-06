// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {defineComponent,defineComposition,discoverComposition,field,type TransformValue} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
vi.mock('../src/studio/canvas-geometry.js',async importOriginal=>({...await importOriginal<object>(),parentLinear:()=>({a:1,b:0,c:0,d:1}),parentInverse:()=>({a:1,b:0,c:0,d:1}),assertLayerGeometry:()=>{}}));
import {CanvasStage} from '../src/studio/CanvasStage.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {MonitorNotice,MonitorNotices} from '../src/components/canvas/MonitorNotice.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
const schema=discoverComposition(defineComposition({id:'gesture',width:200,height:100,fps:30,duration:3,component:defineComponent({id:'box',parameters:{placement:field.transform({label:'Position',animatable:true})},component:()=>null})}));
beforeEach(()=>{
 vi.spyOn(HTMLElement.prototype,'getClientRects').mockImplementation(function(this:HTMLElement){return [this.getBoundingClientRect()] as unknown as DOMRectList;});
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])Object.defineProperty(HTMLElement.prototype,name,{configurable:true,value:vi.fn(()=>false)});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])delete (HTMLElement.prototype as any)[name];});
function fixture(){const document=createCompositionDocument(schema),commit=vi.fn(async(_edit:unknown)=>{}),reportError=vi.fn();const props={document,schema,time:0,buildId:'b',pause:vi.fn(),commit,reportError,children:(doc:typeof document)=><div data-testid="target" data-mh-layer={doc.rootInstanceId} data-mh-parameter="placement">{(doc.instances[doc.rootInstanceId].values.placement as TransformValue).x}</div>};return {document,commit,reportError,props};}
function start(){fireEvent.pointerDown(screen.getByTestId('target'),{button:0,pointerId:1,clientX:10,clientY:10});fireEvent.pointerMove(screen.getByTestId('composition-stage'),{pointerId:1,clientX:50,clientY:30});}
it('keeps portalled notice actions usable with active canvas annotation and hand gestures',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
 const {props,commit}=fixture(),action=vi.fn(),select=vi.fn(),viewport=vi.fn(),add=vi.fn();
 const markers:AiMarkerServices={active:true,locked:false,markers:[],selected:[],showCanvas:false,showTimeline:false,setShowCanvas:()=>{},setShowTimeline:()=>{},add,select:()=>{},open:()=>{},leave:()=>{},commit:async()=>{},error:()=>{},manage:()=>{}};
 render(<StudioThemeProvider persist={false}><AiMarkerProvider value={markers}><MonitorNotices>
  <CanvasStage {...props} viewport={{x:0,y:0,scale:1}} onSelect={select} onViewportChange={viewport}>{doc=><>{props.children(doc)}<MonitorNotice tone="error"><p>选择这段诊断</p><button onClick={action}>重试此任务</button></MonitorNotice></>}</CanvasStage>
 </MonitorNotices></AiMarkerProvider></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button',{name:'拖动画布视野'}));
 const diagnostic=screen.getByText('选择这段诊断');
 fireEvent.pointerDown(diagnostic,{button:0,pointerId:1,clientX:10,clientY:10});fireEvent.pointerMove(diagnostic,{pointerId:1,clientX:50,clientY:30});fireEvent.pointerUp(diagnostic,{pointerId:1});
 const retry=screen.getByRole('button',{name:'重试此任务'});
 fireEvent.pointerDown(retry,{button:0,pointerId:1,clientX:10,clientY:10});fireEvent.pointerMove(retry,{pointerId:1,clientX:50,clientY:30});fireEvent.pointerUp(retry,{pointerId:1});fireEvent.click(retry);
 expect(action).toHaveBeenCalledOnce();expect(select).not.toHaveBeenCalled();expect(viewport).not.toHaveBeenCalled();expect(add).not.toHaveBeenCalled();expect(commit).not.toHaveBeenCalled();
});
it('previews without persistence and Escape discards the entire gesture',()=>{
 const {document,commit,props}=fixture(),before=JSON.stringify(document);render(<CanvasStage {...props}/>);start();expect(screen.getByTestId('target').textContent).toBe('40');expect(commit).not.toHaveBeenCalled();expect(JSON.stringify(document)).toBe(before);
 fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});expect(commit).not.toHaveBeenCalled();expect(screen.getByTestId('target').textContent).toBe('0');
});
it('commits once at release using the captured version; changed versions cancel before release',async()=>{
 const {document,commit,props,reportError}=fixture();const view=render(<CanvasStage {...props}/>);start();fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});await waitFor(()=>expect(commit).toHaveBeenCalledOnce());expect(commit.mock.calls[0][0]).toMatchObject({expectedRevision:0,expectedBuildId:'b',value:{x:40,y:20}});
 start();view.rerender(<CanvasStage {...props} document={{...document,revision:1}}/>);fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});expect(commit).toHaveBeenCalledOnce();expect(reportError).toHaveBeenCalledWith(expect.stringMatching(/cancelled/));
});
it('standard/read-only viewing keeps authored content interactive without enabling canvas gestures',()=>{
 const {commit,props}=fixture();render(<CanvasStage {...props} editable={false}/>);start();fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});expect(commit).not.toHaveBeenCalled();expect(screen.getByTestId('target').textContent).toBe('0');expect(screen.getByTestId('target').hasAttribute('data-mh-selected')).toBe(false);
});
it('modifier selection toggles membership without beginning a transform gesture',()=>{
 const {props,commit,document}=fixture(),onSelect=vi.fn();
 render(<CanvasStage {...props} selectedInstances={[document.rootInstanceId]} onSelect={onSelect}/>);
 fireEvent.pointerDown(screen.getByTestId('target'),{button:0,pointerId:1,clientX:10,clientY:10,shiftKey:true});
 fireEvent.pointerMove(screen.getByTestId('composition-stage'),{pointerId:1,clientX:60,clientY:30});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 expect(onSelect).toHaveBeenCalledExactlyOnceWith([]);expect(commit).not.toHaveBeenCalled();
});
it('selects a readonly owner without duplicating the selection overlay restriction',()=>{
 const {props,commit,document}=fixture(),onSelect=vi.fn(),onReadonly=vi.fn();
 render(<CanvasStage {...props} onSelect={onSelect} onReadonly={onReadonly}>{()=> <div data-testid="locked" data-mh-owner={document.rootInstanceId} data-mh-readonly="computed">Computed</div>}</CanvasStage>);
 fireEvent.pointerDown(screen.getByTestId('locked'),{button:0,pointerId:1,clientX:10,clientY:10});
 fireEvent.pointerMove(screen.getByTestId('composition-stage'),{pointerId:1,clientX:80,clientY:30});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 expect(onSelect).toHaveBeenCalledExactlyOnceWith([document.rootInstanceId]);expect(onReadonly).toHaveBeenCalledWith(null);expect(commit).not.toHaveBeenCalled();
});
it('selects a readonly transform Layer by its layer identity',()=>{
 const {props,document,commit}=fixture(),onSelect=vi.fn(),onReadonly=vi.fn();
 render(<CanvasStage {...props} onSelect={onSelect} onReadonly={onReadonly}>{()=> <div data-testid="readonly-layer" data-mh-layer={document.rootInstanceId} data-mh-readonly="computed">Computed transform</div>}</CanvasStage>);
 fireEvent.pointerDown(screen.getByTestId('readonly-layer'),{button:0,pointerId:1,clientX:10,clientY:10});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 expect(onSelect).toHaveBeenCalledExactlyOnceWith([document.rootInstanceId]);expect(onReadonly).toHaveBeenCalledWith(null);expect(commit).not.toHaveBeenCalled();
});
it('retains the copyable suggestion for readonly decoration without a MotionHarness instance',()=>{
 const {props,commit}=fixture(),onSelect=vi.fn(),onReadonly=vi.fn();
 render(<CanvasStage {...props} onSelect={onSelect} onReadonly={onReadonly}>{()=> <div data-testid="decoration" data-mh-layer="readonly" data-mh-readonly="computed">Decoration</div>}</CanvasStage>);
 fireEvent.pointerDown(screen.getByTestId('decoration'),{button:0,pointerId:1,clientX:10,clientY:10});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 expect(onSelect).not.toHaveBeenCalled();expect(onReadonly).toHaveBeenCalledWith(expect.objectContaining({prompt:'让这个元素的位置可以拖动调整。'}));expect(commit).not.toHaveBeenCalled();
});
it('edits an explicit geometry binding through the same draft and single-commit boundary',async()=>{
 const {geometryValue}=await import('@motionharness/sdk/geometry');
 const schema=discoverComposition(defineComposition({id:'geometry',width:200,height:100,fps:30,duration:2,component:defineComponent({id:'box',parameters:{box:field.geometry({label:'Box',default:geometryValue({width:40,height:20})})},component:()=>null})}));
 const document=createCompositionDocument(schema),commit=vi.fn(async(_edit:unknown)=>{});
 render(<CanvasStage document={document} schema={schema} time={0} buildId="b" pause={()=>{}} reportError={()=>{}} commit={commit}>{doc=><div data-testid="target" data-mh-geometry={doc.rootInstanceId} data-mh-parameter="box" data-mh-geometry-editable="true">{(doc.instances[doc.rootInstanceId].values.box as {x:number}).x}</div>}</CanvasStage>);
 start();expect(screen.getByTestId('target').textContent).toBe('40');expect(commit).not.toHaveBeenCalled();fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});await waitFor(()=>expect(commit).toHaveBeenCalledOnce());expect(commit.mock.calls[0][0]).toMatchObject({parameter:'box',value:{x:40,y:20,width:40,height:20}});
});
it('unexpected capture loss and window blur cancel without committing',()=>{
 const {props,commit}=fixture();render(<CanvasStage {...props}/>);start();fireEvent.lostPointerCapture(screen.getByTestId('composition-stage'),{pointerId:1});fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});expect(commit).not.toHaveBeenCalled();expect(screen.getByTestId('target').textContent).toBe('0');
 start();fireEvent(window,new Event('blur'));fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});expect(commit).not.toHaveBeenCalled();expect(screen.getByTestId('target').textContent).toBe('0');
});

it('selects an object with unsupported 3D ancestors without starting or committing a drag',async()=>{
 const geometry=await import('../src/studio/canvas-geometry.js');
 vi.spyOn(geometry,'parentInverse').mockImplementation(()=>{throw new Error('Canvas gestures do not support perspective or 3D ancestors');});
 const {props,document,commit,reportError}=fixture(),onSelect=vi.fn();
 render(<CanvasStage {...props} onSelect={onSelect}/>);
 fireEvent.pointerDown(screen.getByTestId('target'),{button:0,pointerId:1,clientX:10,clientY:10});
 expect(reportError).toHaveBeenLastCalledWith('');
 fireEvent.pointerMove(screen.getByTestId('composition-stage'),{pointerId:1,clientX:50,clientY:30});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 expect(onSelect).toHaveBeenCalledExactlyOnceWith([document.rootInstanceId]);
 expect(reportError).toHaveBeenCalledWith(expect.stringContaining('3D ancestors'));
 expect(commit).not.toHaveBeenCalled();
});
it('commits a Layer drag as independent scalar edits without leaking opacity into geometry',async()=>{
 const {basicTransformParameters}=await import('@motionharness/sdk');
 const schema=discoverComposition(defineComposition({id:'basic-canvas',width:200,height:100,fps:30,duration:2,component:defineComponent({id:'box',parameters:basicTransformParameters(),component:()=>null})}));
 const document=createCompositionDocument(schema),commit=vi.fn(async(_edit:unknown)=>{}),error=vi.fn();
 render(<CanvasStage document={document} schema={schema} time={0} buildId="b" pause={()=>{}} reportError={error} commit={commit}>{doc=><div data-testid="target" data-mh-layer={doc.rootInstanceId} data-mh-parameter="x" data-mh-basic="{}" style={{width:40,height:20}}>{String(doc.instances[doc.rootInstanceId].values.x)}</div>}</CanvasStage>);
 start();expect(error.mock.calls.every(([message])=>message==='')).toBe(true);expect(screen.getByTestId('target').textContent).toBe('40');fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 await waitFor(()=>expect(commit).toHaveBeenCalledOnce());expect(commit.mock.calls[0][0]).toMatchObject({operations:[{type:'edit',parameter:'x',value:40},{type:'edit',parameter:'y',value:20}]});
});
it('starts an anchor drag at the pivot itself and writes local pixel deltas',async()=>{
 const {basicTransformParameters}=await import('@motionharness/sdk');
 vi.stubGlobal('DOMMatrixReadOnly',class {a=1;b=0;c=0;d=1;is2D=true;});
 const schema=discoverComposition(defineComposition({id:'pixel-anchor-canvas',width:200,height:100,fps:30,duration:2,component:defineComponent({id:'box',parameters:basicTransformParameters(),component:()=>null})}));
 const document=createCompositionDocument(schema),commit=vi.fn(async(_edit:unknown)=>{}),error=vi.fn();
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({x:0,y:0,width:40,height:20,left:0,top:0,right:40,bottom:20,toJSON:()=>({})});
 const ui=(width:number)=><CanvasStage document={document} schema={schema} stageSize={{width,height:20}} selectedInstances={[document.rootInstanceId]} time={0} buildId="b" pause={()=>{}} reportError={error} commit={commit}>{doc=><div data-testid="target" data-mh-layer={doc.rootInstanceId} data-mh-parameter="x" data-mh-basic="{}" data-mh-anchor-x={doc.instances[doc.rootInstanceId].values.anchorX} data-mh-anchor-y={doc.instances[doc.rootInstanceId].values.anchorY} style={{width:40,height:20}}/>}</CanvasStage>;
 const view=render(ui(0));view.rerender(ui(40));
 fireEvent.pointerDown(screen.getByRole('button',{name:/锚点$/}),{button:0,pointerId:1,clientX:0,clientY:0});
 fireEvent.pointerMove(screen.getByTestId('composition-stage'),{pointerId:1,clientX:15,clientY:5});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 await waitFor(()=>expect(commit).toHaveBeenCalledOnce());
 expect(commit.mock.calls[0][0]).toMatchObject({operations:[{type:'edit',parameter:'anchorX',value:15},{type:'edit',parameter:'anchorY',value:5}]});
 expect(error.mock.calls.every(([message])=>message==='')).toBe(true);
});

it('keeps a collapsed layer selected and disables only inverse-dependent handles',async()=>{
 const {basicTransformParameters,basicSizeParameters}=await import('@motionharness/sdk');
 vi.stubGlobal('DOMMatrixReadOnly',class {a=0;b=0;c=0;d=1;is2D=true;});
 const schema=discoverComposition(defineComposition({id:'collapsed',width:200,height:100,fps:30,duration:2,component:defineComponent({id:'box',parameters:{...basicTransformParameters({defaults:{scaleX:0}}),...basicSizeParameters(40,20)},component:()=>null})}));
 const document=createCompositionDocument(schema),commit=vi.fn(async(_edit:unknown)=>{}),error=vi.fn();
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({x:20,y:0,width:0,height:20,left:20,top:0,right:20,bottom:20,toJSON:()=>({})});
 const ui=(width:number)=><CanvasStage document={document} schema={schema} stageSize={{width,height:20}} selectedInstances={[document.rootInstanceId]} time={0} buildId="b" pause={()=>{}} reportError={error} commit={commit}>{doc=><div data-testid="target" data-mh-layer={doc.rootInstanceId} data-mh-parameter="x" data-mh-basic='{"width":"width"}' data-mh-anchor-x="0" data-mh-anchor-y="0" style={{width:40,height:20}}>{String(doc.instances[doc.rootInstanceId].values.x)}</div>}</CanvasStage>;
 const view=render(ui(0));view.rerender(ui(40));
 const anchor=screen.getByRole('button',{name:/锚点$/}) as HTMLButtonElement;
 expect(anchor.disabled).toBe(true);expect(anchor.title).toMatch(/Layer.*parameter panel/);
 for(const handle of screen.getAllByRole('button',{name:/角点/}))expect((handle as HTMLButtonElement).disabled).toBe(true);
 expect((screen.getByRole('button',{name:/^旋转/}) as HTMLButtonElement).disabled).toBe(false);
 start();expect(screen.getByTestId('target').textContent).toBe('40');fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
 await waitFor(()=>expect(commit).toHaveBeenCalledOnce());
 expect(commit.mock.calls[0][0]).toMatchObject({operations:[{type:'edit',parameter:'x',value:40},{type:'edit',parameter:'y',value:20}]});
 expect(document.instances[document.rootInstanceId].values.scaleX).toBe(0);
});

it('shows a selection boundary for projected 3D objects without presenting invalid handles',async()=>{
 const geometry=await import('../src/studio/canvas-geometry.js');
 vi.spyOn(geometry,'parentLinear').mockImplementation(()=>{throw new geometry.Canvas3DTransformError();});
 const {props,document}=fixture();
 const view=render(<CanvasStage {...props} selectedInstances={[]}/>);
 view.rerender(<CanvasStage {...props} selectedInstances={[document.rootInstanceId]}/>);
 const outline=screen.getByLabelText('画布选框');
 expect(outline.querySelector('polygon')).toBeTruthy();
 expect(outline.querySelectorAll('button')).toHaveLength(0);
 expect(screen.getByRole('status').textContent).toContain('暂不支持 3D 拖动');
 view.rerender(<CanvasStage {...props} selectedInstances={[]}/>);
 expect(screen.queryByRole('status')).toBeNull();
});

it.each(['webgl2','three','2d','managed-gpu-graph'])('explains the whole-surface selection for %s without mislabeling 2D canvases',mode=>{
 const {props,document}=fixture();
 const children=()=> <canvas data-mh-canvas={mode} data-mh-owner={document.rootInstanceId}/>;
 const view=render(<CanvasStage {...props} children={children} selectedInstances={[]}/>);
 view.rerender(<CanvasStage {...props} children={children} selectedInstances={[document.rootInstanceId]}/>);
 const message=screen.getByRole('status').textContent!;
 expect(message).toContain('虚线框表示整体选中');
 expect(message.includes('3D / WebGL')).toBe(['webgl2','three'].includes(mode));
});

it('does not select or force pointer events on the root compositor surface',()=>{
 const {props,document,reportError,commit}=fixture(),onSelect=vi.fn();
 render(<CanvasStage {...props} onSelect={onSelect}>{()=> <><canvas data-testid="surface" data-mh-canvas="webgl2" data-mh-owner={document.rootInstanceId} style={{pointerEvents:'none'}}/><div data-testid="behind"/></>}</CanvasStage>);
 const surface=screen.getByTestId('surface');
 Object.defineProperty(window.document,'elementsFromPoint',{configurable:true,value:()=>[surface,screen.getByTestId('behind')]});
 try{
  fireEvent.pointerDown(screen.getByTestId('behind'),{button:0,pointerId:1,clientX:10,clientY:10});
  fireEvent.pointerUp(screen.getByTestId('composition-stage'),{pointerId:1});
  expect(onSelect).toHaveBeenLastCalledWith([]);
  expect(commit).not.toHaveBeenCalled();
  expect(surface.style.pointerEvents).toBe('none');
 }finally{delete (window.document as unknown as {elementsFromPoint?:unknown}).elementsFromPoint;}
});
