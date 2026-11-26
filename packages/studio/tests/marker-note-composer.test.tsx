// @vitest-environment jsdom
import {cleanup,fireEvent,render as renderUI,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {useState,type ReactNode} from 'react';
import userEvent from '@testing-library/user-event';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {AgentInput,PointNote,type AgentNote,type PendingAnchor} from '../src/components/agent/AgentInput.js';
import {MarkerQuickEdit} from '../src/components/markers/MarkerQuickEdit.js';
import {MarkerRangeProvider} from '../src/studio/marker-range.js';
import {createTimelineController} from '../src/studio/timeline.js';

function RangeEnvironment({children}:{children:ReactNode}){
 const [timeline]=useState(()=>createTimelineController({duration:8,fps:30,width:800}));
 return <MarkerRangeProvider timeline={{read:()=>timeline.read().view,dispatch:operation=>{timeline.dispatch(operation);}}} project={()=>undefined}>{children}</MarkerRangeProvider>;
}
const render=(ui:ReactNode)=>renderUI(ui,{wrapper:RangeEnvironment});

const schema=discoverComposition(defineComposition({id:'note',width:100,height:100,duration:8,fps:30,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
const attachment={$asset:'a'.repeat(64),name:'reference.txt',kind:'file' as const};
const source=editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',markers:[{id:'note',timeSpace:'project',start:1,end:3,label:'Note',notes:'Original',origin:'agent',anchor:{x:20,y:30},attachments:[attachment]}],expectedRevision:0});
const marker=listCompositionMarkers(source,schema)[0];
if(marker.timeSpace!=='project')throw new Error('Expected a project-time marker in this fixture');
const pending={time:1,number:marker.number!,color:'#169cff',x:20,y:30};
beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
 vi.stubGlobal('matchMedia',()=>({matches:true}));
 vi.stubGlobal('CSS',{escape:(value:string)=>value});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

function renderInputRow(submit:(note:AgentNote)=>Promise<void>){
 const activate=vi.fn();
 function Row(){
  const [draft,setDraft]=useState<PendingAnchor>(),[number,setNumber]=useState(1);
  return <StudioThemeProvider><AgentInput locked={false} pointing={false} onPointingChange={()=>{}} pending={draft} upcoming={{number,color:'#169cff'}}
   onActivate={()=>{activate();setDraft({time:number,number,color:'#169cff'});}} onCancelPending={()=>setDraft(undefined)}
   submit={async note=>{await submit(note);setDraft(undefined);setNumber(value=>value+1);}} timeLabel="00:01.00"/><button>Outside</button></StudioThemeProvider>;
 }
 const ui=render(<Row/>);return {...ui,activate,row:ui.container.querySelector<HTMLElement>('.studio-agent-pair')!};
}

it.each(['Enter','button'])('folds the input row after sending with %s and starts another draft only after a new click',async method=>{
 const submit=vi.fn(async(_note:AgentNote)=>{}),user=userEvent.setup(),ui=renderInputRow(submit),field=ui.getByRole('textbox',{name:'写给 Agent 的修改要求'});
 await user.click(field);await user.type(field,'First request');expect(ui.row.dataset.state).toBe('open');
 if(method==='Enter')await user.keyboard('{Enter}');else await user.click(ui.getByRole('button',{name:'保存为 AI 标记'}));
 await waitFor(()=>expect(ui.row.dataset.state).toBe('rest'));
 expect(ui.row.contains(document.activeElement)).toBe(false);expect((field as HTMLTextAreaElement).value).toBe('');expect(ui.activate).toHaveBeenCalledOnce();
 await user.keyboard('{Enter}');expect(submit).toHaveBeenCalledOnce();expect(ui.row.dataset.state).toBe('rest');
 await user.click(ui.getByText('TO AGENT'));expect(ui.row.dataset.state).toBe('open');expect(ui.activate).toHaveBeenCalledTimes(2);
 await user.keyboard('Second request{Enter}');await waitFor(()=>expect(ui.row.dataset.state).toBe('rest'));
 expect(submit.mock.calls.map(([note])=>note.notes)).toEqual(['First request','Second request']);
});

it('keeps the same empty draft while the window is inactive and accepts typing on return',async()=>{
 const submit=vi.fn(async(_note:AgentNote)=>{}),user=userEvent.setup(),ui=renderInputRow(submit);
 const field=ui.getByRole('textbox',{name:'写给 Agent 的修改要求'});
 await user.click(ui.getByText('TO AGENT'));
 expect(document.activeElement).toBe(field);
 const focus=vi.spyOn(document,'hasFocus').mockReturnValue(false);
 try{
  fireEvent.focusOut(field,{relatedTarget:null});
  expect(ui.row.dataset.state).toBe('open');
  focus.mockReturnValue(true);
  fireEvent.focusIn(field,{relatedTarget:null});
  expect(ui.activate).toHaveBeenCalledOnce();
  await user.keyboard('Keep this moment{Enter}');
  await waitFor(()=>expect(submit).toHaveBeenCalledWith(expect.objectContaining({notes:'Keep this moment'})));
 }finally{focus.mockRestore();}
});

it('drops an empty draft when a click moves focus to the page background',async()=>{
 const user=userEvent.setup(),ui=renderInputRow(vi.fn(async()=>{}));
 await user.click(ui.getByText('TO AGENT'));
 await user.click(document.body);
 expect(ui.row.dataset.state).toBe('rest');
});

it('keeps a rejected row submission open with its text and folds after a successful retry',async()=>{
 const submit=vi.fn().mockRejectedValueOnce(Error('Offline')).mockResolvedValue(undefined),user=userEvent.setup(),ui=renderInputRow(submit);
 const field=ui.getByRole('textbox',{name:'写给 Agent 的修改要求'});await user.click(field);await user.type(field,'Keep this draft{Enter}');
 expect((await ui.findByRole('alert')).textContent).toBe('Offline');expect(ui.row.dataset.state).toBe('open');expect((field as HTMLTextAreaElement).value).toBe('Keep this draft');
 await user.click(ui.getByRole('button',{name:'保存为 AI 标记'}));await waitFor(()=>expect(ui.row.dataset.state).toBe('rest'));
 expect(submit).toHaveBeenCalledTimes(2);expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
});

it('keeps focus on an outside control when submission finishes after the user moves on',async()=>{
 let release!:()=>void;
 const submit=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;})),user=userEvent.setup(),ui=renderInputRow(submit);
 await user.click(ui.getByRole('textbox',{name:'写给 Agent 的修改要求'}));await user.keyboard('Send and move on{Enter}');
 const outside=ui.getByRole('button',{name:'Outside'});await user.click(outside);release();
 await waitFor(()=>expect(ui.row.dataset.state).toBe('rest'));expect(document.activeElement).toBe(outside);expect(submit).toHaveBeenCalledOnce();
});

it('creates a viewport-based range from the To Agent checkbox and resets the next note to a point',async()=>{
 const submit=vi.fn(async()=>{});
 const ui=render(<StudioThemeProvider><AgentInput locked={false} pointing={false} onPointingChange={()=>{}} pending={{time:1,number:1,color:'#169cff'}} upcoming={{number:1,color:'#169cff'}}
  onCancelPending={()=>{}} onActivate={()=>{}} submit={submit} timeLabel="00:01.00"/></StudioThemeProvider>);
 fireEvent.change(ui.getByLabelText('写给 Agent 的修改要求'),{target:{value:'Make this larger'}});
 fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));
 fireEvent.keyDown(ui.getByLabelText('写给 Agent 的修改要求'),{key:'Enter'});
 await waitFor(()=>expect(submit).toHaveBeenCalledWith({notes:'Make this larger',attachments:[],duration:8/3,onResolve:'delete'}));
 await waitFor(()=>expect(ui.getByRole('checkbox',{name:'范围'}).getAttribute('aria-checked')).toBe('false'));
 fireEvent.change(ui.getByLabelText('写给 Agent 的修改要求'),{target:{value:'One moment'}});
 fireEvent.keyDown(ui.getByLabelText('写给 Agent 的修改要求'),{key:'Enter'});
 await waitFor(()=>expect(submit).toHaveBeenLastCalledWith({notes:'One moment',attachments:[],duration:0,onResolve:'delete'}));
});

