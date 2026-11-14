// @vitest-environment jsdom
import {useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {basicTransformParameters,defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {CanvasStage} from '../src/studio/CanvasStage.js';
import {canvasHitInstances} from '../src/studio/canvas-menu.js';
import { domWorkScene } from '../src/studio/work-scene-dom.js';

vi.mock('../src/studio/canvas-geometry.js',async importOriginal=>({
 ...await importOriginal<object>(),
 parentLinear:()=>({a:1,b:0,c:0,d:1}),
 parentInverse:()=>({a:1,b:0,c:0,d:1}),
 assertLayerGeometry:()=>{},
}));

beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
 vi.stubGlobal('DOMMatrixReadOnly',class{a=1;b=0;c=0;d=1;is2D=true;});
 vi.stubGlobal('PointerEvent',class extends MouseEvent{
  pointerId:number;
  constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}
 });
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,100,80));
 vi.spyOn(HTMLElement.prototype,'getClientRects').mockImplementation(function(this:HTMLElement){return [this.getBoundingClientRect()] as unknown as DOMRectList;});
 for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture']){
  Object.defineProperty(HTMLElement.prototype,name,{configurable:true,value:vi.fn(()=>false)});
 }
});
afterEach(()=>{
 cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();
 for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])delete (HTMLElement.prototype as unknown as Record<string,unknown>)[name];
});

const Box=defineComponent({id:'box',parameters:basicTransformParameters(),component:()=>null});
const Root=defineComponent({id:'root',parameters:{a:field.component({label:'A',component:Box}),b:field.component({label:'B',component:Box})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'owner-selection',component:Root,width:400,height:300,fps:30,duration:2}));
type Ids={a:string;b:string};
function fixture(children:(ids:Ids)=>ReactNode,selectA=false){
 const document=createCompositionDocument(schema),values=document.instances[document.rootInstanceId].values;
 const ids={a:(values.a as InstanceReference).$instance,b:(values.b as InstanceReference).$instance};
 const select=vi.fn(),commit=vi.fn(async(_edit:unknown)=>{}),reportError=vi.fn();
 function App(){
  const [selection,setSelection]=useState<string[]>(selectA?[ids.a]:[]);
  return <CanvasStage document={document} schema={schema} time={0} buildId="b" pause={()=>{}}
   selectedInstances={selection} onSelect={next=>{select(next);setSelection(next);}} commit={commit} reportError={reportError}>
   {()=>children(ids)}
  </CanvasStage>;
 }
 const view=render(<App/>);
 return {view,document,ids,select,commit,reportError};
}
function BoundLayer({owner,children,readonly=false}:{owner:string;children?:ReactNode;readonly?:boolean}){
 return <div data-testid="layer" data-mh-owner={owner} data-mh-layer={owner} data-mh-parameter="x" data-mh-basic="{}"
  data-mh-readonly={readonly?'computed':undefined} style={{width:100,height:80}}>{children}</div>;
}
const point={button:0,pointerId:1,clientX:10,clientY:10};
it('disconnects outline measurement while suspended and measures the current surface when restored',async()=>{
 const document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.a as InstanceReference).$instance;
 const props={document,schema,time:0,buildId:'b',pause:()=>{},commit:async()=>{},reportError:()=>{},selectedInstances:[id]};
 const view=(suspended:boolean,selected=true)=><CanvasStage {...props} selectedInstances={selected?props.selectedInstances:[]} selectionSuspended={suspended}>{()=> <BoundLayer owner={id}><canvas data-testid="selected-surface" data-mh-owner={id} data-mh-canvas="webgl2"/></BoundLayer>}</CanvasStage>;
 const ui=render(view(false,false));ui.rerender(view(false));
 expect(screen.getByLabelText('画布选框').querySelectorAll('polygon')).toHaveLength(1);
 ui.rerender(view(true));
 expect(screen.getByLabelText('画布选框').querySelectorAll('polygon')).toHaveLength(0);
 const measure=vi.mocked(HTMLElement.prototype.getBoundingClientRect);measure.mockClear();
 await act(async()=>{screen.getByTestId('selected-surface').parentElement!.appendChild(globalThis.document.createElement('span'));});
 expect(measure).not.toHaveBeenCalled();
 ui.rerender(view(false));
 expect(measure).toHaveBeenCalled();
 expect(screen.getByLabelText('画布选框').querySelectorAll('polygon')).toHaveLength(1);
});
function drag(target:HTMLElement){
 fireEvent.pointerDown(target,point);
 fireEvent.pointerMove(screen.getByTestId('composition-stage'),{...point,clientX:50,clientY:30});
 fireEvent.pointerUp(screen.getByTestId('composition-stage'),point);
}

it.each([false,true])('selects a portaled surface without editing or selecting its host (readonly=%s)',readonly=>{
 function Portal({ids}:{ids:Ids}){
  const [host,setHost]=useState<HTMLDivElement|null>(null);
  return <><BoundLayer owner={ids.a} readonly={readonly}><div ref={setHost}/></BoundLayer>
   {host&&createPortal(<canvas data-testid="surface" data-mh-owner={ids.b} data-mh-canvas="webgl2" style={{pointerEvents:'none'}}/>,host)}
  </>;
 }
 const f=fixture(ids=><Portal ids={ids}/>);
 const surface=screen.getByTestId('surface');
 expect(canvasHitInstances(domWorkScene,screen.getByTestId('composition-stage'),{x:10,y:10},surface,f.document)[0]).toBe(f.ids.b);
 drag(surface);
 expect(f.select).toHaveBeenCalledExactlyOnceWith([f.ids.b]);
 expect(f.commit).not.toHaveBeenCalled();
 expect(screen.getByLabelText('画布选框').querySelectorAll('button')).toHaveLength(0);
 expect(surface.style.pointerEvents).toBe('none');
});

