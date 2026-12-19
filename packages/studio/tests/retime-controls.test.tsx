import {useRef} from 'react';
import {StudioScopeProvider} from '../src/studio/scope.js';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,type CompositionDocument,type TimeRemapRetimeAction} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {UiProvider} from '@motionharness/ui/provider';
import {RetimeControls,type RetimeControlsProps} from '../src/components/timeline/RetimeControls.js';

const Item=defineComponent({id:'retime-item',parameters:{},component:()=>null});
const Root=defineComponent({id:'retime-root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{},{}]})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'retime-controls',component:Root,width:100,height:100,duration:4,fps:30}));
const fixture=()=>createCompositionDocument(schema);
const apply=(document:CompositionDocument,instanceId:string,action:TimeRemapRetimeAction)=>applyCompositionBatch(document,schema,{operations:[{type:'time-remap/retime',instanceId,...action}],expectedRevision:document.revision});
const base=(document=fixture()):RetimeControlsProps=>({document,schema,instanceId:document.rootInstanceId,view:{width:400,pixelsPerSecond:100,scroll:0},time:1,locked:false,contextKey:'build:1',commit:vi.fn(async()=>{})});
const ui=(props:RetimeControlsProps)=> <UiProvider><RetimeControls {...props}/></UiProvider>;
function pointer(element:Element,type:string,x:number,y=20,button=0){
 const event=new MouseEvent(type,{bubbles:true,cancelable:true,button,buttons:type==='pointerup'?0:1,clientX:x,clientY:y});
 Object.defineProperties(event,{pointerId:{value:1},pointerType:{value:'mouse'}});fireEvent(element,event);
}
beforeEach(() => { vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({x:30,left:30,y:0,top:0,right:430,bottom:42,width:400,height:42,toJSON:()=>({})}); });

it('shows an implicit original-speed strip without writing a curve and uses one atomic percentage edit',async()=>{
 const props=base(),before=structuredClone(props.document);render(ui(props));
 const input=screen.getByRole('spinbutton',{name:'区间速度 1'});expect((input as HTMLInputElement).value).toBe('100');
 expect(screen.getAllByRole('button',{name:/速度点 ·/})).toHaveLength(2);expect(props.commit).not.toHaveBeenCalled();expect(props.document).toEqual(before);
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'50'}});fireEvent.blur(input);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'speed',keyframeId:undefined,percent:50}],0));
 expect(props.document).toEqual(before);
});

it('previews a vertical speed drag and commits once on release without changing another instance',async()=>{
 const props=base(),preview=vi.fn(),before=structuredClone(props.document);props.preview=preview;render(ui(props));
 const line=screen.getByRole('button',{name:'上下拖动调整区间 1 的速度'}),lane=screen.getByLabelText('片段速度');
 pointer(line,'pointerdown',160,30);pointer(lane,'pointermove',160,10);
 expect(props.commit).not.toHaveBeenCalled();expect(preview).toHaveBeenLastCalledWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'speed',keyframeId:undefined,percent:120}]);
 expect((screen.getByRole('spinbutton',{name:'区间速度 1'}) as HTMLInputElement).value).toBe('120');
 pointer(lane,'pointerup',160,10);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledTimes(1));expect(preview).toHaveBeenLastCalledWith(undefined);expect(props.document).toEqual(before);
 const [operations,revision]=vi.mocked(props.commit).mock.calls[0],next=applyCompositionBatch(props.document,schema,{operations,expectedRevision:revision});
 for(const ref of props.document.instances[props.instanceId].values.items as InstanceReference[])expect(next.instances[ref.$instance]).toEqual(props.document.instances[ref.$instance]);
});

