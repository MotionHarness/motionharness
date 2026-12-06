// @vitest-environment jsdom
import {useState} from 'react';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {TimeMarkerEditor} from '../src/components/timeline/TimeMarkerEditor.js';
import {markerTimeAt} from '../src/studio/marker-occurrence.js';
import {TimeMarkerLane} from '../src/components/timeline/TimeMarkerLane.js';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';
const originalScrollIntoView=HTMLElement.prototype.scrollIntoView;
beforeEach(()=>vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();if(originalScrollIntoView)HTMLElement.prototype.scrollIntoView=originalScrollIntoView;else delete (HTMLElement.prototype as any).scrollIntoView;});
const composition=defineComposition({id:'markers',component:defineComponent({id:'scene',parameters:{},component:()=>null}),width:100,height:100,fps:30,duration:3});
const schema=discoverComposition(composition);
function fixture(){let document=createCompositionDocument(schema);return editCompositionMarkers(document,schema,{expectedRevision:0,operation:'upsert',types:{'#ff3c38':'切换','#169cff':'旁白'},markers:[{id:'cut',timeSpace:'project',start:1,label:'标题',color:'#ff3c38'},{id:'cut2',timeSpace:'project',start:2,label:'结尾',color:'#ff3c38'}]});}
it('edits a shared type and comments without changing marker names, colors or clips',async()=>{
 let doc=fixture();const instances=structuredClone(doc.instances),close=vi.fn();
 const command=vi.fn(async(route,body)=>{expect(route).toBe('markers');doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut'}} close={close} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 expect(ui.queryByLabelText('AI 标记名称')).toBeNull();expect(ui.queryByRole('button',{name:'蓝色'})).toBeNull();
 expect(ui.getByRole('combobox',{name:'AI 标记类型'})).toBeTruthy();fireEvent.click(ui.getByRole('button',{name:'编辑类型'}));
 expect((ui.getByLabelText('AI 标记类型名称') as HTMLInputElement).value).toBe('切换');
 fireEvent.change(ui.getByLabelText('AI 标记类型名称'),{target:{value:'强调'}});fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'这里突出标题'}});fireEvent.click(ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(close).toHaveBeenCalled());expect(listCompositionMarkers(doc,schema).map(m=>[m.kind,m.label,m.color])).toEqual([['强调','标题','#ff3c38'],['强调','结尾','#ff3c38']]);expect(doc.timeMarkers!.cut.notes).toBe('这里突出标题');expect(doc.instances).toEqual(instances);
});
it('assigns an existing project type to one marker without changing other markers or shared type names',async()=>{
 Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{value:vi.fn(),configurable:true});
 let doc=fixture();const types=structuredClone(doc.markerTypes),other=structuredClone(doc.timeMarkers!.cut2),close=vi.fn();const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut'}} close={close} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={async(_,body)=>{doc=editCompositionMarkers(doc,schema,body as any);return {document:doc};}}/></UiProvider>);
 fireEvent.keyDown(ui.getByRole('combobox',{name:'AI 标记类型'}),{key:'ArrowDown'});fireEvent.keyDown(await ui.findByRole('option',{name:'旁白'}),{key:'Enter'});fireEvent.click(ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(close).toHaveBeenCalled());expect(listCompositionMarkers(doc,schema).map(marker=>[marker.color,marker.kind])).toEqual([['#169cff','旁白'],['#ff3c38','切换']]);expect(doc.timeMarkers!.cut2).toEqual(other);expect(doc.markerTypes).toEqual(types);
});
it.each(['','New comment'])('does not persist restored type names when saving %j',async notes=>{
 let doc=fixture();const before=doc,close=vi.fn();
 const command=vi.fn(async(_,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut'}} close={close} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'编辑类型'}));
 const name=ui.getByLabelText('AI 标记类型名称');
 fireEvent.change(name,{target:{value:'Temporary name'}});
 fireEvent.change(name,{target:{value:'切换'}});
 expect(ui.container.querySelector('[data-studio-draft="true"]')).toBeNull();
 if(notes)fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:notes}});
 fireEvent.click(ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(close).toHaveBeenCalled());
 if(notes){expect(command).toHaveBeenCalledOnce();expect(command.mock.calls[0][1].types).toEqual({});expect(doc.timeMarkers!.cut.notes).toBe(notes);}
 else {expect(command).not.toHaveBeenCalled();expect(doc).toBe(before);}
});
it('lists named, unnamed and custom project types, including types not currently used by a marker',async()=>{
 Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{value:vi.fn(),configurable:true});
 const initial=fixture();
 const doc=editCompositionMarkers(initial,schema,{expectedRevision:initial.revision,operation:'upsert',types:{'#ff3c38':'','#169cff':'','#b3aac2':'重点','#00c8c8':'其他修改'},markers:[{id:'custom',timeSpace:'project',start:2.5,color:'#b3aac2',label:'Custom'}]});
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut'}} close={vi.fn()} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={vi.fn()}/></UiProvider>);
 fireEvent.keyDown(ui.getByRole('combobox',{name:'AI 标记类型'}),{key:'ArrowDown'});
 expect(await ui.findByRole('option',{name:'未命名类型 · 蓝色'})).toBeTruthy();
 expect(ui.getByRole('option',{name:'未命名类型 · 红色'})).toBeTruthy();
 expect(ui.getByRole('option',{name:'重点'})).toBeTruthy();expect(ui.getByRole('option',{name:'其他修改'})).toBeTruthy();
 expect(ui.getAllByRole('option')).toHaveLength(4);
});
it('publishes a newly created marker only after it is available and preserves its point occurrence',async()=>{
 const selected=vi.fn();function Harness(){const [doc,setDoc]=useState(fixture());return <UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{}} close={()=>{}} locked={false} time={1.4} select={selected} resources={{} as any} preview={vi.fn()} command={async(_,body)=>{const next=editCompositionMarkers(doc,schema,body as any);setDoc(next);return {document:next};}}/></UiProvider>;}
 const ui=render(<Harness/>);fireEvent.click(ui.getByRole('button',{name:'在播放头添加 AI 标记'}));await waitFor(()=>expect(selected).toHaveBeenCalledWith(expect.any(String),1.4));
});
it('pins flags on click and distinguishes half-open repeated ranges',()=>{
 const select=vi.fn(),open=vi.fn(),marker={...listCompositionMarkers(fixture(),schema)[0],occurrences:[{start:0,end:1,endInclusive:false},{start:1,end:2,endInclusive:false}]};
 expect(markerTimeAt(marker,1)).toBe(1);expect(markerTimeAt({...marker,occurrences:[]},1)).toBeUndefined();
 const ui=render(<TimeMarkerLane markers={[marker]} selected={[{id:'cut',occurrenceTime:1}]} view={{pixelsPerSecond:100,scroll:0,width:300} as any} select={select} open={open}/>);const flags=ui.getAllByRole('button');
 expect(flags.map(flag=>flag.getAttribute('aria-pressed'))).toEqual(['false','true']);fireEvent.click(flags[0]);expect(select).toHaveBeenLastCalledWith('cut',0,false);expect(open).toHaveBeenLastCalledWith('cut',expect.anything(),'pin');
 fireEvent.keyDown(flags[1],{key:'Enter'});expect(open).toHaveBeenLastCalledWith('cut',expect.anything(),'pin');
});
it('draws both range ends at their true times and hides ends outside the viewport',()=>{
 const marker={...listCompositionMarkers(fixture(),schema)[0],occurrences:[{start:1,end:2}]},select=vi.fn(),open=vi.fn();
 const ui=render(<TimeMarkerLane markers={[marker]} selected={[]} view={{pixelsPerSecond:100,scroll:0,width:300} as any} select={select} open={open}/>);
 let button=ui.getByRole('button');expect(button.style.left).toBe('100px');expect(button.style.width).toBe('100px');expect(button.querySelector('.studio-marker-range')).not.toBeNull();expect(button.querySelectorAll('.studio-mark')).toHaveLength(1);expect(button.querySelectorAll('.studio-marker-range-end')).toHaveLength(1);
 ui.rerender(<TimeMarkerLane markers={[marker]} selected={[]} view={{pixelsPerSecond:100,scroll:150,width:30} as any} select={select} open={open}/>);button=ui.getByRole('button');expect(button.style.width).toBe('30px');expect(button.querySelectorAll('.studio-mark')).toHaveLength(0);expect(button.querySelectorAll('.studio-marker-range-end')).toHaveLength(0);
});
it('displays concise seconds without rounding saved times when only annotations change',async()=>{
 let doc=fixture();doc.timeMarkers!.cut.start=1.1222831773322401;doc.timeMarkers!.cut.end=2.12228317733224;const before=structuredClone(doc.timeMarkers!.cut),close=vi.fn();
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut'}} close={close} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={async(_,body)=>{doc=editCompositionMarkers(doc,schema,body as any);return {document:doc};}}/></UiProvider>);
 expect((ui.getByLabelText('AI 标记范围时长') as HTMLInputElement).value).toBe('1');fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Changed note'}});fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());expect(doc.timeMarkers!.cut.start).toBe(before.start);expect(doc.timeMarkers!.cut.end).toBe(before.end);
});
it('right-clicks a marker without seeking and deletes through the revisioned command',async()=>{
 const doc=fixture(),command=vi.fn(async()=>{}),select=vi.fn(),seek=vi.fn();
 const ui=render(<UiProvider><TimeMarkerLane markers={listCompositionMarkers(doc,schema)} selected={[]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={select} seek={seek} open={()=>{}} command={command} revision={doc.revision}/></UiProvider>);
 fireEvent.contextMenu(ui.getByRole('button',{name:'标题 · 1 s'}),{clientX:100,clientY:20});
 expect(select).not.toHaveBeenCalled();expect(seek).not.toHaveBeenCalled();
 fireEvent.click(await ui.findByRole('menuitem',{name:'删除 AI 标记'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith({operation:'remove',ids:['cut'],expectedRevision:doc.revision}));
});
it('presents hover information without stealing focus and focuses notes for a new pinned marker',()=>{
 const doc=fixture(),props={document:doc,schema,composition,close:vi.fn(),locked:false,time:1,select:vi.fn(),resources:{} as any,preview:vi.fn(),command:vi.fn()};
 const ui=render(<UiProvider><TimeMarkerEditor {...props} target={{id:'cut',pinned:false}}/></UiProvider>);
 expect(ui.getByText('单击 AI 标记固定并编辑 · 长按拖动 · Shift 多选')).toBeTruthy();expect(ui.queryByLabelText('AI 标记评论')).toBeNull();
 ui.rerender(<UiProvider><TimeMarkerEditor {...props} target={{id:'cut',pinned:true,focusNotes:true}}/></UiProvider>);
 expect(document.activeElement).toBe(ui.getByLabelText('AI 标记评论'));
});
it('filters the management list and deletes checked markers in one revisioned edit',async()=>{
 let doc=fixture();const command=vi.fn(async(_,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{}} close={()=>{}} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 expect(ui.getByRole('table',{name:'AI 标记列表'})).toBeTruthy();expect(ui.queryByLabelText('AI 标记评论')).toBeNull();
 fireEvent.change(ui.getByLabelText('查找 AI 标记'),{target:{value:'标题'}});fireEvent.click(ui.getByRole('checkbox',{name:'全选显示的 AI 标记'}));
 fireEvent.change(ui.getByLabelText('查找 AI 标记'),{target:{value:''}});fireEvent.click(ui.getByRole('checkbox',{name:'选择 AI 标记：结尾'}));
 fireEvent.click(ui.getByRole('button',{name:'删除选中 AI 标记'}));await waitFor(()=>expect(command).toHaveBeenCalledTimes(1));
 expect(command.mock.calls[0][1]).toEqual({operation:'remove',ids:['cut','cut2'],expectedRevision:1});expect(doc.timeMarkers).toBeUndefined();
});
it('opens color/type settings first and saves shared type names before the management gear navigates',async()=>{
 let doc=fixture();
 const command=vi.fn(async(_,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const chooseColor=vi.fn();
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{view:'settings'}} creationColor="#ff3c38" onCreationColorChange={chooseColor} close={()=>{}} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 expect(ui.queryByRole('region',{name:'本次手动读取'})).toBeNull();expect(ui.queryByRole('button',{name:'复制读取提示词'})).toBeNull();
 expect(ui.queryByRole('table',{name:'AI 标记列表'})).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'蓝色'}));expect(chooseColor).toHaveBeenCalledWith('#169cff');expect(command).not.toHaveBeenCalled();
 fireEvent.change(ui.getByLabelText('AI 标记类型名称'),{target:{value:'镜头切换'}});
 fireEvent.click(ui.getByRole('button',{name:'AI 标记管理'}));
 await waitFor(()=>expect(ui.getByRole('table',{name:'AI 标记列表'})).toBeTruthy());
 expect(command).toHaveBeenCalledTimes(1);
 expect(listCompositionMarkers(doc,schema).map(marker=>[marker.kind,marker.color])).toEqual([['镜头切换','#ff3c38'],['镜头切换','#ff3c38']]);
});
it('saves an Agent marker note and adopts it before navigating to management',async()=>{
 let doc=editCompositionMarkers(fixture(),schema,{operation:'upsert',markers:[{id:'cut',origin:'agent'}],expectedRevision:1});
 const command=vi.fn(async(_,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut',focusNotes:true}} close={()=>{}} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 expect(ui.getByText('Agent 创建')).toBeTruthy();expect(ui.getByText('AI 可见')).toBeTruthy();
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).placeholder).toContain('希望 AI 修改');
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'把这里的标题放大一点'}});
 fireEvent.click(ui.getByRole('button',{name:'AI 标记管理'}));
 await waitFor(()=>expect(ui.getByRole('table',{name:'AI 标记列表'})).toBeTruthy());
 expect(doc.timeMarkers!.cut.notes).toBe('把这里的标题放大一点');expect(doc.timeMarkers!.cut.origin).toBe('user');
 expect(command).toHaveBeenCalledTimes(1);
});
it('does not adopt an Agent marker or store the AI note placeholder when merely viewed',async()=>{
 const doc=editCompositionMarkers(fixture(),schema,{operation:'upsert',markers:[{id:'cut',origin:'agent'}],expectedRevision:1}),command=vi.fn(),close=vi.fn();
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut'}} close={close} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('');
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(command).not.toHaveBeenCalled();expect(doc.timeMarkers!.cut.origin).toBe('agent');expect(doc.timeMarkers!.cut.notes).toBeUndefined();
});
it('keeps the editable marker open if saving notes before management fails',async()=>{
 const command=vi.fn(async()=>{throw new Error('Save failed');});
 const ui=render(<UiProvider><TimeMarkerEditor document={fixture()} schema={schema} composition={composition} target={{id:'cut'}} close={()=>{}} locked={false} time={1} select={()=>{}} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Keep this instruction'}});
 fireEvent.click(ui.getByRole('button',{name:'AI 标记管理'}));
 await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('保存失败'));
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('Keep this instruction');expect(ui.queryByRole('table')).toBeNull();
});
it('requires a hold before dragging and suppresses the click after committing a drag',()=>{
 vi.useFakeTimers();vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 const select=vi.fn(),open=vi.fn(),drag={active:false,begin:vi.fn(()=>true),move:vi.fn(),finish:vi.fn(),cancel:vi.fn()};
 const ui=render(<TimeMarkerLane markers={listCompositionMarkers(fixture(),schema)} selected={[{id:'cut',occurrenceTime:1},{id:'cut2',occurrenceTime:2}]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={select} open={open} drag={drag}/>);
 const flag=ui.getByRole('button',{name:'标题 · 1 s'});fireEvent.pointerDown(flag,{button:0,pointerId:1,clientX:100});fireEvent.pointerMove(flag,{pointerId:1,clientX:120});expect(drag.begin).not.toHaveBeenCalled();
 vi.advanceTimersByTime(200);fireEvent.pointerMove(flag,{pointerId:1,clientX:130});expect(drag.begin).toHaveBeenCalledWith('cut',1,false,'move');expect(drag.move).toHaveBeenCalledWith(expect.closeTo(.3,10));
 fireEvent.pointerUp(flag,{pointerId:1,clientX:130});fireEvent.click(flag);expect(drag.finish).toHaveBeenCalledTimes(1);expect(select).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
});
it('maps dense marker selection and dragging through a scaled timeline',()=>{
 vi.useFakeTimers();vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 const select=vi.fn(),open=vi.fn(),drag={active:false,begin:vi.fn(()=>true),move:vi.fn(),finish:vi.fn(),cancel:vi.fn()};
 const markers=listCompositionMarkers(fixture(),schema);markers[1].occurrences=[{start:1.05,end:1.05}];
 const ui=render(<TimeMarkerLane markers={markers} selected={[]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={select} open={open} drag={drag}/>);
 const first=ui.getByRole('button',{name:'标题 · 1 s'}),second=ui.getByRole('button',{name:'结尾 · 1.05 s'});
 first.parentElement!.getBoundingClientRect=()=>({left:20,width:150,top:0,height:18,right:170,bottom:18,x:20,y:0,toJSON(){}});
 fireEvent.click(second,{clientX:70});expect(select).toHaveBeenCalledWith('cut',1,false);
 fireEvent.pointerDown(first,{button:0,pointerId:1,clientX:70});vi.advanceTimersByTime(200);
 fireEvent.pointerMove(first,{pointerId:1,clientX:85});
 expect(drag.begin).toHaveBeenCalledWith('cut',1,false,'move');expect(drag.move).toHaveBeenCalledWith(expect.closeTo(.3,10));
 fireEvent.pointerUp(first,{pointerId:1,clientX:85});expect(drag.finish).toHaveBeenCalledTimes(1);
});
it('keeps dragging through the stable lane when flags change their sorted positions',()=>{
 vi.useFakeTimers();vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 const original=listCompositionMarkers(fixture(),schema),select=vi.fn(),open=vi.fn(),drag={active:false,begin:vi.fn(()=>true),move:vi.fn(),finish:vi.fn(),cancel:vi.fn()};
 const props={selected:[{id:'cut',occurrenceTime:1}],view:{width:300,scroll:0,pixelsPerSecond:100},select,open,drag};
 const ui=render(<TimeMarkerLane {...props} markers={original}/>),flag=ui.getByRole('button',{name:'标题 · 1 s'}),lane=flag.parentElement!;
 const capture=vi.fn(),originCapture=vi.fn();Object.defineProperty(lane,'setPointerCapture',{value:capture,configurable:true});Object.defineProperty(flag,'setPointerCapture',{value:originCapture,configurable:true});
 fireEvent.pointerDown(flag,{button:0,pointerId:1,clientX:100});expect(originCapture).toHaveBeenCalledWith(1);expect(capture).not.toHaveBeenCalled();vi.advanceTimersByTime(200);fireEvent.pointerMove(flag,{pointerId:1,clientX:120});expect(capture).toHaveBeenCalledWith(1);
 const moved=original.map(marker=>marker.id==='cut'?{...marker,occurrences:[{start:2.8,end:2.8}]}:marker);
 ui.rerender(<TimeMarkerLane {...props} markers={moved}/>);expect(ui.getByRole('button',{name:'标题 · 2.8 s'}).parentElement).toBe(lane);
 fireEvent.pointerMove(lane,{pointerId:1,clientX:140});fireEvent.pointerUp(lane,{pointerId:1,clientX:140});expect(drag.move).toHaveBeenLastCalledWith(expect.closeTo(.4,10));expect(drag.finish).toHaveBeenCalledTimes(1);expect(drag.cancel).not.toHaveBeenCalled();
});
it('routes overlapping point hit boxes to the marker center nearest the pointer',()=>{
 const select=vi.fn(),open=vi.fn(),markers=listCompositionMarkers(fixture(),schema);markers[1].occurrences=[{start:1.05,end:1.05}];
 const ui=render(<TimeMarkerLane markers={markers} selected={[]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={select} open={open}/>);
 fireEvent.click(ui.getByRole('button',{name:'结尾 · 1.05 s'}),{clientX:100});expect(select).toHaveBeenCalledWith('cut',1,false);expect(open).toHaveBeenLastCalledWith('cut',expect.anything(),'pin');
});
it('retains the clicked flag when two markers share exactly the same time',()=>{
 const select=vi.fn(),open=vi.fn(),markers=listCompositionMarkers(fixture(),schema);markers[1].occurrences=[{start:1,end:1}];
 const ui=render(<TimeMarkerLane markers={markers} selected={[]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={select} open={open}/>);
 fireEvent.click(ui.getByRole('button',{name:'结尾 · 1 s'}),{clientX:100});expect(select).toHaveBeenCalledWith('cut2',1,false);
});
it('keeps a note draft while a pinned marker moves and saves against the new revision',async()=>{
 let doc=fixture();const close=vi.fn(),command=vi.fn(async(_,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const props={schema,composition,target:{id:'cut'},close,locked:false,time:1,select:vi.fn(),resources:{} as any,preview:vi.fn(),command};
 const ui=render(<UiProvider><TimeMarkerEditor {...props} document={doc}/></UiProvider>);fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Draft while moving'}});
 doc=editCompositionMarkers(doc,schema,{operation:'upsert',markers:[{id:'cut',start:1.5}],expectedRevision:doc.revision});ui.rerender(<UiProvider><TimeMarkerEditor {...props} document={doc}/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());expect(doc.timeMarkers!.cut.start).toBe(1.5);expect(doc.timeMarkers!.cut.notes).toBe('Draft while moving');expect(command.mock.calls[0][1].expectedRevision).toBe(2);
});
it('deletes a selected group from a pinned popover without hijacking text editing',async()=>{
 let doc=fixture();const close=vi.fn(),command=vi.fn(async(_,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const ui=render(<UiProvider><TimeMarkerEditor document={doc} schema={schema} composition={composition} target={{id:'cut',pinned:true}} selectedMarkerIds={['cut','cut2']} close={close} locked={false} time={1} select={vi.fn()} resources={{} as any} preview={vi.fn()} command={command}/></UiProvider>);
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Keep typing'}});
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Backspace'});
 fireEvent.keyDown(ui.getByRole('combobox',{name:'AI 标记类型'}),{key:'Delete'});
 expect(command).not.toHaveBeenCalled();expect(ui.getByRole('button',{name:'删除'})).toBeTruthy();
 fireEvent.keyDown(ui.getByRole('button',{name:'AI 标记管理'}),{key:'Backspace'});
 await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(command).toHaveBeenCalledTimes(1);expect(command.mock.calls[0][1]).toMatchObject({operation:'remove',ids:['cut','cut2']});expect(doc.timeMarkers).toBeUndefined();
});
it('modifier-click toggles selection without opening a new single-marker editor',()=>{
 const select=vi.fn(),open=vi.fn();const ui=render(<TimeMarkerLane markers={listCompositionMarkers(fixture(),schema)} selected={[{id:'cut',occurrenceTime:1}]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={select} open={open}/>);
 for(const modifier of [{shiftKey:true},{metaKey:true},{ctrlKey:true}])fireEvent.click(ui.getByRole('button',{name:'结尾 · 2 s'}),modifier);
 expect(select).toHaveBeenCalledTimes(3);expect(select).toHaveBeenLastCalledWith('cut2',2,true);expect(open).not.toHaveBeenCalled();
});
it('routes flag deletion through Studio shortcuts and respects modifiers, IME, repeats and locks',()=>{
 const remove=vi.fn(),command=vi.fn();
 function Harness({locked=false}:{locked?:boolean}){
  useStudioShortcuts({locked,remove,toggle:()=>{},step:()=>{}});
  return <TimeMarkerLane markers={listCompositionMarkers(fixture(),schema)} selected={[{id:'cut'},{id:'cut2'}]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={vi.fn()} open={vi.fn()} command={command} locked={locked}/>;
 }
 const ui=render(<Harness/>),flag=ui.getByRole('button',{name:'标题 · 1 s'});
 for(const key of ['Delete','Backspace']){
  fireEvent.keyDown(flag,{key});
  for(const event of [{repeat:true},{isComposing:true},{ctrlKey:true},{metaKey:true},{altKey:true}])fireEvent.keyDown(flag,{key,...event});
 }
 expect(remove).toHaveBeenCalledTimes(2);expect(command).not.toHaveBeenCalled();
 ui.rerender(<Harness locked/>);fireEvent.keyDown(flag,{key:'Delete'});expect(remove).toHaveBeenCalledTimes(2);
});
it('allows holding a multiselect modifier while beginning a group drag',()=>{
 vi.useFakeTimers();vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 const drag={active:false,begin:vi.fn(()=>true),move:vi.fn(),finish:vi.fn(),cancel:vi.fn()};
 const ui=render(<TimeMarkerLane markers={listCompositionMarkers(fixture(),schema)} selected={[{id:'cut',occurrenceTime:1},{id:'cut2',occurrenceTime:2}]} view={{width:300,scroll:0,pixelsPerSecond:100}} select={vi.fn()} open={vi.fn()} drag={drag}/>);
 const flag=ui.getByRole('button',{name:'标题 · 1 s'});fireEvent.pointerDown(flag,{button:0,pointerId:1,clientX:100,shiftKey:true});vi.advanceTimersByTime(220);fireEvent.pointerMove(flag,{pointerId:1,clientX:130,shiftKey:true});fireEvent.pointerUp(flag,{pointerId:1});
 expect(drag.begin).toHaveBeenCalledWith('cut',1,true,'move');expect(drag.move).toHaveBeenCalledWith(expect.closeTo(.3,10));expect(drag.finish).toHaveBeenCalledTimes(1);
});