it('uses the same point-note controls on creation and reopen and saves the chosen duration',async()=>{
 const submit=vi.fn(async()=>{}),command=vi.fn(async()=>{}),close=vi.fn();
 const ui=render(<StudioThemeProvider><PointNote pending={pending} locked={false} types={{}} onTypeChange={()=>{}} onCancelPending={()=>{}} submit={submit}/></StudioThemeProvider>);
 const newBody=ui.container.querySelector('.studio-point-note-body')!;
 const structure=[...newBody.children].map(element=>element.className);
 expect(ui.getByRole('button',{name:'添加附件'})).toBeTruthy();
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Point request'}});
 fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});
 await waitFor(()=>expect(submit).toHaveBeenCalledWith({notes:'Point request',attachments:[],duration:8/3,onResolve:'delete'}));
 ui.unmount();
 const reopened=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 expect([...reopened.container.querySelector('.studio-point-note-body')!.children].filter(element=>!element.classList.contains('studio-note-range')).map(element=>element.className)).toEqual(structure);
 expect(reopened.getByRole('checkbox',{name:'范围'}).getAttribute('aria-checked')).toBe('true');
 expect(reopened.getAllByRole('spinbutton')).toHaveLength(2);
 expect(reopened.getByRole('button',{name:'添加附件'})).toBeTruthy();
 expect(reopened.getByText('reference.txt')).toBeTruthy();
 fireEvent.click(reopened.getByRole('checkbox',{name:'范围'}));fireEvent.click(reopened.getByRole('checkbox',{name:'范围'}));
 fireEvent.keyDown(reopened.getByLabelText('AI 标记评论'),{key:'Enter'});
 await waitFor(()=>expect(close).toHaveBeenCalledOnce());
 expect(command).toHaveBeenCalledWith('markers',{operation:'upsert',markers:[{id:marker.id,end:1+8/3,origin:'user'}],expectedRevision:source.revision});
});
it('resets retention for a newly chosen moment, after cancellation and after sending',async()=>{
 const submit=vi.fn(async()=>{}),show=(number:number)=><StudioThemeProvider><AgentInput locked={false} pointing={false} onPointingChange={()=>{}} pending={{time:number,number,color:'#169cff'}} upcoming={{number,color:'#169cff'}} onCancelPending={()=>{}} onActivate={()=>{}} submit={submit} timeLabel="00:01.00"/></StudioThemeProvider>;
 const ui=render(show(1)),keep=ui.getByRole('checkbox',{name:'保留'});
 fireEvent.click(keep);fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));expect(keep.getAttribute('aria-checked')).toBe('true');
 ui.rerender(show(2));expect(keep.getAttribute('aria-checked')).toBe('false');expect(ui.getByRole('checkbox',{name:'范围'}).getAttribute('aria-checked')).toBe('false');
 fireEvent.click(keep);fireEvent.change(ui.getByLabelText('写给 Agent 的修改要求'),{target:{value:'Keep this one'}});fireEvent.keyDown(ui.getByLabelText('写给 Agent 的修改要求'),{key:'Enter'});
 await waitFor(()=>expect(submit).toHaveBeenCalledWith(expect.objectContaining({onResolve:'keep'})));
 await waitFor(()=>expect(keep.getAttribute('aria-checked')).toBe('false'));
});
it('saves a changed retention policy from the quick editor and preserves the choice on failure',async()=>{
 const command=vi.fn().mockRejectedValueOnce(Error('Offline')).mockResolvedValue({}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={{...marker,onResolve:'delete'}} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 const keep=ui.getByRole('checkbox',{name:'保留'});expect(keep.getAttribute('aria-checked')).toBe('false');fireEvent.click(keep);
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});await ui.findByRole('alert');expect(keep.getAttribute('aria-checked')).toBe('true');expect(close).not.toHaveBeenCalled();
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(command.mock.calls[0][1]).toMatchObject({markers:[{id:marker.id,onResolve:'keep'}]});expect(command.mock.calls[1]).toEqual(command.mock.calls[0]);
});