it('moves a real point with the visible scroll mapping and cancels after revision, context, or Escape changes',async()=>{
 const original=fixture(),document=apply(original,original.rootInstanceId,{operation:'add',time:1,timeSpace:'project'}),props=base(document),preview=vi.fn();props.preview=preview;props.view={width:400,pixelsPerSecond:100,scroll:50};
 const view=render(ui(props)),lane=screen.getByLabelText('片段速度'),point=screen.getByRole('button',{name:'速度点 · 1 秒'}),keyId=point.getAttribute('data-keyframe-id');
 pointer(point,'pointerdown',80);pointer(lane,'pointermove',110);expect(props.commit).not.toHaveBeenCalled();pointer(lane,'pointerup',110);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'move',keyframeId:keyId,time:1.3,timeSpace:'project'}],document.revision));
 for(const cancel of ['revision','context','escape'] as const){
  vi.mocked(props.commit).mockClear();pointer(screen.getByRole('button',{name:'速度点 · 1 秒'}),'pointerdown',80);pointer(lane,'pointermove',100);
  if(cancel==='escape')fireEvent.keyDown(window,{key:'Escape'});else view.rerender(ui({...props,...(cancel==='revision'?{document:{...document,revision:document.revision+1}}:{contextKey:'build:2'})}));
  pointer(lane,'pointerup',110);expect(props.commit).not.toHaveBeenCalled();expect(preview).toHaveBeenLastCalledWith(undefined);view.rerender(ui(props));
 }
});

it('keeps point menus and deletion inside the strip and applies easing to its own source key',async()=>{
 const original=fixture(),document=apply(original,original.rootInstanceId,{operation:'add',time:1,timeSpace:'project'}),props=base(document),outside=vi.fn();
 render(<div onPointerDown={outside} onKeyDown={outside}>{ui(props)}</div>);
 const point=screen.getByRole('button',{name:'速度点 · 1 秒'}),keyId=point.getAttribute('data-keyframe-id');pointer(point,'pointerdown',130,20,2);fireEvent.contextMenu(point,{clientX:130,clientY:20});
 expect(outside).not.toHaveBeenCalled();expect(props.commit).not.toHaveBeenCalled();fireEvent.click(await screen.findByRole('menuitem',{name:'缓入缓出'}));
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'easing',keyframeId:keyId,easing:'ease-in-out'}],document.revision));
 vi.mocked(props.commit).mockClear();fireEvent.keyDown(screen.getByRole('button',{name:'速度点 · 0 秒'}),{key:'Delete'});expect(props.commit).not.toHaveBeenCalled();expect(outside).not.toHaveBeenCalled();
 fireEvent.keyDown(point,{key:'Backspace'});await waitFor(()=>expect(props.commit).toHaveBeenCalledWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'remove',keyframeId:keyId}],document.revision));expect(outside).not.toHaveBeenCalled();
});

it('supports exact speed entry for a segment too narrow for an inline field and shows commit errors',async()=>{
 const props=base();props.view={width:400,pixelsPerSecond:20,scroll:0};props.commit=vi.fn(async()=>{throw new Error('retime rejected');});render(ui(props));
 expect(screen.queryByRole('spinbutton')).toBeNull();fireEvent.click(screen.getByRole('button',{name:'区间 1 的速度菜单'}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'精确输入速度'}));const input=await screen.findByRole('spinbutton',{name:'精确输入速度'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'175'}});fireEvent.blur(input);
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('retime rejected'));expect(props.commit).toHaveBeenCalledWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'speed',keyframeId:undefined,percent:175}],0);
 expect((input as HTMLInputElement).value).toBe('175');
});

it('identifies repeated appearances and edits only their common source point',async()=>{
 const document=fixture(),root=document.rootInstanceId,id=(document.instances[root].values.items as InstanceReference[])[0].$instance;
 document.version=2;document.instances[root].timeRemap={keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:2,value:2,easing:'linear'},{id:'r2',time:4,value:0,easing:'linear'}]};
 document.instances[id].timing={start:0,duration:2};document.instances[id].timeRemap={keyframes:[{id:'c0',time:0,value:0,easing:'linear'},{id:'c1',time:1,value:1,easing:'linear'},{id:'c2',time:2,value:2,easing:'linear'}]};
 const props={...base(document),instanceId:id};render(ui(props));const occurrence=screen.getByRole('button',{name:'速度点 · 3 秒'});
 expect(occurrence.title).toContain('第 2/2 次出现');fireEvent.keyDown(occurrence,{key:'ArrowLeft'});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledWith([{type:'time-remap/retime',instanceId:id,operation:'move',keyframeId:'c1',time:3-1/30,timeSpace:'project'}],0));
});

