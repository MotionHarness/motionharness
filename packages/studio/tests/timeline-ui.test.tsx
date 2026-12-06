// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderWithoutTheme,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defineComponent,
  defineComposition,
  discoverComposition,
  field,
} from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import * as keyframeQueries from '@motionharness/core/composition-keyframes';
import { timelineRows } from "../src/studio/timeline-rows.js";
import { CompositionTimeline } from "../src/studio/CompositionTimeline.js";
import { TimelineRowsView, TimelineKeyMarkers, type TimelineRowActions } from "../src/components/timeline/TimelineRow.js";
import { createTimelineState } from "../src/studio/timeline.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { Activity, Suspense, startTransition, useRef, useState, type ReactNode, type RefObject } from "react";
const render = (ui: ReactNode) => renderWithoutTheme(ui, { wrapper: StudioThemeProvider });
const schema = discoverComposition(
  defineComposition({
    id: "timeline",
    width: 200,
    height: 100,
    fps: 30,
    duration: 5,
    component: defineComponent({
      id: "item",
      parameters: {
        x: field.number({
          label: "X",
          default: 0,
          animatable: true,
          defaultAnimation: { keyframes: [{ time: 1, value: 1 }] },
        }),
      },
      component: () => null,
    }),
  }),
);
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId = 1;
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 30,
    left: 30,
    y: 0,
    top: 0,
    right: 230,
    bottom: 32,
    width: 200,
    height: 32,
    toJSON: () => ({}),
  });
  for (const name of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ])
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      value: vi.fn(() => false),
    });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const name of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ])
    delete (HTMLElement.prototype as any)[name];
});
it("seeks through the visible scrolled/zoomed time mapping without mutating work", () => {
  const document = createCompositionDocument(schema),
    before = JSON.stringify(document),
    seek = vi.fn(),
    operation = vi.fn();
  render(
    <CompositionTimeline
      document={document}
      schema={schema}
      time={0}
      view={createTimelineState({
        duration: 5,
        fps: 30,
        width: 200,
        pixelsPerSecond: 100,
        scroll: 50,
      })}
      seek={seek}
      move={async () => {}}
      operation={operation}
    />,
  );
  const ruler = screen.getByRole("slider", { name: "Timeline position" });
  fireEvent.pointerDown(ruler, { button: 0, clientX: 80 });
  expect(seek).toHaveBeenLastCalledWith(1);
  fireEvent.pointerMove(ruler, { clientX: 180 });
  expect(seek).toHaveBeenLastCalledWith(2);
  fireEvent.keyDown(ruler, { key: "ArrowRight" });
  expect(operation).toHaveBeenLastCalledWith({ type: "step", direction: 1 });
  expect(JSON.stringify(document)).toBe(before);
});
it("key drag stays local until release and changed documents cancel it", async () => {
  const document = createCompositionDocument(schema),
    id = document.rootInstanceId,
    key = document.instances[id].tracks.x.keyframes[0].id,
    move = vi.fn(async () => {}),
    props = {
      document,
      schema,
      time: 0,
      view: createTimelineState({
        duration: 5,
        fps: 30,
        width: 200,
        pixelsPerSecond: 100,
        scroll: 50,
      }),
      seek: vi.fn(),
      move,
    };
  const view = render(<CompositionTimeline {...props} />);
  const lane = screen.getByTestId(`timeline-${id}`);
  fireEvent.pointerDown(
    screen.getByRole("button", { name: `Timeline keyframe ${key}` }),
    { button: 0, clientX: 80 },
  );
  fireEvent.pointerMove(lane, { clientX: 100 });
  expect(move).not.toHaveBeenCalled();
  fireEvent.pointerUp(lane, { clientX: 100 });
  await waitFor(() =>
    expect(move).toHaveBeenCalledExactlyOnceWith(id, "x", key, 1.2),
  );
  fireEvent.pointerDown(
    screen.getByRole("button", { name: `Timeline keyframe ${key}` }),
    { button: 0, clientX: 80 },
  );
  view.rerender(
    <CompositionTimeline {...props} document={{ ...document, revision: 1 }} />,
  );
  fireEvent.pointerUp(lane, { clientX: 120 });
  expect(move).toHaveBeenCalledTimes(1);
});
it('centers boundary keyframes at their exact time without adding an inset to drag time',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0];key.time=0;const move=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={schema} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={move}/>);
 const button=screen.getByRole('button',{name:`Timeline keyframe ${key.id}`});expect(button.style.left).toBe('0px');const lane=screen.getByTestId(`timeline-${id}`);fireEvent.pointerDown(button,{button:0,clientX:30});fireEvent.pointerMove(lane,{clientX:40});fireEvent.pointerUp(lane,{clientX:40});await waitFor(()=>expect(move).toHaveBeenCalledExactlyOnceWith(id,'x',key.id,.1));
});
it('changing FPS keeps second-based keyframes at the same timeline position',()=>{
 const document=createCompositionDocument(schema),key=document.instances[document.rootInstanceId].tracks.x.keyframes[0];const props={document,schema,time:0,view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100}),seek:()=>{},move:async()=>{}};const view=render(<CompositionTimeline {...props}/>);const left=screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}).style.left;
 const next=structuredClone(document);next.settings.fps=60;view.rerender(<CompositionTimeline {...props} document={next}/>);expect(screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}).style.left).toBe(left);expect(next.instances[next.rootInstanceId].tracks.x.keyframes[0].time).toBe(1);
});
it('moves a multi-key selection together and clamps the whole selection at the boundary',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,first=document.instances[id].tracks.x.keyframes[0];document.instances[id].tracks.x.keyframes.push({...first,id:'second',time:2,value:2});
 const moveSelection=vi.fn(async()=>{}),move=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={schema} time={0} selectedKeys={[first.id,'second']} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100,scroll:50})} seek={()=>{}} move={move} moveSelection={moveSelection}/>);
 const lane=screen.getByTestId(`timeline-${id}`);fireEvent.pointerDown(screen.getByRole('button',{name:`Timeline keyframe ${first.id}`}),{button:0,clientX:80});fireEvent.pointerMove(lane,{clientX:480});expect(moveSelection).not.toHaveBeenCalled();fireEvent.pointerUp(lane,{clientX:480});await waitFor(()=>expect(moveSelection).toHaveBeenCalledOnce());expect(moveSelection).toHaveBeenCalledWith([expect.objectContaining({keyframeId:first.id}),expect.objectContaining({keyframeId:'second'})],3,0);expect(move).not.toHaveBeenCalled();expect(document.instances[id].tracks.x.keyframes.map(key=>key.time)).toEqual([1,2]);
});
it('modifier click changes selection without starting a key drag',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0],selectKey=vi.fn(),move=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={move} selectKey={selectKey}/>);
 fireEvent.pointerDown(screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}),{button:0,clientX:80,shiftKey:true});fireEvent.pointerUp(screen.getByTestId(`timeline-${id}`),{clientX:100});expect(selectKey).toHaveBeenCalledWith(expect.objectContaining({keyframeId:key.id}),true);expect(move).not.toHaveBeenCalled();
});
it('box selection selects visible keys without editing the document and Escape cancels the box',()=>{
 const document=createCompositionDocument(schema),before=JSON.stringify(document),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0],selectKeys=vi.fn();render(<CompositionTimeline view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} selectKeys={selectKeys}/>);
 const lane=screen.getByTestId(`timeline-${id}`),rows=lane.closest('.studio-timeline-rows')!;rows.closest<HTMLElement>('.studio-timeline')!.getBoundingClientRect=()=>new DOMRect(30,0,200,100);fireEvent.pointerDown(lane,{button:0,clientX:100,clientY:0});fireEvent.pointerMove(rows,{clientX:160,clientY:40});fireEvent.pointerUp(rows,{clientX:160,clientY:40});expect(selectKeys).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({keyframeId:key.id})],false);expect(JSON.stringify(document)).toBe(before);
 fireEvent.pointerDown(lane,{button:0,clientX:100,clientY:0});fireEvent.pointerMove(rows,{clientX:160,clientY:40});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(rows,{clientX:160,clientY:40});expect(selectKeys).toHaveBeenCalledTimes(1);
});