it('preserves an existing custom range when only its comment changes',async()=>{
 const command=vi.fn(async(_route:string,_body:Record<string,unknown>)=>{}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 expect(ui.getByRole('checkbox',{name:'范围'}).getAttribute('aria-checked')).toBe('true');
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Reword this request'}});fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});
 await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(command.mock.calls[0][1]).toMatchObject({markers:[{id:marker.id,notes:'Reword this request'}]});
 expect((command.mock.calls[0][1] as any).markers[0]).not.toHaveProperty('end');
});

it('hides the Agent screenshot when a saved point note is reopened',async()=>{
 const screenshot={$asset:'b'.repeat(64),kind:'image' as const,name:'marked-frame-1s.jpg'};
 const command=vi.fn(async(_route:string,_body:Record<string,unknown>)=>{}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={{...marker,screenshot,attachments:undefined}} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 expect(ui.queryByLabelText('参考附件')).toBeNull();expect(ui.container.querySelector('img')).toBeNull();
 expect(ui.getByRole('button',{name:'添加附件'})).toBeTruthy();
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Reword with hidden context'}});
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});await waitFor(()=>expect(close).toHaveBeenCalledOnce());
 expect(command.mock.calls[0][1]).toMatchObject({markers:[{id:marker.id,notes:'Reword with hidden context'}]});
 expect((command.mock.calls[0][1] as any).markers[0]).not.toHaveProperty('screenshot');
});

