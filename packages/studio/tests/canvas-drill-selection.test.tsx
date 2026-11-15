// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {CanvasStage} from '../src/studio/CanvasStage.js';
import {StudioThemeProvider} from '../src/lib/theme.js';

beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent {pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
  for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])Object.defineProperty(HTMLElement.prototype,name,{configurable:true,value:vi.fn(()=>false)});
});
afterEach(()=>{
  cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();
  delete (document as unknown as {elementsFromPoint?:unknown}).elementsFromPoint;
  for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])delete (HTMLElement.prototype as unknown as Record<string,unknown>)[name];
});
function fixture(initial=-1){
  const Box=defineComponent({id:'box',parameters:{},component:()=>null});
  const Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Box,initialItems:[{},{},{}]})},component:()=>null});
  const schema=discoverComposition(defineComposition({id:'drill',component:Root,width:200,height:100,fps:30,duration:3}));
  const composition=createCompositionDocument(schema),ids=(composition.instances[composition.rootInstanceId].values.items as InstanceReference[]).map(ref=>ref.$instance);
  const selected=vi.fn(),commit=vi.fn(async()=>{}),pause=vi.fn();
  function Fixture({time=0,locked=false,editable=true}:{time?:number;locked?:boolean;editable?:boolean}){
    const [selection,setSelection]=useState(initial<0?[]:[ids[initial]]);
    return <StudioThemeProvider><CanvasStage document={composition} schema={schema} time={time} buildId="b" locked={locked} editable={editable}
      viewport={{x:0,y:0,scale:1}} onViewportChange={()=>{}} pause={pause} commit={commit} reportError={()=>{}}
      selectedInstances={selection} onSelect={next=>{selected(next);setSelection(next);}}>
      {()=> <div data-testid="root-owner" data-mh-owner={composition.rootInstanceId}>{ids.map((id,index)=><div key={id} data-testid={`layer-${index}`} data-mh-owner={id} data-mh-readonly="computed">Layer {index}</div>)}</div>}
    </CanvasStage></StudioThemeProvider>;
  }
  const view=render(<Fixture/>),front=screen.getByTestId('layer-0');
  Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>[...ids.map((_,index)=>screen.getByTestId(`layer-${index}`)),screen.getByTestId("root-owner")]});
  const point={button:0,pointerId:1,clientX:90,clientY:80};
  const click=(detail:number,extra:MouseEventInit={},target:HTMLElement=front)=>{
    fireEvent.pointerDown(target,{...point,...extra});fireEvent.pointerUp(target,{...point,...extra});
    fireEvent.click(target,{...point,...extra,detail});
  };
  const double=(first=1,extra:MouseEventInit={},target:HTMLElement=front)=>{
    click(first,extra,target);click(first+1,extra,target);fireEvent.doubleClick(target,{...point,...extra,detail:first+1});
  };
  return {view,Fixture,ids,composition,front,point,selected,commit,pause,click,double};
}

it('drills below the selection before both clicks, advances through rapid pairs, and stops at the back',()=>{
  const f=fixture();
  f.double();expect(f.selected).toHaveBeenLastCalledWith([f.ids[1]]);
  f.double(3);expect(f.selected).toHaveBeenLastCalledWith([f.ids[2]]);
  f.double();expect(f.selected).toHaveBeenLastCalledWith([f.ids[2]]);
  f.click(1);expect(f.selected).toHaveBeenLastCalledWith([f.ids[0]]);
  f.double();expect(f.selected).toHaveBeenLastCalledWith([f.ids[1]]);
  expect(f.commit).not.toHaveBeenCalled();
});

it('starts below a layer selected elsewhere and recomputes hits at the new pointer position',()=>{
  const f=fixture(1);
  f.double();expect(f.selected).toHaveBeenLastCalledWith([f.ids[2]]);
  Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>[f.front,screen.getByTestId('layer-1')]});
  f.double(1,{clientX:150});expect(f.selected).toHaveBeenLastCalledWith([f.ids[1]]);
});

it('ignores hidden preview buffers and duplicate DOM owners even when clicks are retargeted to the stage',()=>{
  const f=fixture(),stage=screen.getByTestId('composition-stage');
  const hidden=document.createElement('div');hidden.dataset.mhPreviewBuffer='hidden';
  hidden.innerHTML=`<div data-mh-owner="${f.composition.rootInstanceId}">Old frame</div>`;stage.append(hidden);
  Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>[hidden.firstElementChild,f.front,f.front,screen.getByTestId('layer-1'),screen.getByTestId('layer-2')]});
  f.double(1,{},stage);expect(f.selected).toHaveBeenLastCalledWith([f.ids[1]]);
});

it('does not drill after a drag, cancelled pointer, blur or a changed frame',()=>{
  const f=fixture();
  f.click(1);fireEvent.pointerDown(f.front,f.point);
  fireEvent.pointerMove(f.front,{...f.point,clientX:110});fireEvent.pointerUp(f.front,{...f.point,clientX:110});
  fireEvent.click(f.front,{...f.point,detail:2});fireEvent.doubleClick(f.front,{...f.point,detail:2});
  expect(f.selected).toHaveBeenLastCalledWith([f.ids[0]]);
  f.click(1);fireEvent.pointerCancel(screen.getByTestId('composition-stage'),f.point);f.click(2);fireEvent.doubleClick(f.front,{...f.point,detail:2});
  expect(f.selected).toHaveBeenLastCalledWith([f.ids[0]]);
  f.click(1);fireEvent(window,new Event('blur'));f.click(2);fireEvent.doubleClick(f.front,{...f.point,detail:2});
  expect(f.selected).toHaveBeenLastCalledWith([f.ids[0]]);
  f.click(1);f.view.rerender(<f.Fixture time={1}/>);f.click(2);fireEvent.doubleClick(f.front,{...f.point,detail:2});
  expect(f.selected).toHaveBeenLastCalledWith([f.ids[0]]);
  expect(f.commit).not.toHaveBeenCalled();
});

it('keeps modifier selection, native text inputs, annotation buttons, locked and Standard views out of drilling',()=>{
  const f=fixture();
  for(const modifier of ['shiftKey','metaKey','ctrlKey','altKey']){
    f.double(1,{[modifier]:true});expect(f.selected).not.toHaveBeenCalledWith([f.ids[1]]);
  }
  const input=document.createElement('input');f.front.append(input);f.double(1,{},input);
  const marker=document.createElement('button');marker.dataset.timeMarkerId='marker';f.front.append(marker);f.double(1,{},marker);
  expect(f.selected).not.toHaveBeenCalledWith([f.ids[1]]);
  f.view.rerender(<f.Fixture locked/>);f.double();expect(f.selected).not.toHaveBeenCalledWith([f.ids[1]]);
  f.view.rerender(<f.Fixture editable={false}/>);f.double();expect(f.selected).not.toHaveBeenCalledWith([f.ids[1]]);
});

it('does not replace hand-tool panning with a drill selection',()=>{
  const f=fixture();fireEvent.click(screen.getByRole('button',{name:'拖动画布视野'}));
  f.double();expect(f.selected).not.toHaveBeenCalled();expect(f.commit).not.toHaveBeenCalled();
});
