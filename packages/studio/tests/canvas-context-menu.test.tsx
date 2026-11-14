// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {CanvasStage} from '../src/studio/CanvasStage.js';
import {canvasHitInstances} from '../src/studio/canvas-menu.js';
import {deleteSelectedInstances} from '../src/studio/delete-selection.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import { domWorkScene } from '../src/studio/work-scene-dom.js';

beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function fixture({min=0,max=4}={}){
  const Box=defineComponent({id:'menu-box',parameters:{},component:()=>null});
  const Root=defineComponent({id:'menu-root',parameters:{boxes:field.componentList({label:'Boxes',component:Box,minItems:min,maxItems:max,initialItems:[{},{}]})},component:()=>null});
  const schema=discoverComposition(defineComposition({id:'canvas-menu',component:Root,width:200,height:100,fps:30,duration:3})),document=createCompositionDocument(schema);
  const ids=(document.instances[document.rootInstanceId].values.boxes as InstanceReference[]).map(ref=>ref.$instance);
  document.instances[ids[0]].name='Front';document.instances[ids[1]].name='Back';
  const props={document,schema,time:0,buildId:'b',stageSize:{width:424,height:224},viewport:{x:12,y:12,scale:2},pause:vi.fn(),commit:vi.fn(async()=>{}),reportError:vi.fn(),onSelect:vi.fn(),onFit:vi.fn(),onViewportChange:vi.fn(),onRevealInstance:vi.fn(),onDuplicateInstances:vi.fn(async()=>{}),onDeleteInstances:vi.fn(async(_instanceIds:readonly string[])=>{}),children:()=> <><div data-testid="front" data-mh-owner={ids[0]}>Front</div><div data-testid="back" data-mh-owner={ids[1]}>Back</div></>};
  return {props,ids};
}
function show(props:ReturnType<typeof fixture>['props'],selection:readonly string[]=[]){return render(<CanvasStage {...props} selectedInstances={selection}/>,{wrapper:StudioThemeProvider});}
function open(target:HTMLElement){fireEvent.contextMenu(target,{clientX:90,clientY:80});}

it('uses existing fit-relative zoom and reset operations on the empty monitor',()=>{
  const {props}=fixture();show(props);
  open(screen.getByTestId('composition-stage'));fireEvent.click(screen.getByRole('menuitem',{name:'50%'}));
  expect(props.onViewportChange).toHaveBeenLastCalledWith({type:'zoom',scale:1,anchor:{x:212,y:112},limits:{min:1,max:5}});
  open(screen.getByTestId('composition-stage'));fireEvent.click(screen.getByRole('menuitem',{name:'200%'}));
  expect(props.onViewportChange).toHaveBeenLastCalledWith(expect.objectContaining({type:'zoom',scale:4}));
  open(screen.getByTestId('composition-stage'));fireEvent.click(screen.getByRole('menuitem',{name:'适合窗口'}));expect(props.onFit).toHaveBeenCalledOnce();
  open(screen.getByTestId('composition-stage'));fireEvent.click(screen.getByRole('menuitem',{name:'重置视野'}));expect(props.onViewportChange).toHaveBeenLastCalledWith({type:'reset'});
  expect(props.onSelect).not.toHaveBeenCalled();expect(props.commit).not.toHaveBeenCalled();
});

it('selects the clicked object and delegates reveal and edits without a transform gesture',async()=>{
  const {props,ids}=fixture();show(props);
  open(screen.getByTestId('front'));expect(props.onSelect).toHaveBeenLastCalledWith([ids[0]]);
  fireEvent.click(screen.getByRole('menuitem',{name:'定位到时间线'}));expect(props.onRevealInstance).toHaveBeenCalledWith(ids[0]);
  open(screen.getByTestId('front'));fireEvent.click(screen.getByRole('menuitem',{name:'选择父组'}));expect(props.onSelect).toHaveBeenLastCalledWith([props.document.rootInstanceId]);
  open(screen.getByTestId('front'));fireEvent.click(screen.getByRole('menuitem',{name:'复制'}));await waitFor(()=>expect(props.onDuplicateInstances).toHaveBeenCalledWith([ids[0]]));
  open(screen.getByTestId('front'));fireEvent.click(screen.getByRole('menuitem',{name:'删除选中内容'}));await waitFor(()=>expect(props.onDeleteInstances).toHaveBeenCalledWith([ids[0]]));
  expect(props.commit).not.toHaveBeenCalled();
});

it('preserves a multiple selection for contextual instance actions',async()=>{
  const {props,ids}=fixture();show(props,ids);open(screen.getByTestId('front'));
  expect(props.onSelect).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('menuitem',{name:'复制'}));await waitFor(()=>expect(props.onDuplicateInstances).toHaveBeenCalledWith(ids));
});

it('respects the maximum list size and requests deletion when the minimum prevents removal',async()=>{
  const {props,ids}=fixture({min:2,max:2});let next=props.document;
  const onDeleteInstances=vi.fn(async(instanceIds:readonly string[])=>{
    next=applyCompositionBatch(props.document,props.schema,{expectedRevision:props.document.revision,operations:deleteSelectedInstances(props.document,props.schema,instanceIds)});
  });
  show({...props,onDeleteInstances});open(screen.getByTestId('front'));
  expect(screen.queryByRole('menuitem',{name:'复制'})).toBeNull();
  expect(screen.getByRole('menuitem',{name:'定位到时间线'})).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem',{name:'删除选中内容'}));
  await waitFor(()=>expect(onDeleteInstances).toHaveBeenCalledExactlyOnceWith([ids[0]]));
  expect(next.instances[next.rootInstanceId].values.boxes).toHaveLength(2);
  expect(next.instances[ids[0]].visible).toBe(false);
  expect(Object.values(next.timeMarkers??{})).toEqual([expect.objectContaining({intent:expect.objectContaining({kind:'delete-instance'}),target:{kind:'instance',instanceId:ids[0]}})]);
  expect(props.document.instances[ids[0]].visible).not.toBe(false);
});