it('discloses property tracks without hiding children fixed beneath the group',()=>{
 const Child=defineComponent({id:'child',parameters:{x:field.number({label:'位置',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:2}]}})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{x:field.number({label:'组位置',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:2}]}}),child:field.component({label:'标题',component:Child})},component:()=>null});
 const nested=discoverComposition(defineComposition({id:'分组工程',component:Root,width:200,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(nested),before=structuredClone(document);
 render(<CompositionTimeline document={document} schema={nested} time={0} seek={()=>{}} move={async()=>{}}/>);
 expect(screen.getByRole('button',{name:'选择标题'})).toBeTruthy();
 expect(screen.queryByRole('button',{name:'选择组位置'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'展开分组工程属性轨道'}));expect(screen.getByRole('button',{name:'选择组位置'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'收起分组工程属性轨道'}));expect(screen.queryByRole('button',{name:'选择组位置'})).toBeNull();
 expect(screen.getByRole('button',{name:'选择标题'})).toBeTruthy();expect(document).toEqual(before);
 expect(screen.getByRole('button',{name:'选择分组工程'}).compareDocumentPosition(screen.getByRole('button',{name:'选择标题'})) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('summary markers select and move every co-timed property without changing stored group identities',async()=>{
 const schema2=structuredClone(schema);schema2.components.item.parameters.y={...schema2.components.item.parameters.x,label:'Y'};
 const document=createCompositionDocument(schema2),before=structuredClone(document),id=document.rootInstanceId;
 const selectKeys=vi.fn(),moveSelection=vi.fn(async(..._args:unknown[])=>{});
 render(<CompositionTimeline document={document} schema={schema2} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={async()=>{}} selectKeys={selectKeys} moveSelection={moveSelection}/>);
 expect(screen.getByText('2 帧 · 2 属性')).toBeTruthy();
 const marker=screen.getByRole('button',{name:`Timeline keyframe ${document.instances[id].tracks.x.keyframes[0].id}`});
 fireEvent.pointerDown(marker,{button:0,clientX:130});expect(selectKeys.mock.calls[0][0]).toHaveLength(2);
 const lane=screen.getByTestId(`timeline-${id}`);fireEvent.pointerMove(lane,{clientX:150});fireEvent.pointerUp(lane,{clientX:150});
 await waitFor(()=>expect(moveSelection).toHaveBeenCalledOnce());expect(moveSelection).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({parameter:"x"}),expect.objectContaining({parameter:"y"})]),expect.any(Number),0);expect(moveSelection.mock.calls[0][1]).toBeCloseTo(.2);expect(document).toEqual(before);
 fireEvent.click(screen.getByRole('button',{name:'展开timeline属性轨道'}));expect(screen.getByRole('button',{name:'选择X'})).toBeTruthy();expect(screen.getByRole('button',{name:'选择Y'})).toBeTruthy();
});

it('visibility uses a document command and retains the row while hidden',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,setVisible=vi.fn(async()=>{});
 const props={document,schema,time:0,seek:()=>{},move:async()=>{},setVisible};const view=render(<CompositionTimeline {...props}/>);
 fireEvent.click(screen.getByRole('button',{name:'隐藏timeline'}));await waitFor(()=>expect(setVisible).toHaveBeenCalledExactlyOnceWith(id,false,0));
 const hidden=structuredClone(document);hidden.instances[id].visible=false;view.rerender(<CompositionTimeline {...props} document={hidden}/>);
 expect(screen.getByRole('button',{name:'显示timeline'})).toBeTruthy();expect(screen.getByRole('button',{name:'选择timeline'})).toBeTruthy();
});

it('reveals a selected key after pane resizing without preventing manual scrolling',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0];
 const operation=vi.fn(),viewState=createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:200,scroll:400,time:1});
 const props={document,schema,time:1,seek:()=>{},move:async()=>{},operation,selectedKeys:[key.id]};
 const view=render(<CompositionTimeline {...props} view={viewState}/>);
 expect(operation).toHaveBeenCalledWith({type:'scroll',delta:-224});
 operation.mockClear();view.rerender(<CompositionTimeline {...props} view={{...viewState,scroll:500}}/>);expect(operation).not.toHaveBeenCalled();
 view.rerender(<CompositionTimeline {...props} time={0.5} view={{...viewState,scroll:500}}/>);
 expect(operation).toHaveBeenCalledWith({type:'scroll',delta:-424});
});