it('retains failed changes, retries, and can remove a range and an attachment',async()=>{
 const command=vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));
 fireEvent.click(ui.getByRole('button',{name:'移除附件 1'}));
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});
 expect((await ui.findByRole('alert')).textContent).toBe('Offline');expect(close).not.toHaveBeenCalled();
 expect(ui.getByRole('checkbox',{name:'范围'}).getAttribute('aria-checked')).toBe('false');
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});
 await waitFor(()=>expect(close).toHaveBeenCalledOnce());
 expect(command).toHaveBeenLastCalledWith('markers',{operation:'upsert',markers:[{id:marker.id,end:null,attachments:null,origin:'user'}],expectedRevision:source.revision});
});

it('drops edits on Escape and keeps locked fields disabled',()=>{
 const command=vi.fn(async()=>{}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Escape'});
 expect(close).toHaveBeenCalledOnce();expect(command).not.toHaveBeenCalled();
 ui.unmount();
 const locked=render(<StudioThemeProvider><PointNote pending={pending} locked types={{}} onTypeChange={()=>{}} onCancelPending={()=>{}} submit={vi.fn()}/></StudioThemeProvider>);
 expect((locked.getByRole('checkbox',{name:'范围'}) as HTMLButtonElement).disabled).toBe(true);
 expect((locked.getByRole('button',{name:'添加附件'}) as HTMLButtonElement).disabled).toBe(true);
});

it('saves only once when an outside click follows Enter before the reply arrives',async()=>{
 let release!:()=>void;
 const command=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;})),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/><button>Outside</button></StudioThemeProvider>);
 fireEvent.click(ui.getByRole('checkbox',{name:'范围'}));
 fireEvent.keyDown(ui.getByLabelText('AI 标记评论'),{key:'Enter'});
 fireEvent.pointerDown(ui.getByText('Outside'));
 expect(command).toHaveBeenCalledOnce();release();
 await waitFor(()=>expect(close).toHaveBeenCalledOnce());
});

it('does not save discarded text when Escape on a note button is followed by an outside click',()=>{
 const command=vi.fn(async()=>{}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/><button>Outside</button></StudioThemeProvider>);
 fireEvent.change(ui.getByLabelText('AI 标记评论'),{target:{value:'Discard this draft'}});
 fireEvent.keyDown(ui.getByRole('button',{name:'保存为 AI 标记'}),{key:'Escape'});
 fireEvent.pointerDown(ui.getByText('Outside'));expect(close).toHaveBeenCalledOnce();expect(command).not.toHaveBeenCalled();
});

it('discards a new point draft and removes a saved marker without saving edited content first',async()=>{
 const cancel=vi.fn(),submit=vi.fn(async()=>{});
 const fresh=render(<StudioThemeProvider><PointNote pending={pending} locked={false} onCancelPending={cancel} submit={submit}/></StudioThemeProvider>);
 fireEvent.change(fresh.getByLabelText('AI 标记评论'),{target:{value:'Unsaved draft'}});
 fireEvent.click(fresh.getByRole('button',{name:'删除 AI 标记'}));
 await waitFor(()=>expect(cancel).toHaveBeenCalledOnce());expect(submit).not.toHaveBeenCalled();fresh.unmount();
 const command=vi.fn(async()=>{}),close=vi.fn();
 const saved=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 fireEvent.change(saved.getByLabelText('AI 标记评论'),{target:{value:'Uncommitted edit'}});
 fireEvent.click(saved.getByRole('button',{name:'删除 AI 标记'}));
 await waitFor(()=>expect(close).toHaveBeenCalledOnce());
 expect(command).toHaveBeenCalledExactlyOnceWith('markers',{operation:'remove',ids:[marker.id],expectedRevision:source.revision});
});

it('keeps a failed deletion editable and allows retry',async()=>{
 const command=vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({}),close=vi.fn();
 const ui=render(<StudioThemeProvider><MarkerQuickEdit marker={marker} anchor={{id:marker.id,x:300,y:300}} types={{}} revision={source.revision} locked={false} command={command} close={close}/></StudioThemeProvider>);
 fireEvent.click(ui.getByRole('button',{name:'删除 AI 标记'}));
 expect((await ui.findByRole('alert')).textContent).toBe('Offline');expect(close).not.toHaveBeenCalled();
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('Original');
 fireEvent.click(ui.getByRole('button',{name:'删除 AI 标记'}));await waitFor(()=>expect(close).toHaveBeenCalledOnce());
});