it('keeps flags inside the visible clip and makes a held occurrence inspectable without dragging it',()=>{
 const document=fixture(),root=document.rootInstanceId,id=(document.instances[root].values.items as InstanceReference[])[0].$instance;
 document.version=2;document.instances[root].timing={start:1,duration:2,offset:1};document.instances[root].timeRemap={keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:4,value:4,easing:'linear'}]};
 document.instances[id].timing={start:0,duration:4};document.instances[id].timeRemap={keyframes:[0,1,2,3,4].map(time=>({id:`c${time}`,time,value:time,easing:'linear' as const}))};
 const props={...base(document),instanceId:id,time:0},view=render(ui(props));
 expect(screen.queryByRole('button',{name:'速度点 · 0 秒'})).toBeNull();expect(screen.queryByRole('button',{name:'速度点 · 4 秒'})).toBeNull();
 expect(screen.getAllByRole('button',{name:/速度点 ·/})).toHaveLength(3);expect((screen.getByRole('button',{name:'在播放头添加速度点'}) as HTMLButtonElement).disabled).toBe(true);
 const held=structuredClone(document);held.revision=1;held.instances[root].timeRemap={keyframes:[{id:'held',time:0,value:1,easing:'linear'}]};view.rerender(ui({...props,document:held}));
 const point=screen.getByRole('button',{name:'速度点 · 1 秒'});expect(point.getAttribute('data-held')).toBe('true');expect(point.title).toContain('父组在此停留');expect(point.title).not.toContain('映射前');
 pointer(point,'pointerdown',130);pointer(screen.getByLabelText('片段速度'),'pointermove',160);pointer(screen.getByLabelText('片段速度'),'pointerup',160);fireEvent.keyDown(point,{key:'ArrowRight'});expect(props.commit).not.toHaveBeenCalled();
});

it('initializes once before opening an implicit curve, uses the latest callback, and cancels after unmount',async()=>{
 const props=base(),opened=vi.fn(),later=vi.fn();let resolve!:()=>void;const gate=new Promise<void>(done=>{resolve=done;});props.commit=vi.fn(()=>gate);props.openCurve=opened;
 const view=render(ui(props));fireEvent.doubleClick(screen.getByRole('button',{name:'速度点 · 0 秒'}));expect(opened).not.toHaveBeenCalled();expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'ensure'}],0);
 const initialized=apply(props.document,props.instanceId,{operation:'ensure'});view.rerender(ui({...props,document:initialized,openCurve:later}));await act(async()=>{resolve();await gate;});expect(opened).not.toHaveBeenCalled();expect(later).toHaveBeenCalledExactlyOnceWith(undefined,0);
 cleanup();let done!:()=>void;const pending=new Promise<void>(resolve=>{done=resolve;});const stale=vi.fn(),next=base();next.commit=()=>pending;next.openCurve=stale;const mounted=render(ui(next));fireEvent.doubleClick(screen.getByRole('button',{name:'速度点 · 0 秒'}));mounted.unmount();await act(async()=>{done();await pending;});expect(stale).not.toHaveBeenCalled();
});