it('group handles reorder on pointer release and cancellation never commits',async()=>{
 const Group=defineComponent({id:'handle-group',parameters:{},component:()=>null});
 const Root=defineComponent({id:'handles',parameters:{a:field.component({label:'A组',component:Group}),b:field.component({label:'B组',component:Group})},component:()=>null});
 const nested=discoverComposition(defineComposition({id:'handles',component:Root,width:200,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(nested),values=document.instances[document.rootInstanceId].values;
 const a=(values.a as {$instance:string}).$instance,b=(values.b as {$instance:string}).$instance;
 const reorder=vi.fn(async()=>{});render(<CompositionTimeline document={document} schema={nested} time={0} seek={()=>{}} move={async()=>{}} reorder={reorder}/>);
 const handle=screen.getByRole('button',{name:'调整A组前后顺序'}),target=screen.getByRole('button',{name:'选择B组'});
 Object.defineProperty(window.document,'elementFromPoint',{configurable:true,value:()=>target});
 try {
  fireEvent.pointerDown(handle,{button:0,clientX:40,clientY:80});fireEvent.pointerMove(handle,{clientX:40,clientY:30});expect(reorder).not.toHaveBeenCalled();fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(handle,{clientX:40,clientY:30});expect(reorder).not.toHaveBeenCalled();
  fireEvent.pointerDown(handle,{button:0,clientX:40,clientY:80});fireEvent.pointerMove(handle,{clientX:40,clientY:30});fireEvent.pointerUp(handle,{clientX:40,clientY:30});await waitFor(()=>expect(reorder).toHaveBeenCalledExactlyOnceWith(a,b,0));
 } finally {delete (window.document as any).elementFromPoint;}
});

it('keeps subtrees ordered while hidden groups become inline context instead of rows',()=>{
 const Leaf=defineComponent({id:'nested-leaf',parameters:{},component:()=>null});
 const Group=defineComponent({id:'nested-group',parameters:{child:field.component({label:'子对象',component:Leaf})},component:()=>null});
 const Root=defineComponent({id:'nested-root',parameters:{a:field.component({label:'A组',component:Group}),b:field.component({label:'B组',component:Group})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'分组',component:Root,width:200,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(schema),before=structuredClone(document),root=document.rootInstanceId;
 const a=(document.instances[root].values.a as {$instance:string}).$instance,b=(document.instances[root].values.b as {$instance:string}).$instance;
 const ac=(document.instances[a].values.child as {$instance:string}).$instance,bc=(document.instances[b].values.child as {$instance:string}).$instance;
 const rows=timelineRows(document,schema,new Set(),[],[bc,a,b,ac]);
 expect(rows.map(row=>row.instanceId)).toEqual([root,a,ac,b,bc]);expect(rows.map(row=>row.depth)).toEqual([0,1,2,1,2]);
 const hidden=timelineRows(document,schema,new Set(),[root,a], [a,b]);expect(hidden.map(row=>row.instanceId)).toEqual([ac,b,bc]);
 expect(hidden.map(row=>row.depth)).toEqual([2,1,2]);expect(hidden.map(row=>row.displayDepth)).toEqual([0,0,1]);expect(hidden.map(row=>row.hiddenGroups)).toEqual([['A组'],[],[]]);
 expect(timelineRows(document,schema,new Set(),Object.keys(document.instances))).toEqual([]);expect(document).toEqual(before);
});

it('compacts nested hidden groups without changing keys, timing, selection or property disclosure',()=>{
 const Leaf=defineComponent({id:'compact-leaf',parameters:{x:field.number({label:'位置 X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:.1,value:2}]}})},component:()=>null});
 const Inner=defineComponent({id:'compact-inner',parameters:{leaf:field.component({label:'标题',component:Leaf,timing:{start:.2,duration:.5}})},component:()=>null});
 const Scene=defineComponent({id:'compact-scene',parameters:{inner:field.component({label:'内容',component:Inner,timing:{start:.5,duration:1}})},component:()=>null});
 const Root=defineComponent({id:'compact-root',parameters:{scene:field.component({label:'开场',component:Scene,timing:{start:1,duration:2}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'简化工程',component:Root,width:200,height:100,fps:30,duration:4}));
 const document=createCompositionDocument(schema),before=structuredClone(document),root=document.rootInstanceId;
 const scene=(document.instances[root].values.scene as {$instance:string}).$instance,inner=(document.instances[scene].values.inner as {$instance:string}).$instance,leaf=(document.instances[inner].values.leaf as {$instance:string}).$instance;
 const hiddenInstances=[root,scene,inner],selectInstance=vi.fn(),commitTiming=vi.fn(async()=>{});
 const props={document,schema,time:0,seek:()=>{},move:async()=>{},hiddenInstances,selectInstance,commitTiming,selectedInstances:[scene]};
 const view=render(<CompositionTimeline {...props}/>);
 expect(screen.queryByRole('button',{name:'选择开场'})).toBeNull();expect(screen.queryByRole('button',{name:'选择内容'})).toBeNull();
 expect(screen.getByTitle('所属组：开场 / 内容')).toBeTruthy();
 const row=screen.getByRole('button',{name:'选择标题'}).closest<HTMLElement>('.studio-timeline-row')!;
 expect(row.dataset.nodeDepth).toBe('3');expect(row.style.getPropertyValue('--timeline-depth')).toBe('0');
 expect(row.querySelector('.studio-time-range')?.getAttribute('title')).toContain('标题 · 1.70–2.20 s');
 expect(row.querySelector('.studio-timeline-key')?.getAttribute('title')).toBe('1.800 s');
 expect(screen.queryByRole('generic',{name:'图层时间范围'})).toBeNull();
 expect(screen.queryByRole('spinbutton',{name:'图层开始时间'})).toBeNull();
 expect(screen.queryByRole('spinbutton',{name:'图层结束时间'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'选择标题'}));expect(selectInstance).toHaveBeenCalledExactlyOnceWith(leaf);
 fireEvent.click(screen.getByRole('button',{name:'展开标题属性轨道'}));expect(screen.getByRole('button',{name:'选择位置 X'})).toBeTruthy();
 view.rerender(<CompositionTimeline {...props} labelsOnly/>);expect(screen.queryByRole('button',{name:'选择开场'})).toBeNull();expect(screen.getByTitle('所属组：开场 / 内容')).toBeTruthy();
 view.rerender(<CompositionTimeline {...props} hiddenInstances={[]}/>);expect(screen.getByRole('button',{name:'选择开场'})).toBeTruthy();expect(screen.queryByTitle('所属组：开场 / 内容')).toBeNull();
 expect(document).toEqual(before);expect(commitTiming).not.toHaveBeenCalled();
});

it('keeps sibling-only reordering when hidden groups put unrelated leaves at the same display depth',()=>{
 const Leaf=defineComponent({id:'compact-order-leaf',parameters:{},component:()=>null});
 const Group=defineComponent({id:'compact-order-group',parameters:{items:field.componentList({label:'元素',component:Leaf,initialItems:[{},{}]})},component:()=>null});
 const Root=defineComponent({id:'compact-order-root',parameters:{a:field.component({label:'A组',component:Group}),b:field.component({label:'B组',component:Group})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'简化排序',component:Root,width:200,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(schema),root=document.rootInstanceId,values=document.instances[root].values;
 const a=(values.a as {$instance:string}).$instance,b=(values.b as {$instance:string}).$instance;
 const [a1,a2]=(document.instances[a].values.items as {$instance:string}[]).map(ref=>ref.$instance),b1=(document.instances[b].values.items as {$instance:string}[])[0].$instance;
 const reorder=vi.fn(async()=>{});render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} reorder={reorder} hiddenInstances={[root,a,b]}/>);
 const row=(id:string)=>screen.getByTestId(`timeline-${id}`).closest<HTMLElement>('.studio-timeline-row')!;
 const handle=row(a1).querySelector('.studio-layer-drag-handle')!;
 Object.defineProperty(window.document,'elementFromPoint',{configurable:true,value:()=>row(b1)});
 try{
  // Pressing without moving past the 4px threshold does not flash drag states.
  fireEvent.pointerDown(handle,{button:0,clientX:40,clientY:80});
  expect(row(a2).hasAttribute('data-layer-drop-allowed')).toBe(false);
  fireEvent.pointerMove(handle,{clientX:40,clientY:30});
  expect(row(a2).dataset.layerDropAllowed).toBe('true');expect(row(b1).hasAttribute('data-layer-drop-allowed')).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('只能拖到同组图层，不能改变所属组');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.pointerUp(handle,{clientX:40,clientY:30});expect(reorder).not.toHaveBeenCalled();
 }finally{delete(window.document as any).elementFromPoint;}
});

it('only advertises sibling drop targets, rejects cross-group drops, and treats expanded sibling subtrees smoothly',async()=>{
 const Leaf=defineComponent({id:'drop-leaf',parameters:{},component:()=>null});
 const Group=defineComponent({id:'drop-group',parameters:{items:field.componentList({label:'内部',component:Leaf,initialItems:[{},{}]})},component:()=>null});
 const Root=defineComponent({id:'drop-root',parameters:{a:field.component({label:'A组',component:Group}),b:field.component({label:'B组',component:Group})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'拖动',component:Root,width:200,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(schema),root=document.rootInstanceId,values=document.instances[root].values;
 const a=(values.a as {$instance:string}).$instance,b=(values.b as {$instance:string}).$instance;
 const [a1]=(document.instances[a].values.items as {$instance:string}[]).map(ref=>ref.$instance);
 const [b1]=(document.instances[b].values.items as {$instance:string}[]).map(ref=>ref.$instance);
 const reorder=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} reorder={reorder}/>);
 const row=(id:string)=>screen.getByTestId(`timeline-${id}`).closest<HTMLElement>('.studio-timeline-row')!;

 // Dragging a child from A组 onto B组's child is cross-group and blocked cleanly without duplicate alert.
 const childHandle=row(a1).querySelector('.studio-layer-drag-handle')!;
 Object.defineProperty(window.document,'elementFromPoint',{configurable:true,value:()=>row(b1)});
 try {
  fireEvent.pointerDown(childHandle,{button:0,clientX:40,clientY:80});
  fireEvent.pointerMove(childHandle,{clientX:40,clientY:30});
  expect(row(b1).hasAttribute('data-layer-drop-allowed')).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('只能拖到同组图层，不能改变所属组');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.pointerUp(childHandle,{clientX:40,clientY:30});
  expect(reorder).not.toHaveBeenCalled();expect(screen.queryByRole('status')).toBeNull();
 } finally {delete (window.document as any).elementFromPoint;}

 // Dragging group A组 upward over expanded sibling group B组's subtree resolves to sibling B组 instead of false-blocking.
 const groupHandle=screen.getByRole('button',{name:'调整A组前后顺序'});
 Object.defineProperty(window.document,'elementFromPoint',{configurable:true,value:()=>row(b1)});
 try {
  fireEvent.pointerDown(groupHandle,{button:0,clientX:40,clientY:200});
  fireEvent.pointerMove(groupHandle,{clientX:40,clientY:60});
  expect(screen.queryByRole('status')).toBeNull();
  expect(row(b).getAttribute('data-layer-drop-allowed')).toBe('true');
  expect(row(b1).getAttribute('data-layer-drop-scope')).toBe('true');
  fireEvent.pointerUp(groupHandle,{clientX:40,clientY:60});
  await waitFor(()=>expect(reorder).toHaveBeenCalledExactlyOnceWith(a,b,0));
 } finally {delete (window.document as any).elementFromPoint;}
});

it('applies optimistic reorder immediately on drop, marks the settled row, and rolls back if commit fails',async()=>{
 const Item=defineComponent({id:'opt-item',parameters:{},component:()=>null});
 const Root=defineComponent({id:'opt-root',parameters:{a:field.component({label:'层A',component:Item}),b:field.component({label:'层B',component:Item}),c:field.component({label:'层C',component:Item})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'乐观排序',component:Root,width:200,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(schema),values=document.instances[document.rootInstanceId].values;
 const a=(values.a as {$instance:string}).$instance,b=(values.b as {$instance:string}).$instance,c=(values.c as {$instance:string}).$instance;
 let rejectCommit!:(error:Error)=>void;
 const reorder=vi.fn(()=>new Promise<void>((_resolve,reject)=>{rejectCommit=reject;}));
 const view=render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} reorder={reorder}/>);
 const ids=()=>Array.from(view.container.querySelectorAll<HTMLElement>('.studio-timeline-row')).map(el=>el.dataset.timelineInstance);
 // Foreground-to-background order places 层C above 层B above 层A.
 expect(ids()).toEqual([document.rootInstanceId,c,b,a]);
 const handle=screen.getByRole('button',{name:'调整层A前后顺序'});
 const targetC=screen.getByRole('button',{name:'选择层C'});
 Object.defineProperty(window.document,'elementFromPoint',{configurable:true,value:()=>targetC});
 try {
  fireEvent.pointerDown(handle,{button:0,clientX:40,clientY:160});
  fireEvent.pointerMove(handle,{clientX:40,clientY:50});
  expect(view.container.querySelector('.studio-layer-drag-ghost')).toBeTruthy();
  expect(view.container.querySelector('.studio-layer-drop-beam')).toBeTruthy();
  fireEvent.pointerUp(handle,{clientX:40,clientY:50});
  // Before RPC settles, rows are already in the dropped order with landing confirmation.
  expect(ids()).toEqual([document.rootInstanceId,a,c,b]);
  expect(view.container.querySelector(`[data-timeline-instance="${a}"]`)?.hasAttribute('data-layer-settled')).toBe(true);
  // If commit fails, order rolls back cleanly and surfaces the error.
  await act(async()=>{rejectCommit(new Error('排序失败'));});
  await waitFor(()=>expect(ids()).toEqual([document.rootInstanceId,c,b,a]));
  expect(screen.getByRole('alert').textContent).toBe('排序失败');
 } finally {delete (window.document as any).elementFromPoint;}
});

it('keeps the drop preview until save completes and does not scroll or start another edit mid-gesture',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0].id;
 let finish!:()=>void;
 const move=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),operation=vi.fn(),gesture=vi.fn(),selectKey=vi.fn(),inspect=vi.fn();
 const props={document,schema,time:0,view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100,scroll:50}),seek:vi.fn(),move,operation,selectKey,onKeyframeGestureChange:gesture,onToggleCurveMode:inspect};
 const view=render(<CompositionTimeline {...props}/>),lane=screen.getByTestId(`timeline-${id}`);
 const marker=screen.getByRole('button',{name:`Timeline keyframe ${key}`});
 gesture.mockClear();operation.mockClear();
 fireEvent.pointerDown(marker,{button:0,clientX:80});
 expect(gesture).toHaveBeenLastCalledWith(true);
 expect(gesture.mock.invocationCallOrder[0]).toBeLessThan(selectKey.mock.invocationCallOrder[0]);
 view.rerender(<CompositionTimeline {...props} selectedKeys={[key]}/>);
 expect(operation).not.toHaveBeenCalled();
 fireEvent.pointerMove(lane,{clientX:100});fireEvent.pointerUp(lane,{clientX:100});
 await waitFor(()=>expect(move).toHaveBeenCalledExactlyOnceWith(id,'x',key,1.2));
 expect(marker.style.left).toBe('70px');expect(gesture).not.toHaveBeenCalledWith(false);
 fireEvent.pointerDown(marker,{button:0,clientX:100});fireEvent.pointerUp(lane,{clientX:120});
 expect(move).toHaveBeenCalledTimes(1);
 const saved=structuredClone(document);saved.revision++;saved.instances[id].tracks.x.keyframes[0].time=1.2;
 view.rerender(<CompositionTimeline {...props} document={saved} selectedKeys={[key]}/>);
 expect(marker.style.left).toBe('70px');
 finish();await waitFor(()=>expect(gesture).toHaveBeenLastCalledWith(false));
 expect(marker.style.left).toBe('70px');expect(inspect).not.toHaveBeenCalled();
 fireEvent.pointerDown(marker,{button:0,clientX:100});fireEvent.pointerUp(lane,{clientX:100});
 expect(inspect).not.toHaveBeenCalled();
 fireEvent.doubleClick(marker);expect(inspect).toHaveBeenCalledOnce();expect(move).toHaveBeenCalledTimes(1);
});
it('uses the release position for quick drags and reverts the preview when saving fails',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0].id;
 const move=vi.fn(async()=>{throw new Error('Document changed');}),gesture=vi.fn();
 render(<CompositionTimeline document={document} schema={schema} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100,scroll:50})} seek={()=>{}} move={move} onKeyframeGestureChange={gesture}/>);
 const marker=screen.getByRole('button',{name:`Timeline keyframe ${key}`}),lane=screen.getByTestId(`timeline-${id}`);
 fireEvent.pointerDown(marker,{button:0,clientX:80});fireEvent.pointerUp(lane,{clientX:100});
 await waitFor(()=>expect(move).toHaveBeenCalledExactlyOnceWith(id,'x',key,1.2));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('Document changed'));
 expect(marker.style.left).toBe('50px');expect(gesture).toHaveBeenLastCalledWith(false);
});
it('keeps the final key position after capture loss and a reply before document publication',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0].id;
 let finish!:()=>void;
 const move=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),gesture=vi.fn();
 const props={document,schema,time:0,view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100,scroll:50}),seek:vi.fn(),move,onKeyframeGestureChange:gesture};
 const ui=render(<CompositionTimeline {...props}/>),button=screen.getByRole('button',{name:`Timeline keyframe ${key}`});
 fireEvent.pointerDown(button,{button:0,clientX:80});fireEvent.pointerMove(window,{clientX:100});
 fireEvent.lostPointerCapture(button);fireEvent.pointerUp(window,{clientX:120});fireEvent.pointerUp(window,{clientX:140});
 expect(move).toHaveBeenCalledExactlyOnceWith(id,'x',key,1.4);
 await act(async()=>finish());
 fireEvent.blur(window);fireEvent.keyDown(window,{key:'Escape'});
 ui.rerender(<CompositionTimeline {...props} document={structuredClone(document)}/>);
 expect(button.style.left).toBe('90px');expect(gesture).toHaveBeenLastCalledWith(true);
 fireEvent.pointerDown(button,{button:0,clientX:120});fireEvent.pointerUp(window,{clientX:160});expect(move).toHaveBeenCalledOnce();
 const saved=structuredClone(document);saved.revision++;saved.instances[id].tracks.x.keyframes[0].time=1.4;
 ui.rerender(<CompositionTimeline {...props} document={saved}/>);
 expect(button.style.left).toBe('90px');expect(gesture).toHaveBeenLastCalledWith(false);
});
it('overrides the native keyframe context menu and dispatches removal for the clicked key',async()=>{
 const document=createCompositionDocument(schema),commitKeys=vi.fn(async()=>{}),selectKeys=vi.fn(),toggle=vi.fn();
 const {container}=render(<CompositionTimeline document={document} schema={schema} time={.75} seek={()=>{}} move={async()=>{}} commitKeys={commitKeys} selectKeys={selectKeys} onToggleCurveMode={toggle}/>);
 const key=container.querySelector('[data-keyframe-id]')!;
 expect(fireEvent.contextMenu(key,{clientX:100,clientY:100})).toBe(false);
 expect(selectKeys).toHaveBeenCalledOnce();expect(await screen.findByRole('menuitem',{name:'显示运动曲线'})).toBeTruthy();
 fireEvent.pointerUp(screen.getByRole('menuitem',{name:'删除选中关键帧'}),{button:2});expect(commitKeys).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('menuitem',{name:'删除选中关键帧'}));
 await waitFor(()=>expect(commitKeys).toHaveBeenCalledOnce());
 expect(commitKeys.mock.calls[0]).toEqual([[{type:'keyframes/selection',operation:'remove',keys:selectKeys.mock.calls[0][0],time:.75}],document.revision]);
 expect(toggle).not.toHaveBeenCalled();
});
it('previews a range move with descendant keys, cancels on Escape and commits one timing edit on release', async () => {
  const Child=defineComponent({id:'range-child',parameters:{x:field.number({label:'位置',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}]}})},component:()=>null});
  const Root=defineComponent({id:'range-root',parameters:{child:field.component({label:'标题',component:Child,timing:{start:.5,duration:1}})},component:()=>null});
  const contract=discoverComposition(defineComposition({id:'ranges',component:Root,width:200,height:100,duration:5,fps:30}));
  const document=createCompositionDocument(contract),id=(document.instances[document.rootInstanceId].values.child as {$instance:string}).$instance;
  const commit=vi.fn(async(_id:string,_timing:import('@motionharness/sdk').InstanceTiming,_revision:number)=>{}),preview=vi.fn();
  render(<CompositionTimeline document={document} schema={contract} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={async()=>{}} selectedInstances={[id]} commitTiming={commit} previewTiming={preview}/>);
  let bar=screen.getByRole('button',{name:'整体移动标题'});
  const listing=vi.spyOn(keyframeQueries,'listCompositionKeyframeData');
  fireEvent.pointerDown(bar,{button:0,clientX:100});fireEvent.pointerMove(bar,{clientX:120});
  await waitFor(()=>expect(preview.mock.calls.at(-1)?.[0].instances[id].timing.start).toBeCloseTo(.7));
  expect(screen.getByRole('button',{name:`Timeline keyframe ${document.instances[id].tracks.x.keyframes[0].id}`}).style.left).toBe('70px');
  expect(listing).not.toHaveBeenCalled();
  fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(bar,{clientX:120});expect(commit).not.toHaveBeenCalled();
  bar=screen.getByRole('button',{name:'整体移动标题'});
  fireEvent.pointerDown(bar,{button:0,clientX:100});fireEvent.pointerUp(bar,{clientX:120});
  await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
  expect(commit.mock.calls[0]).toEqual([id,{start:.7,duration:1},0]);
  expect(document.instances[id].timing.start).toBe(.5);
});
it('reveals keys from outside the viewport while moving a range and restores them on cancellation', async()=>{
 const Child=defineComponent({id:'moving-offscreen-child',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:2,value:1}]}})},component:()=>null});
 const Root=defineComponent({id:'moving-offscreen-root',parameters:{child:field.component({label:'Offscreen',component:Child,timing:{start:-1,duration:4}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'moving-offscreen',component:Root,width:200,height:100,duration:5,fps:30}));
 const document=createCompositionDocument(contract),id=(document.instances[document.rootInstanceId].values.child as {$instance:string}).$instance,key=document.instances[id].tracks.x.keyframes[0].id;
 render(<CompositionTimeline document={document} schema={contract} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={async()=>{}} commitTiming={async()=>{}}/>);
 expect(screen.queryByRole('button',{name:`Timeline keyframe ${key}`})).toBeNull();
 const bar=screen.getByRole('button',{name:'整体移动Offscreen'});
 fireEvent.pointerDown(bar,{button:0,clientX:40});fireEvent.pointerMove(bar,{clientX:190});
 await waitFor(()=>expect(screen.getByRole('button',{name:`Timeline keyframe ${key}`}).style.left).toBe('50px'));
 fireEvent.keyDown(window,{key:'Escape'});
 expect(screen.queryByRole('button',{name:`Timeline keyframe ${key}`})).toBeNull();
});
it('trims the head without moving keys and hides summary keys only while their property rows are expanded', async()=>{
  const Child=defineComponent({id:'trim-child',parameters:{x:field.number({label:'位置',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}]}})},component:()=>null});
  const Root=defineComponent({id:'trim-root',parameters:{child:field.component({label:'标题',component:Child,timing:{start:.5,duration:1}})},component:()=>null});
  const contract=discoverComposition(defineComposition({id:'trim',component:Root,width:200,height:100,duration:5,fps:30})),document=createCompositionDocument(contract);
  const id=(document.instances[document.rootInstanceId].values.child as {$instance:string}).$instance,commit=vi.fn(async(_id:string,_timing:import('@motionharness/sdk').InstanceTiming,_revision:number)=>{});
  render(<CompositionTimeline document={document} schema={contract} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={async()=>{}} selectedInstances={[id]} commitTiming={commit}/>);
  const edge=screen.getByRole('button',{name:'调整标题开始时间'});
  fireEvent.pointerDown(edge,{button:0,clientX:100});fireEvent.pointerUp(edge,{clientX:120});
  await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
  expect(commit.mock.calls[0][1]).toMatchObject({start:.7,duration:.8});expect(commit.mock.calls[0][1].offset).toBeCloseTo(.2);
  const key=document.instances[id].tracks.x.keyframes[0];
  expect(screen.getByRole('button',{name:`Timeline keyframe ${key.id}`})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'展开标题属性轨道'}));
  expect(screen.getAllByRole('button',{name:`Timeline keyframe ${key.id}`})).toHaveLength(1);
  expect(screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}).closest('[data-property-row]')).toBeTruthy();
});