it.each(['2d','webgl2','managed-gpu-graph','three'])('retains the bound Layer handles and drag ownership around a %s surface',async mode=>{
 const f=fixture(ids=><BoundLayer owner={ids.a}><canvas data-testid="surface" data-mh-owner={ids.a} data-mh-canvas={mode}/></BoundLayer>);
 drag(screen.getByTestId('surface'));
 const overlay=screen.getByLabelText('画布选框');
 expect(overlay.querySelectorAll('button')).toHaveLength(6);
 expect(overlay.querySelectorAll('polygon')).toHaveLength(1);
 expect(overlay.querySelector('polygon')?.hasAttribute('stroke-dasharray')).toBe(false);
 expect(screen.queryByRole('status')).toBeNull();
 await waitFor(()=>expect(f.commit).toHaveBeenCalledOnce());
 expect(f.commit.mock.calls[0][0]).toMatchObject({instanceId:f.ids.a,operations:[
  {type:'edit',instanceId:f.ids.a,parameter:'x',value:40},
  {type:'edit',instanceId:f.ids.a,parameter:'y',value:20},
 ]});
});

it('keeps a surface read-only when its same-owner wrapper has no editable binding',()=>{
 const f=fixture(ids=><div data-mh-owner={ids.a} data-mh-readonly="computed"><canvas data-testid="surface" data-mh-owner={ids.a} data-mh-canvas="2d"/></div>);
 drag(screen.getByTestId('surface'));
 const overlay=screen.getByLabelText('画布选框');
 expect(f.select).toHaveBeenCalledExactlyOnceWith([f.ids.a]);
 expect(overlay.querySelectorAll('button')).toHaveLength(0);
 expect(overlay.querySelectorAll('polygon[stroke-dasharray]')).toHaveLength(1);
 expect(f.commit).not.toHaveBeenCalled();
});

it('preserves a readonly ancestor within the same instance',()=>{
 const f=fixture(ids=><div data-mh-owner={ids.a} data-mh-readonly="computed">
  <BoundLayer owner={ids.a}><canvas data-testid="surface" data-mh-owner={ids.a} data-mh-canvas="2d"/></BoundLayer>
 </div>);
 drag(screen.getByTestId('surface'));
 expect(f.select).toHaveBeenCalledExactlyOnceWith([f.ids.a]);
 expect(screen.getByLabelText('画布选框').querySelectorAll('button')).toHaveLength(0);
 expect(f.commit).not.toHaveBeenCalled();
});

it('allows a child instance to edit its own binding inside a readonly parent instance',async()=>{
 const f=fixture(ids=><div data-mh-owner={ids.a} data-mh-readonly="computed">
  <BoundLayer owner={ids.b}><canvas data-testid="surface" data-mh-owner={ids.b} data-mh-canvas="2d"/></BoundLayer>
 </div>);
 drag(screen.getByTestId('surface'));
 expect(f.select).toHaveBeenCalledExactlyOnceWith([f.ids.b]);
 await waitFor(()=>expect(f.commit).toHaveBeenCalledOnce());
 expect(f.commit.mock.calls[0][0]).toMatchObject({instanceId:f.ids.b,operations:[
  {type:'edit',instanceId:f.ids.b,parameter:'x',value:40},
  {type:'edit',instanceId:f.ids.b,parameter:'y',value:20},
 ]});
});

it('does not borrow a separate Layer binding for another surface of the same instance',()=>{
 const f=fixture(ids=><><BoundLayer owner={ids.a}/><canvas data-testid="surface" data-mh-owner={ids.a} data-mh-canvas="2d"/></>);
 drag(screen.getByTestId('surface'));
 const overlay=screen.getByLabelText('画布选框');
 expect(overlay.querySelectorAll('button')).toHaveLength(6);
 expect(overlay.querySelectorAll('polygon')).toHaveLength(2);
 expect(overlay.querySelectorAll('polygon[stroke-dasharray]')).toHaveLength(1);
 expect(f.commit).not.toHaveBeenCalled();
});

it.each(['shiftKey','metaKey','ctrlKey'] as const)('toggles surfaces and readonly layers with %s without editing',modifier=>{
 const f=fixture(ids=><><BoundLayer owner={ids.a}/>
  <canvas data-testid="surface" data-mh-owner={ids.b} data-mh-canvas="2d"/>
  <div data-testid="readonly" data-mh-layer={ids.b} data-mh-readonly="computed"/>
 </>,true);
 for(const kind of ['surface','readonly']){
  const target=screen.getByTestId(kind);
  fireEvent.pointerDown(target,{...point,[modifier]:true});
  expect(f.select).toHaveBeenLastCalledWith([f.ids.a,f.ids.b]);
  fireEvent.pointerMove(screen.getByTestId('composition-stage'),{...point,clientX:50});
  fireEvent.pointerUp(screen.getByTestId('composition-stage'),point);
  fireEvent.pointerDown(target,{...point,[modifier]:true});
  expect(f.select).toHaveBeenLastCalledWith([f.ids.a]);
  fireEvent.pointerUp(screen.getByTestId('composition-stage'),point);
 }
 expect(f.commit).not.toHaveBeenCalled();
});