it('blocks writes while locked or pending and adds a point at the displayed project position',async()=>{
 const props=base();let resolve!:()=>void;const pending=new Promise<void>(done=>{resolve=done;});props.commit=vi.fn(()=>pending);
 const view=render(ui({...props,locked:true}));expect((screen.getByRole('spinbutton',{name:'区间速度 1'}) as HTMLInputElement).disabled).toBe(true);fireEvent.click(screen.getByRole('button',{name:'在播放头添加速度点'}));expect(props.commit).not.toHaveBeenCalled();
 view.rerender(ui(props));fireEvent.doubleClick(screen.getByRole('button',{name:'上下拖动调整区间 1 的速度'}),{clientX:180,clientY:25});expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'add',time:1.5,timeSpace:'project'}],0);
 expect((screen.getByRole('spinbutton',{name:'区间速度 1'}) as HTMLInputElement).disabled).toBe(true);fireEvent.click(screen.getByRole('button',{name:'在播放头添加速度点'}));expect(props.commit).toHaveBeenCalledTimes(1);await act(async()=>{resolve();await pending;});
});
it('drags implicit clip boundaries without requiring a separate initialization edit',async()=>{
 const props=base(),preview=vi.fn();render(ui({...props,preview}));const lane=screen.getByLabelText('片段速度');
 pointer(screen.getByRole('button',{name:'速度点 · 4 秒'}),'pointerdown',430);pointer(lane,'pointermove',530);pointer(lane,'pointerup',530);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'move',boundary:'end',time:5,timeSpace:'project'}],0));
 const [operations]=vi.mocked(props.commit).mock.calls[0];const next=applyCompositionBatch(props.document,schema,{operations,expectedRevision:0});expect(next.settings.duration).toBe(5);
});
it('selects the owning layer when pressing empty speed-strip space or a speed control',()=>{
 const select=vi.fn(),props=base();render(ui({...props,select}));
 pointer(screen.getByLabelText('片段速度'),'pointerdown',180);expect(select).toHaveBeenCalledOnce();
 pointer(screen.getByRole('button',{name:'速度点 · 0 秒'}),'pointerdown',30);expect(select).toHaveBeenCalledTimes(2);
});

it('does not cancel another embedded Studio gesture when Escape belongs to an outside element',()=>{
 const props=base(),preview=vi.fn();props.preview=preview;
 function Scoped(){const root=useRef<HTMLDivElement>(null);return <StudioScopeProvider root={root}><div ref={root}>{ui(props)}</div></StudioScopeProvider>;}
 render(<><Scoped/><button>Outside Studio</button></>);
 const line=screen.getByRole('button',{name:'上下拖动调整区间 1 的速度'}),lane=screen.getByLabelText('片段速度');
 pointer(line,'pointerdown',160,30);pointer(lane,'pointermove',160,10);
 const count=preview.mock.calls.length;expect(count).toBeGreaterThan(0);
 fireEvent.keyDown(screen.getByText('Outside Studio'),{key:'Escape'});expect(preview).toHaveBeenCalledTimes(count);
 expect(document.activeElement).toBe(lane);fireEvent.keyDown(lane,{key:'Escape'});expect(preview).toHaveBeenLastCalledWith(undefined);expect(props.commit).not.toHaveBeenCalled();
});

it('selects an interval horizontally and applies the range speed once',async()=>{
 const props=base();render(ui(props));
 const line=screen.getByRole('button',{name:'上下拖动调整区间 1 的速度'}),lane=screen.getByLabelText('片段速度');
 pointer(line,'pointerdown',330);pointer(lane,'pointermove',130);pointer(lane,'pointerup',130);
 expect(props.commit).not.toHaveBeenCalled();fireEvent.click(await screen.findByRole('menuitem',{name:'50%'}));
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:props.instanceId,operation:'range-speed',time:1,end:3,timeSpace:'project',percent:50}],0));
});