it('clears only its own range preview on context changes and Activity hide, retaining no obsolete draft',async()=>{
 const Child=defineComponent({id:'range-lifetime-child',parameters:{},component:()=>null});
 const Root=defineComponent({id:'range-lifetime-root',parameters:{child:field.component({label:'标题',component:Child,timing:{start:.5,duration:1}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'range-lifetime',component:Root,width:200,height:100,duration:5,fps:30}));
 const document=createCompositionDocument(contract),commit=vi.fn(async()=>{}),preview=vi.fn();
 const props={document,schema:contract,time:0,view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100}),seek:()=>{},move:async()=>{},commitTiming:commit,previewTiming:preview};
 const content=(context:string,hidden=false)=><Activity mode={hidden?'hidden':'visible'}><CompositionTimeline {...props} contextKey={context}/></Activity>;
 const view=render(content('before'));
 expect(preview).not.toHaveBeenCalled();
 view.rerender(content('idle-time-change'));expect(preview).not.toHaveBeenCalled();
 const move=async()=>{const count=preview.mock.calls.length,bar=screen.getByRole('button',{name:'整体移动标题'});fireEvent.pointerDown(bar,{button:0,clientX:100});fireEvent.pointerMove(bar,{clientX:120});await waitFor(()=>expect(preview).toHaveBeenCalledTimes(count+1));return bar;};
 const bar=await move();expect(preview).toHaveBeenCalledTimes(1);
 view.rerender(content('new-time'));expect(preview).toHaveBeenCalledTimes(2);expect(preview).toHaveBeenLastCalledWith(undefined);
 fireEvent.pointerUp(bar,{clientX:120});expect(commit).not.toHaveBeenCalled();
 view.rerender(content('another-time'));expect(preview).toHaveBeenCalledTimes(2);
 await move();expect(preview).toHaveBeenCalledTimes(3);
 view.rerender(content('another-time',true));await waitFor(()=>expect(preview).toHaveBeenCalledTimes(4));expect(preview).toHaveBeenLastCalledWith(undefined);
 view.rerender(content('restored'));await waitFor(()=>expect(screen.getByRole('button',{name:'整体移动标题'})).toBeTruthy());
 expect(screen.getByRole('button',{name:'整体移动标题'}).parentElement?.getAttribute('title')).toContain('0.50–1.50');
 fireEvent.pointerUp(screen.getByRole('button',{name:'整体移动标题'}),{clientX:120});expect(commit).not.toHaveBeenCalled();
});