it('uses the visible painted stack and selects an overlapping object without hitting a hidden preview buffer',async()=>{
  const {props,ids}=fixture();show(props);const stage=screen.getByTestId('composition-stage'),front=screen.getByTestId('front'),back=screen.getByTestId('back');
  const hidden=document.createElement('div');hidden.dataset.mhPreviewBuffer='hidden';hidden.innerHTML=`<div data-mh-owner="${props.document.rootInstanceId}">Old frame</div>`;stage.append(hidden);
  Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>[front,hidden.firstElementChild,back,document.body]});
  try{
    expect(canvasHitInstances(domWorkScene,stage,{x:90,y:80},front,props.document)).toEqual(ids);open(front);
    fireEvent.keyDown(screen.getByRole('menuitem',{name:'选择重叠对象'}),{key:'ArrowRight'});
    fireEvent.click(await screen.findByRole('menuitem',{name:'Back'}));expect(props.onSelect).toHaveBeenLastCalledWith([ids[1]]);
  }
  finally{delete (document as unknown as {elementsFromPoint?:unknown}).elementsFromPoint;}
});

it('closes stale menus after a document revision and keeps text-input context menus native',()=>{
  const {props}=fixture();const view=show(props);open(screen.getByTestId('front'));expect(screen.getByRole('menu')).toBeTruthy();
  view.rerender(<CanvasStage {...props} document={{...props.document,revision:1}}/>);expect(screen.queryByRole('menu')).toBeNull();
  const input=document.createElement('input');screen.getByTestId('composition-stage').append(input);expect(fireEvent.contextMenu(input)).toBe(true);expect(screen.queryByRole('menu')).toBeNull();
});

it('closes a Standard monitor menu when a history operation locks editing',()=>{
  const {props}=fixture();const view=render(<CanvasStage {...props} editable={false}/>,{wrapper:StudioThemeProvider});
  open(screen.getByTestId('front'));expect(screen.getByRole('menu')).toBeTruthy();
  view.rerender(<CanvasStage {...props} editable={false} locked/>);expect(screen.queryByRole('menu')).toBeNull();
  open(screen.getByTestId('front'));expect(screen.queryByRole('menu')).toBeNull();expect(props.onDuplicateInstances).not.toHaveBeenCalled();
});

it('includes a portaled drawing surface while restoring pointer events and excluding invisible owners',()=>{
 const {props,ids}=fixture();show(props);const stage=screen.getByTestId('composition-stage'),front=screen.getByTestId('front'),back=screen.getByTestId('back');
 const portal=document.createElement('div');portal.style.pointerEvents='none';stage.append(portal);
 const surface=document.createElement('canvas');surface.dataset.mhCanvas='webgl2';surface.dataset.mhOwner=ids[1];surface.style.setProperty('pointer-events','none','important');portal.append(surface);
 front.style.opacity='0';
 Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>{
   expect(surface.style.getPropertyValue('pointer-events')).toBe('auto');
   return [surface,front,back];
 }});
 try{
  expect(canvasHitInstances(domWorkScene,stage,{x:90,y:80},front,props.document)).toEqual([ids[1]]);
  expect(surface.style.getPropertyValue('pointer-events')).toBe('none');
  expect(surface.style.getPropertyPriority('pointer-events')).toBe('important');
  Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>{throw new Error('hit failure');}});
  expect(()=>canvasHitInstances(domWorkScene,stage,{x:90,y:80},front,props.document)).toThrow('hit failure');
  expect(surface.style.getPropertyValue('pointer-events')).toBe('none');
 }finally{delete (document as unknown as {elementsFromPoint?:unknown}).elementsFromPoint;}
});

it('retains Layer hit targets inside transparent compositing sources without enabling the scene canvas',()=>{
 const {props,ids}=fixture();show(props);const stage=screen.getByTestId('composition-stage'),front=screen.getByTestId('front'),back=screen.getByTestId('back');
 const parent=front.parentNode!;const sources=document.createElement('div');sources.style.opacity='0';stage.append(sources);sources.append(front,back);
 const surface=document.createElement('canvas');surface.dataset.mhCanvas='webgl2';surface.dataset.mhOwner=props.document.rootInstanceId;surface.style.pointerEvents='none';stage.append(surface);
 Object.defineProperty(document,'elementsFromPoint',{configurable:true,value:()=>{
  expect(surface.style.pointerEvents).toBe('none');return [surface,front,back];
 }});
 try{
  expect(canvasHitInstances(domWorkScene,stage,{x:90,y:80},surface,props.document)).toEqual(ids);
  front.style.opacity='0';expect(canvasHitInstances(domWorkScene,stage,{x:90,y:80},surface,props.document)).toEqual([ids[1]]);
  back.hidden=true;expect(canvasHitInstances(domWorkScene,stage,{x:90,y:80},surface,props.document)).toEqual([]);
 }finally{
  delete (document as unknown as {elementsFromPoint?:unknown}).elementsFromPoint;
  parent.appendChild(front);parent.appendChild(back);sources.remove();surface.remove();
 }
});