it('uses the lower handle to redistribute content while keeping both speeds',async()=>{
 const doc=fixture(),id=doc.rootInstanceId,split=apply(doc,id,{operation:'add',time:2});
 const keyframeId=split.instances[id].timeRemap!.keyframes[1].id;
 const props=base(apply(split,id,{operation:'speed',keyframeId,percent:50}));render(ui(props));
 const lane=screen.getByLabelText('片段速度');pointer(screen.getByRole('button',{name:'速度点 · 2 秒'}),'pointerdown',230,34);pointer(lane,'pointermove',330,34);pointer(lane,'pointerup',330,34);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:id,operation:'roll',keyframeId,time:3,timeSpace:'project'}],props.document.revision));
 const next=applyCompositionBatch(props.document,schema,{expectedRevision:props.document.revision,operations:vi.mocked(props.commit).mock.calls[0][0]});
 expect(next.settings.duration).toBe(5);expect(next.instances[id].timeRemap!.keyframes.map(k=>k.value)).toEqual([0,3,4]);
});

it.each([['倒放此段','reverse'],['回放并重播','replay'],['定格 1 秒','freeze']])('runs %s on the implicit strip without preparing a separate map',async(label,operation)=>{
 const props=base();render(ui(props));fireEvent.click(screen.getByRole('button',{name:'区间 1 的速度菜单'}));
 fireEvent.click(await screen.findByRole('menuitem',{name:label}));
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({operation})],0));
 const next=applyCompositionBatch(props.document,schema,{expectedRevision:0,operations:vi.mocked(props.commit).mock.calls[0][0]});
 expect(next.settings.duration).toBe(operation==='freeze'?5:operation==='replay'?12:4);
});

it('adds a bounded speed transition, then reopens and clears it',async()=>{
 const doc=fixture(),id=doc.rootInstanceId,split=apply(doc,id,{operation:'add',time:2});
 const keyframeId=split.instances[id].timeRemap!.keyframes[1].id;
 const props=base(apply(split,id,{operation:'speed',keyframeId,percent:50}));const view=render(ui(props));
 for(const [label,duration] of [['添加速度过渡',.5],['移除速度过渡',0]] as const){
  fireEvent.contextMenu(screen.getByRole('button',{name:'速度点 · 2 秒'}));
  fireEvent.click(await screen.findByRole('menuitem',{name:label}));
  await waitFor(()=>expect(props.commit).toHaveBeenLastCalledWith([expect.objectContaining({operation:'transition',duration,keyframeId})],props.document.revision));
  props.document=apply(props.document,id,{operation:'transition',keyframeId,duration});view.rerender(ui({...props}));
  expect(screen.getAllByRole('button',{name:/^速度点 ·/})).toHaveLength(2);
 }
 expect(props.document.instances[id].timeRemap!.keyframes).toHaveLength(3);
});

it('drags a speed transition without moving the center and commits only the final span',async()=>{
 const doc=fixture(),id=doc.rootInstanceId,split=apply(doc,id,{operation:'add',time:2});
 const keyframeId=split.instances[id].timeRemap!.keyframes[1].id;
 const props=base(apply(split,id,{operation:'speed',keyframeId,percent:50}));render(ui(props));
 const lane=screen.getByLabelText('片段速度'),handle=screen.getByRole('button',{name:'速度点 · 2 秒'}).querySelector('[data-transition]')!;
 pointer(handle,'pointerdown',230);pointer(lane,'pointermove',240);pointer(lane,'pointermove',255);expect(props.commit).not.toHaveBeenCalled();pointer(lane,'pointerup',255);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:id,operation:'transition',duration:.5,keyframeId}],props.document.revision));
});

it('edits the freeze duration using the resume point in the input clock',async()=>{
 const doc=fixture(),id=doc.rootInstanceId,held=apply(doc,id,{operation:'freeze',time:1,duration:1});
 const props=base(held);render(ui(props));const input=screen.getByRole('spinbutton',{name:'定格时长'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'0.5'}});fireEvent.blur(input);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([{type:'time-remap/retime',instanceId:id,operation:'move',keyframeId:held.instances[id].timeRemap!.keyframes[2].id,time:1.5,timeSpace:'local'}],held.revision));
});