it('keeps a trim handle focused and enabled when its preview is echoed by the parent',async()=>{
 const Child=defineComponent({id:'echo-trim-child',parameters:{},component:()=>null});
 const Root=defineComponent({id:'echo-trim-root',parameters:{child:field.component({label:'Trim',component:Child,timing:{start:.5,duration:1}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'echo-trim',component:Root,width:200,height:100,duration:5,fps:30})),document=createCompositionDocument(contract),commit=vi.fn(async()=>{});
 function App(){const [preview,setPreview]=useState<typeof document>();return <CompositionTimeline document={document} schema={contract} previewDocument={preview} previewTiming={next=>setPreview(next)} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={async()=>{}} commitTiming={commit}/>;}
 render(<App/>);
 const edge=screen.getByRole('button',{name:'调整Trim结束时间'}) as HTMLButtonElement;
 fireEvent.pointerDown(edge,{button:0,clientX:150});fireEvent.pointerMove(edge,{clientX:170});
 await waitFor(()=>expect(edge.parentElement?.title).toContain('0.50–1.70'));
 expect(edge.disabled).toBe(false);expect(globalThis.document.activeElement).toBe(edge);
 fireEvent.keyDown(edge,{key:'Escape'});fireEvent.pointerUp(edge,{clientX:170});
 expect(commit).not.toHaveBeenCalled();expect(edge.parentElement?.title).toContain('0.50–1.50');
});

it('selects fixed range bars by pointer or keyboard without seeking or editing timing',()=>{
 const document=createCompositionDocument(schema),selectInstance=vi.fn(),seek=vi.fn(),commitTiming=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={schema} time={0} view={createTimelineState({duration:5,fps:30,width:200})} seek={seek} move={async()=>{}} selectInstance={selectInstance} selectedInstances={[document.rootInstanceId]} commitTiming={commitTiming}/>);
 const bar=screen.getByRole('button',{name:'选择图层：timeline'});
 expect(bar.hasAttribute('disabled')).toBe(false);
 expect(bar.getAttribute('aria-pressed')).toBe('true');
 fireEvent.pointerDown(bar,{button:0,clientX:100});fireEvent.pointerMove(bar,{clientX:120});fireEvent.pointerUp(bar,{clientX:120});
 expect(selectInstance).toHaveBeenCalledExactlyOnceWith(document.rootInstanceId);
 fireEvent.click(bar,{detail:0});
 expect(selectInstance).toHaveBeenCalledTimes(2);
 fireEvent.keyDown(bar,{key:'ArrowRight'});
 expect(commitTiming).not.toHaveBeenCalled();expect(seek).not.toHaveBeenCalled();
});

it('selects editable range bars immediately while a small click does not change time or timing',()=>{
 const Child=defineComponent({id:'click-child',parameters:{},component:()=>null});
 const Root=defineComponent({id:'click-root',parameters:{child:field.component({label:'标题',component:Child,timing:{start:.5,duration:1}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'click-ranges',component:Root,width:200,height:100,duration:5,fps:30})),document=createCompositionDocument(contract);
 const id=(document.instances[document.rootInstanceId].values.child as {$instance:string}).$instance,selectInstance=vi.fn(),seek=vi.fn(),commitTiming=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={contract} time={0} view={createTimelineState({duration:5,fps:30,width:200})} seek={seek} move={async()=>{}} selectInstance={selectInstance} commitTiming={commitTiming}/>);
 const bar=screen.getByRole('button',{name:'整体移动标题'});
 fireEvent.pointerDown(bar,{button:0,clientX:100});
 expect(selectInstance).toHaveBeenCalledExactlyOnceWith(id);
 fireEvent.pointerUp(bar,{clientX:101});fireEvent.click(bar,{detail:1});
 expect(selectInstance).toHaveBeenCalledTimes(1);expect(commitTiming).not.toHaveBeenCalled();expect(seek).not.toHaveBeenCalled();
});
it('advances only playhead visuals when time changes and dispatches marker events at the latest time',()=>{
 const document=createCompositionDocument(schema),seek=vi.fn(),operation=vi.fn();
 const mapping=createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100,scroll:0});
 const props={document,schema,time:0,view:mapping,seek,operation,move:async()=>{},selectedKeys:[] as string[]};
 const view=render(<CompositionTimeline {...props}/>),key=view.container.querySelector<HTMLButtonElement>('[data-keyframe-id]')!;
 operation.mockClear();
 view.rerender(<CompositionTimeline {...props} time={3} selectedKeys={[]}/>);
 expect(view.container.querySelector('[data-keyframe-id]')).toBe(key);
 expect(view.container.querySelector<HTMLElement>('.studio-playhead-line')?.style.left).toBe('300px');
 // One playhead crosses every row and section heading instead of a segment per row.
 expect(view.container.querySelectorAll('.studio-playhead-line')).toHaveLength(1);
 expect(view.container.querySelector('.studio-timeline-track-area>.studio-timeline-playhead-layer>.studio-playhead-line')).toBeTruthy();
 // The ruler sticks within the whole track area, so it stays on top over the audio section too.
 expect(view.container.querySelector('.studio-timeline-track-area>.studio-timeline-ruler-row:first-child')).toBeTruthy();
 expect(operation).not.toHaveBeenCalled();
 fireEvent.pointerDown(key,{button:0,clientX:130});
 expect(seek).toHaveBeenLastCalledWith(3);
 fireEvent.pointerCancel(key);
});
it('memoized rows skip clock-only renders but use the command committed at pointer release',async()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0];
 const first=vi.fn(async()=>{}),released=vi.fn(async()=>{}),later=vi.fn(async()=>{}),seek=vi.fn(),nextSeek=vi.fn(),checkbox=vi.fn(()=>null);
 const props={document,schema,time:0,view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100}),seek,move:first,curveCheckbox:checkbox};
 const view=render(<CompositionTimeline {...props}/>);
 checkbox.mockClear();
 view.rerender(<CompositionTimeline {...props} time={3} seek={nextSeek} move={released}/>);
 expect(checkbox).not.toHaveBeenCalled();
 const marker=screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}),lane=screen.getByTestId(`timeline-${id}`);
 fireEvent.pointerDown(marker,{button:0,clientX:130});
 expect(nextSeek).toHaveBeenLastCalledWith(3);expect(seek).not.toHaveBeenCalled();
 fireEvent.pointerUp(lane,{clientX:150});
 view.rerender(<CompositionTimeline {...props} time={3} move={later}/>);
 await waitFor(()=>expect(released).toHaveBeenCalledExactlyOnceWith(id,'x',key.id,1.2));
 expect(first).not.toHaveBeenCalled();expect(later).not.toHaveBeenCalled();
});
it('memoized range controls use updated command callbacks without rebuilding their row',async()=>{
 const Child=defineComponent({id:'range-port-child',parameters:{},component:()=>null});
 const Root=defineComponent({id:'range-port-root',parameters:{child:field.component({label:'标题',component:Child,timing:{start:.5,duration:1}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'range-port',component:Root,width:200,height:100,duration:5,fps:30}));
 const document=createCompositionDocument(contract),first=vi.fn(async()=>{}),latest=vi.fn(async()=>{}),checkbox=vi.fn(()=>null);
 const props={document,schema:contract,time:0,view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100}),seek:()=>{},move:async()=>{},commitTiming:first,curveCheckbox:checkbox};
 const view=render(<CompositionTimeline {...props}/>);checkbox.mockClear();
 view.rerender(<CompositionTimeline {...props} commitTiming={latest}/>);
 expect(checkbox).not.toHaveBeenCalled();
 const bar=screen.getByRole('button',{name:'整体移动标题'});
 fireEvent.pointerDown(bar,{button:0,clientX:100});fireEvent.pointerUp(bar,{clientX:120});
 await waitFor(()=>expect(latest).toHaveBeenCalledOnce());expect(first).not.toHaveBeenCalled();
 expect(latest.mock.calls[0]).toEqual([expect.any(String),expect.objectContaining({start:.7}),0]);
});

it('uses the committed playhead when a clock update suspends',async()=>{
 const document=createCompositionDocument(schema),seek=vi.fn(),pending=new Promise(()=>{});
 let update!:(time:number)=>void;
 function Block({time}:{time:number}){if(time===3)throw pending;return null;}
 function App(){
  const [time,setTime]=useState(0);update=setTime;
  return <Suspense fallback="Pending timeline"><CompositionTimeline document={document} schema={schema} time={time} seek={seek} move={async()=>{}}/><Block time={time}/></Suspense>;
 }
 const view=render(<App/>);
 await act(async()=>{startTransition(()=>update(3));});
 expect(screen.queryByText('Pending timeline')).toBeNull();
 const marker=view.container.querySelector('[data-keyframe-id]')!;
 fireEvent.pointerDown(marker,{button:0,clientX:130});
 expect(seek).toHaveBeenCalledExactlyOnceWith(0);
 fireEvent.pointerCancel(marker);
});

it('opens blank timeline actions at the pointer time without seeking until an action is selected',async()=>{
 const document=createCompositionDocument(schema),seek=vi.fn(),addMarkerAt=vi.fn();
 render(<CompositionTimeline document={document} schema={schema} time={0} seek={seek} move={async()=>{}} addMarkerAt={addMarkerAt} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:40})}/>);
 const ruler=screen.getByRole('slider',{name:'Timeline position'});
 fireEvent.contextMenu(ruler,{clientX:110,clientY:20});
 expect(seek).not.toHaveBeenCalled();
 fireEvent.click(await screen.findByRole('menuitem',{name:'在此处添加 AI 标记'}));
 expect(addMarkerAt).toHaveBeenCalledWith(2);
 expect(seek).not.toHaveBeenCalled();
});
it('opens layer actions while protecting the root from duplication and removal',async()=>{
 const document=createCompositionDocument(schema),seek=vi.fn();
 render(<CompositionTimeline document={document} schema={schema} time={0} seek={seek} move={async()=>{}} commitKeys={async()=>{}}/>);
 fireEvent.contextMenu(screen.getByRole('button',{name:'选择timeline'}),{clientX:45,clientY:25});
 expect((await screen.findByRole('menuitem',{name:'删除选中图层'})).getAttribute('aria-disabled')).toBe('true');
 expect(screen.getByRole('menuitem',{name:'复制选中图层'}).getAttribute('aria-disabled')).toBe('true');
 expect(seek).not.toHaveBeenCalled();
});
it('keeps layer context actions available in the curve panel heading view',async()=>{
 const document=createCompositionDocument(schema);
 render(<CompositionTimeline labelsOnly document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} commitKeys={async()=>{}}/>);
 fireEvent.contextMenu(screen.getByRole('button',{name:'选择timeline'}),{clientX:45,clientY:25});
 expect(await screen.findByRole('menuitem',{name:'选择图层'})).toBeTruthy();
});

it('opens retime controls from a layer context menu and renders one inline strip per instance',async()=>{
 const document=createCompositionDocument(schema),openRetime=vi.fn();
 const ui=render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} openRetime={openRetime} renderRetime={id=><div data-testid={`retime-${id}`}>Speed strip</div>} disclosure={[new Set([document.rootInstanceId]),()=>{}]} commitKeys={async()=>{}}/>);
 expect(ui.container.querySelectorAll('[data-retime-open]')).toHaveLength(1);expect(screen.getAllByText('Speed strip')).toHaveLength(1);
 fireEvent.contextMenu(screen.getByRole('button',{name:'选择timeline'}),{clientX:45,clientY:25});fireEvent.click(await screen.findByRole('menuitem',{name:'变速控制'}));expect(openRetime).toHaveBeenCalledWith(document.rootInstanceId);
});
it('shows projected keyframe movement during a retime preview without changing the saved document',()=>{
 const document=createCompositionDocument(schema),preview=structuredClone(document),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0];
 preview.version=2;preview.instances[id].timeRemap={keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:5,value:2.5,easing:'linear'}]};
 const props={document,schema,time:0,seek:()=>{},move:async()=>{},view:createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:40})};
 const ui=render(<CompositionTimeline {...props}/>),read=()=>ui.container.querySelector<HTMLElement>(`[data-keyframe-id="${key.id}"]`)!.style.left;
 const initial=read();ui.rerender(<StudioThemeProvider><CompositionTimeline {...props} previewDocument={preview}/></StudioThemeProvider>);
 expect(read()).not.toBe(initial);expect(document.instances[id].timeRemap).toBeUndefined();
});
it('does not select a layer from empty heading space but selects a native time-map property heading',()=>{
 const document=createCompositionDocument(schema);document.version=2;const id=document.rootInstanceId;document.instances[id].timeRemap={keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:5,value:5,easing:'linear'}]};const selectInstance=vi.fn();
 const ui=render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} selectInstance={selectInstance} disclosure={[new Set([id]),()=>{}]} renderRetime={()=> <div>Speed strip</div>}/>);
 fireEvent.click(ui.container.querySelector('.studio-timeline-track-heading')!);expect(selectInstance).not.toHaveBeenCalled();
 selectInstance.mockClear();fireEvent.click(screen.getByRole('button',{name:'选择时间重映射'}));expect(selectInstance).toHaveBeenLastCalledWith(id,expect.objectContaining({instanceId:id,channel:'time-remap',keyframeId:'r0'}));
});
it('hides the project container while retaining its child rows at the top level',()=>{
 const Child=defineComponent({id:'timeline-child',parameters:{},component:()=>null}),Root=defineComponent({id:'timeline-project',parameters:{child:field.component({label:'Child',component:Child})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'Project',component:Root,width:100,height:100,duration:3,fps:30})),document=createCompositionDocument(contract);
 render(<CompositionTimeline document={document} schema={contract} hiddenInstances={[document.rootInstanceId]} time={0} seek={()=>{}} move={async()=>{}}/>);
 expect(screen.queryByRole('button',{name:'选择Project'})).toBeNull();expect(screen.getByRole('button',{name:'选择Child'})).toBeTruthy();
});
it('preserves an overlapping row DOM node when it becomes the first row after a virtual spacer',()=>{
 const document=createCompositionDocument(schema),base=timelineRows(document,schema,new Set())[0];
 const rows=['first','kept','last'].map(id=>({...base,id,label:id}));
 function Harness({indexes}:{indexes:number[]}){
  const ports=useRef({} as TimelineRowActions);
  return <TimelineRowsView rows={rows} indexes={indexes} offsets={[0,46.44,92.88,139.32]} document={document} ports={ports}
   geometry={{width:200,scroll:0,pixelsPerSecond:40}} grid={40} selectedKeys={new Set()} selectedInstances={[]} expanded={new Set()}
   owners={new Map()} movableInstances={new Set()} labelsOnly={false} locked={false} orderDisabled={false} visibilityDisabled={false}
   ranges={new Map()} rangeDisabled={false} rangeSelectionDisabled={false} keysDisabled={false}/>;
 }
 const ui=render(<Harness indexes={[0,1]}/>),kept=ui.container.querySelector('[data-timeline-row-id="kept"]');
 expect(kept).toBeTruthy();
 ui.rerender(<Harness indexes={[1,2]}/>);
 expect(ui.container.querySelector('[data-timeline-row-id="kept"]')).toBe(kept);
});

it.each([false,true])('snaps a released key to the playhead, including a fast drag, with Alt=%s',async altKey=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,key=document.instances[id].tracks.x.keyframes[0],move=vi.fn(async()=>{});
 render(<CompositionTimeline document={document} schema={schema} time={1.5} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} seek={()=>{}} move={move}/>);
 const button=screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}),lane=screen.getByTestId(`timeline-${id}`);
 fireEvent.pointerDown(button,{button:0,clientX:130});fireEvent.pointerUp(lane,{clientX:176,altKey});
 await waitFor(()=>expect(move).toHaveBeenCalledExactlyOnceWith(id,'x',key.id,altKey?1.46:1.5));
});
it('jumps to adjacent keys from a position between keys and selects their references',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,first=document.instances[id].tracks.x.keyframes[0];document.instances[id].tracks.x.keyframes.push({...first,id:'next-key',time:2});
 const seek=vi.fn(),selectKeys=vi.fn();render(<CompositionTimeline document={document} schema={schema} time={1.5} selectedKeys={[first.id]} seek={seek} move={async()=>{}} selectKeys={selectKeys}/>);
 fireEvent.click(screen.getByRole('button',{name:'上一个关键帧'}));expect(seek).toHaveBeenLastCalledWith(1);expect(selectKeys).toHaveBeenLastCalledWith([expect.objectContaining({keyframeId:first.id})],false);
 fireEvent.click(screen.getByRole('button',{name:'下一个关键帧'}));expect(seek).toHaveBeenLastCalledWith(2);expect(selectKeys).toHaveBeenLastCalledWith([expect.objectContaining({keyframeId:'next-key'})],false);
});

it('disables heading navigation only for an empty selection, including at an existing key time',()=>{
 const document=createCompositionDocument(schema),seek=vi.fn(),selectKeys=vi.fn(),addKeysAt=vi.fn(),id=document.rootInstanceId;
 const props={document,schema,time:1,seek,move:async()=>{},selectKeys,addKeysAt,canAddKeysAt:()=>true};
 const view=render(<CompositionTimeline {...props}/>);
 const buttons=Array.from(view.container.querySelectorAll<HTMLButtonElement>('.studio-keyframe-navigation button'));
 expect(buttons).toHaveLength(3);for(const button of buttons){expect(button.disabled).toBe(true);fireEvent.click(button);}
 expect(seek).not.toHaveBeenCalled();expect(selectKeys).not.toHaveBeenCalled();expect(addKeysAt).not.toHaveBeenCalled();
 view.rerender(<CompositionTimeline {...props} selectedInstances={[id]}/>);
 expect(screen.getByRole<HTMLButtonElement>('button',{name:'选中当前关键帧'}).disabled).toBe(false);
 const key=document.instances[id].tracks.x.keyframes[0];
 view.rerender(<CompositionTimeline {...props} selectedKeys={[key.id]}/>);
 expect(screen.getByRole<HTMLButtonElement>('button',{name:'选中当前关键帧'}).disabled).toBe(false);
 view.rerender(<CompositionTimeline {...props} labelsOnly/>);
 for(const button of view.container.querySelectorAll<HTMLButtonElement>('.studio-keyframe-navigation button'))expect(button.disabled).toBe(true);
});
it('keeps keyframe selection when the browser sends a click on rows after marquee release',async()=>{
 const {createStudioSession}=await import('../src/studio/session.js');const {createPlaybackController}=await import('../src/studio/playback.js');const {useKeyframeDeselection}=await import('../src/studio/useKeyframeDeselection.js');
 const document=createCompositionDocument(schema),session=createStudioSession(document,schema,'one',createPlaybackController({duration:document.settings.duration}));
 const key=document.instances[document.rootInstanceId].tracks.x.keyframes[0];
 session.dispatch({type:'select',keyframes:{keys:[{instanceId:document.rootInstanceId,parameter:'x',keyframeId:key.id}]}});
 function Harness(){useKeyframeDeselection(session);return <CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}}/>;}
 const ui=render(<Harness/>);fireEvent.click(ui.container.querySelector('.studio-timeline-rows')!);
 expect(session.read().selection.keys.map(key=>key.keyframeId)).toEqual([key.id]);ui.unmount();session.dispose();
});
it('owns mixed clip and ruler-marker marquee with live preview, real time bounds and one commit',async()=>{
 const {editCompositionMarkers,listCompositionMarkers}=await import('@motionharness/core/composition-markers');
 const {TimeMarkerLane}=await import('../src/components/timeline/TimeMarkerLane.js');
 const Child=defineComponent({id:'mixed-child',parameters:{},component:()=>null});
 const Root=defineComponent({id:'mixed-root',parameters:{a:field.component({label:'A',component:Child,timing:{start:1,duration:1}}),b:field.component({label:'B',component:Child,timing:{start:3,duration:1}}),c:field.component({label:'C',component:Child,timing:{start:1,duration:1}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'mixed',component:Root,width:200,height:100,duration:5,fps:30}));
 const document=editCompositionMarkers(createCompositionDocument(contract),contract,{operation:'upsert',markers:[{id:'note',label:'Note',timeSpace:'project',start:1.5}],expectedRevision:0});
 const selectMarquee=vi.fn(),seek=vi.fn();const ui=render(<CompositionTimeline document={document} schema={contract} time={0} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:100})} hiddenInstances={[document.rootInstanceId]} seek={seek} move={async()=>{}} selectMarquee={selectMarquee} renderMarkers={view=><TimeMarkerLane markers={listCompositionMarkers(document,contract)} selected={[]} view={view} select={vi.fn()} open={vi.fn()}/>}/>);
 const root=ui.container.querySelector<HTMLElement>('.studio-timeline')!,rows=ui.container.querySelector<HTMLElement>('.studio-timeline-rows')!,ruler=ui.getByRole('slider',{name:'Timeline position'});
 root.getBoundingClientRect=()=>new DOMRect(100,0,200,220);rows.getBoundingClientRect=()=>new DOMRect(100,32,200,140);ruler.getBoundingClientRect=()=>new DOMRect(100,0,200,32);
 fireEvent.pointerDown(rows,{button:0,clientX:110,clientY:175});fireEvent.pointerMove(root,{clientX:270,clientY:10});
 await waitFor(()=>expect(ui.getByRole('button',{name:'Note · 1.5 s'}).getAttribute('aria-pressed')).toBe('true'));
 expect(selectMarquee).not.toHaveBeenCalled();expect(ui.container.querySelectorAll('.studio-time-range[data-selected]')).toHaveLength(2);
 fireEvent.pointerUp(root,{clientX:270,clientY:10});fireEvent.click(root,{detail:1});expect(selectMarquee).toHaveBeenCalledTimes(1);const selection=selectMarquee.mock.calls[0][0];
 expect(selection.markers).toEqual([{id:'note',occurrenceTime:1.5}]);expect(selection.instances).toHaveLength(2);expect(new Set(selection.instances)).toEqual(new Set(['a','c'].map(name=>(document.instances[document.rootInstanceId].values[name] as {$instance:string}).$instance)));expect(seek).not.toHaveBeenCalled();
});


it('clears layer selection on track whitespace without selecting its row, and distinguishes ruler seeks from keyframe seeks',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,selectInstance=vi.fn(),selectMarquee=vi.fn(),seek=vi.fn(),seekTimeline=vi.fn();
 const ui=render(<CompositionTimeline document={document} schema={schema} time={0} selectedInstances={[id]} selectInstance={selectInstance} selectMarquee={selectMarquee} seek={seek} seekTimeline={seekTimeline} move={async()=>{}} view={createTimelineState({duration:5,fps:30,width:200,pixelsPerSecond:40})}/>);
 const lane=screen.getByTestId(`timeline-${id}`);
 fireEvent.pointerDown(lane,{button:0,clientX:150,clientY:10});fireEvent.pointerUp(lane,{clientX:150,clientY:10});
 expect(selectMarquee).toHaveBeenLastCalledWith({instances:[],markers:[],keys:[]});expect(selectInstance).not.toHaveBeenCalled();expect(seekTimeline).toHaveBeenLastCalledWith(3);expect(seek).not.toHaveBeenCalled();
 selectMarquee.mockClear();seekTimeline.mockClear();
 const ruler=screen.getByRole('slider',{name:'Timeline position'});fireEvent.pointerDown(ruler,{button:0,clientX:110});fireEvent.pointerUp(ruler,{clientX:110});
 expect(selectMarquee).not.toHaveBeenCalled();expect(seekTimeline).toHaveBeenLastCalledWith(2);
 seekTimeline.mockClear();const key=document.instances[id].tracks.x.keyframes[0];
 fireEvent.pointerDown(screen.getByRole('button',{name:`Timeline keyframe ${key.id}`}),{button:0,clientX:70});fireEvent.pointerUp(lane,{clientX:70});
 expect(seek).toHaveBeenLastCalledWith(1);expect(seekTimeline).not.toHaveBeenCalled();
 fireEvent.click(ui.container.querySelector('.studio-timeline-track-heading')!);expect(selectMarquee).toHaveBeenLastCalledWith({instances:[],markers:[],keys:[]});
});

it('explains why a range whose timing the code fixes stays put when pressed',()=>{
 const Child=defineComponent({id:'fixed-child',parameters:{},component:()=>null});
 const Root=defineComponent({id:'fixed-root',parameters:{child:field.component({label:'片头',component:Child,editableTiming:false,timing:{start:.5,duration:1}})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'fixed-ranges',component:Root,width:200,height:100,duration:5,fps:30})),document=createCompositionDocument(contract);
 const commitTiming=vi.fn(async()=>{}),selectInstance=vi.fn();
 render(<CompositionTimeline document={document} schema={contract} time={0} view={createTimelineState({duration:5,fps:30,width:200})} seek={vi.fn()} move={async()=>{}} selectInstance={selectInstance} commitTiming={commitTiming}/>);
 const bar=screen.getByRole('button',{name:'选择图层：片头'});
 // The tooltip says why before any attempt; pressing selects it and explains.
 expect(bar.closest('[data-slot="timeline-range"]')?.getAttribute('title')).toContain('「片头」的时间由创作代码固定');
 fireEvent.pointerDown(bar,{button:0,clientX:60});
 expect(selectInstance).toHaveBeenCalledOnce();
 expect(screen.getByRole('status').textContent).toBe('「片头」的时间由创作代码固定，不能在时间线上拖动；可修改创作代码中的时间设置。');
 fireEvent.pointerMove(window,{clientX:120});fireEvent.pointerUp(window,{clientX:120});
 expect(commitTiming).not.toHaveBeenCalled();
 // Clicking the notice dismisses it.
 fireEvent.click(screen.getByRole('status'));
 expect(screen.queryByRole('status')).toBeNull();
});

it('limits keyframe markers to the given clip spans on a shared audio lane',()=>{
 const document=createCompositionDocument(schema),row=timelineRows(document,schema,new Set(),[]).find(item=>!item.property&&item.markers.length>0)!;
 const ports={current:{markerStart:vi.fn(),markerKey:vi.fn(),markerMenu:vi.fn()}} as unknown as RefObject<TimelineRowActions>;
 const geometry={width:1000,scroll:0,pixelsPerSecond:100},first=Math.min(...row.markers.map(marker=>marker.time)),last=Math.max(...row.markers.map(marker=>marker.time));
 const markers=(within?:{start:number;end:number}[])=>{const view=render(<TimelineKeyMarkers row={row} ports={ports} geometry={geometry} selectedKeys={new Set()} disabled={false} within={within}/>);
  const count=view.container.querySelectorAll('[data-keyframe-id]').length;view.unmount();return count;};
 const all=markers();expect(all).toBe(row.markers.length);
 expect(markers([{start:first,end:last}])).toBe(all);
 expect(markers([{start:last+1,end:last+2}])).toBe(0);
});
