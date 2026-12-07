// @vitest-environment jsdom
import {StudioThemeProvider} from '../src/lib/theme.js';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {ProWorkflowProvider,ProWorkflowBanner} from '../src/components/workspace/pro-workflow-feature.js';
import {proRequestIds,useProWorkflow} from '../src/components/workspace/pro-workflow-context.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
import {CanvasMarkers} from '../src/components/canvas/CanvasMarkers.js';
import {ProjectTypeInfo} from '../src/components/workspace/ProjectTypeInfo.js';
import {MarkerDetails} from '../src/components/timeline/MarkerDetails.js';
import {ProSplitEditor} from '../src/components/canvas/ProSplitMarkers.js';
import {TimeMarkerLane} from '../src/components/timeline/TimeMarkerLane.js';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
class Observer{observe(){} unobserve(){} disconnect(){}}
function Theme({children}:{children:import('react').ReactNode}){vi.stubGlobal('ResizeObserver',Observer);vi.stubGlobal('CSS',{escape:(value:string)=>value});return <UiProvider><StudioThemeProvider theme="light" persist={false}>{children}</StudioThemeProvider></UiProvider>;}

function WorkflowReady(){return useProWorkflow() ? <span data-testid="workflow-ready"/> : null;}

it('keeps the capture tab available both before and after the split workflow loads',async()=>{
 vi.stubGlobal('location',new URL('http://127.0.0.1/?telemetry=preview'));
 const ui=render(<Theme><ProWorkflowProvider projectType="standard" marking={false} markers={{p:{id:'p',label:'Pro',timeSpace:'project',start:1,intent:{kind:'pro-edit'}}}} onMarkingChange={vi.fn()} onDiscard={vi.fn()} request={vi.fn()} locked={false}><ProWorkflowBanner/><input aria-label="Capture time"/><WorkflowReady/></ProWorkflowProvider></Theme>);
 const clock=ui.getByRole('textbox',{name:'Capture time'});clock.focus();
 await ui.findByTestId('workflow-ready');
 expect(ui.queryByRole('dialog')).toBeNull();expect(ui.queryByRole('region')).toBeNull();
 expect(document.activeElement).toBe(clock);
});

it('finishing keeps the split workspace open with a short prompt, and returning discards its requests',async()=>{
 const discard=vi.fn(),copy=vi.fn().mockResolvedValue(undefined);
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:copy}});
 function Harness(){const [marking,setMarking]=useState(false),[markers,setMarkers]=useState({});return <Theme><ProWorkflowProvider projectType="standard" marking={marking} markers={markers} onMarkingChange={setMarking} onDiscard={()=>{discard();setMarkers({});}} request={vi.fn()} locked={false}><ProjectTypeInfo projectType="standard"/><ProWorkflowBanner/><WorkflowReady/><button onClick={()=>setMarkers({p:{id:'p',label:'Pro',start:1,intent:{kind:'pro-edit'},notes:'Do not repeat these private details in the prompt'}})}>Choose</button></ProWorkflowProvider></Theme>;}
 const ui=render(<Harness/>);await ui.findByTestId('workflow-ready');fireEvent.click(ui.getByRole('button',{name:'PRO'}));
 await waitFor(()=>expect(ui.getByText('选择要拆分的内容')).toBeTruthy());
 expect(ui.getByRole('button',{name:'完成选择'}).hasAttribute('disabled')).toBe(true);
 expect(ui.getByRole('button',{name:'标准'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(ui.getByRole('button',{name:'Choose'}));
 fireEvent.click(ui.getByRole('button',{name:'完成选择'}));
 await waitFor(()=>expect(ui.getByRole('dialog',{name:'拆分为可编辑图层'})).toBeTruthy());
 expect(ui.queryByRole('button',{name:'退回标准模式'})).toBeNull();
 expect(ui.getAllByRole('listitem')).toHaveLength(3);
 fireEvent.keyDown(ui.getByRole('dialog'),{key:'Escape'});expect(ui.getByRole('dialog')).toBeTruthy();
 const prompt=ui.getByText(/可编辑关键帧/).textContent;
 expect(prompt).not.toContain('Do not repeat these private details in the prompt');
 fireEvent.click(ui.getByRole('button',{name:'复制提示词'}));
 await waitFor(()=>expect(copy).toHaveBeenCalledWith(prompt));
 expect(ui.getByRole('dialog',{name:'拆分为可编辑图层'})).toBeTruthy();
 await waitFor(()=>expect(ui.container.ownerDocument.querySelector('[aria-current="step"]')?.textContent).toContain('等待 Agent 拆分'));
 fireEvent.click(ui.getByRole('button',{name:'继续选择'}));
 await waitFor(()=>expect(ui.getByRole('button',{name:'完成选择'})).toBeTruthy());
 fireEvent.click(ui.getByRole('button',{name:'退回标准模式'}));
 expect(ui.getByRole('alertdialog').textContent).toContain('删除本次全部拆分选择');expect(discard).not.toHaveBeenCalled();
 expect(document.activeElement).toBe(ui.getByRole('button',{name:'留在 Pro'}));
 fireEvent.click(ui.getByRole('button',{name:'留在 Pro'}));expect(discard).not.toHaveBeenCalled();
 fireEvent.click(ui.getByRole('button',{name:'退回标准模式'}));fireEvent.click(ui.getByRole('button',{name:'删除并退回'}));
 await waitFor(()=>expect(ui.queryByRole('region',{name:'拆分为可编辑图层'})).toBeNull());expect(discard).toHaveBeenCalledOnce();
 fireEvent.click(ui.getByRole('button',{name:'PRO'}));
 await waitFor(()=>expect(ui.getByRole('button',{name:'完成选择'}).hasAttribute('disabled')).toBe(true));
});

it('keeps the waiting step during partial completion and reveals ready layers from the same modal',async()=>{
 const reveal=vi.fn(),change=vi.fn(),request=vi.fn(),clipboard=vi.fn().mockResolvedValue(undefined);
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:clipboard}});
 const marker=(id:string,done:boolean)=>({id,label:'Pro',timeSpace:'project' as const,start:1,intent:{kind:'pro-edit' as const},...(done?{completion:{requestVersion:1}}:{})});
 const draw=(completed:number)=><Theme><ProWorkflowProvider projectType="pro" projectDirectory="/current" marking={false} markers={{p:marker('p',completed>=1),q:marker('q',completed>=2)}} handoff={completed===2?{directory:'/current',instanceIds:['title'],time:1,requests:[]}:undefined} onMarkingChange={change} onDiscard={vi.fn()} onReveal={reveal} request={request} locked={false}><ProWorkflowBanner/></ProWorkflowProvider></Theme>;
 const ui=render(draw(0));fireEvent.click(await ui.findByRole('button',{name:'复制提示词'}));
 await waitFor(()=>expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('等待 Agent 拆分'));
 ui.rerender(draw(1));expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('等待 Agent 拆分');
 ui.rerender(draw(2));expect(ui.getByRole('dialog',{name:'可编辑图层已准备好'})).toBeTruthy();expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('查看图层');
 expect(ui.getAllByRole('button',{name:'查看图层'})).toHaveLength(1);
 fireEvent.click(ui.getByRole('button',{name:'查看图层'}));await waitFor(()=>expect(reveal).toHaveBeenCalledWith({directory:'/current',instanceIds:['title'],time:1,requests:[]}));
 expect(request).not.toHaveBeenCalled();
});

it('a failed save keeps the workflow visible and never opens the destination',async()=>{
 const request=vi.fn(),change=vi.fn().mockRejectedValue(new Error('Unsaved marker'));
 const ui=render(<Theme><ProWorkflowProvider projectType="standard" marking={false} markers={{}} handoff={{directory:'/pro',instanceIds:['title'],time:1,requests:[]}} request={request} onMarkingChange={change} onDiscard={vi.fn()} locked={false}><ProWorkflowBanner/></ProWorkflowProvider></Theme>);
 fireEvent.click(await ui.findByRole('button',{name:'打开可编辑工程'}));await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('Unsaved marker'));expect(request).not.toHaveBeenCalled();
});

it('keeping an unsaved sketch stops the workflow step that asked to leave',async()=>{
 const request=vi.fn(),change=vi.fn().mockResolvedValue(false);
 const ui=render(<Theme><ProWorkflowProvider projectType="standard" marking={false} markers={{}} handoff={{directory:'/pro',instanceIds:['title'],time:1,requests:[]}} request={request} onMarkingChange={change} onDiscard={vi.fn()} locked={false}><ProWorkflowBanner/></ProWorkflowProvider></Theme>);
 fireEvent.click(await ui.findByRole('button',{name:'打开可编辑工程'}));
 await waitFor(()=>expect(change).toHaveBeenCalledWith(false));
 await new Promise(resolve=>setTimeout(resolve,0));
 expect(request).not.toHaveBeenCalled();expect(ui.queryByRole('alert')).toBeNull();
});

it('Pro shortcuts save as versioned intent while ordinary notes keep their original editor',async()=>{
 const component=defineComponent({id:'root',parameters:{},component:()=>null}),schema=discoverComposition(defineComposition({id:'test',component,width:640,height:360,duration:3,fps:30}));
 let doc=createCompositionDocument(schema);
 doc=editCompositionMarkers(doc,schema,{operation:'upsert',expectedRevision:doc.revision,markers:[{id:'p',label:'Pro',start:1,intent:{kind:'pro-edit'},onResolve:'keep'}]});
 const marker=listCompositionMarkers(doc,schema)[0],close=vi.fn();
 const command=vi.fn(async(_route,body)=>{doc=editCompositionMarkers(doc,schema,body);return {document:doc};});
 const ui=render(<Theme><ProSplitEditor registerSave={()=>()=>{}} marker={marker} types={{}} revision={doc.revision} locked={false} select={()=>{}} close={close} command={command} preview={vi.fn()} assetUrl={()=>''}/></Theme>);
 expect(ui.getByRole('button',{name:'添加附件'})).toBeTruthy();
 fireEvent.click(ui.getByRole('checkbox',{name:'文字与图片'}));fireEvent.change(ui.getByLabelText('拆分需求'),{target:{value:'Make the title editable'}});fireEvent.click(ui.getByRole('button',{name:'确定拆分选择'}));
 await waitFor(()=>expect(close).toHaveBeenCalled());expect(doc.timeMarkers!.p.intent).toEqual({kind:'pro-edit',controls:['content']});expect(doc.timeMarkers!.p.requestVersion).toBeGreaterThan(marker.requestVersion!);expect(doc.timeMarkers!.p.notes).toBe('Make the title editable');
 ui.unmount();const normal={...marker,intent:undefined};
 const plain=render(<Theme><MarkerDetails marker={normal} types={{}} revision={doc.revision} locked={false} select={()=>{}} close={()=>{}} command={command} preview={vi.fn()} assetUrl={()=>''}/></Theme>);
 expect(plain.queryByRole('checkbox',{name:'文字与图片'})).toBeNull();expect(plain.getByRole('button',{name:'保存'})).toBeTruthy();
});

it('only shows split choices at their own frame or within their range, while retaining timeline navigation',async()=>{
 const split={id:'p',timeSpace:'project' as const,label:'Pro',start:1,intent:{kind:'pro-edit' as const},origin:'user' as const,anchor:{x:40,y:20},stale:false,occurrences:[{start:1,end:1}],notes:'Title controls'};
 const normal={...split,id:'normal',intent:undefined,notes:'Ordinary note'};
 const services:AiMarkerServices={markers:[normal,split],active:false,locked:false,selected:[],showCanvas:false,showTimeline:false,setShowCanvas:vi.fn(),setShowTimeline:vi.fn(),add:vi.fn(),select:vi.fn(),open:vi.fn(),leave:vi.fn(),commit:vi.fn(),error:vi.fn(),manage:vi.fn()};
 const draw=(time:number)=><Theme><ProWorkflowProvider projectType="standard" marking={false} markers={{p:split}} onMarkingChange={vi.fn()} onDiscard={vi.fn()} request={vi.fn()} locked={false}><AiMarkerProvider value={services}><CanvasMarkers document={{revision:1,settings:{width:640,height:360,duration:3,fps:30}}} time={time} viewport={{x:0,y:0,scale:1}}/><TimeMarkerLane visible={false} markers={services.markers} selected={[]} view={{width:400,pixelsPerSecond:100,scroll:0}} select={services.select} open={services.open}/></AiMarkerProvider></ProWorkflowProvider></Theme>;
 const ui=render(draw(1)),choice={name:/调整拆分选择.*Title controls/};
 await ui.findByRole('button',choice);expect(ui.queryByText('Ordinary note')).toBeNull();
 fireEvent.click(ui.getByRole('button',choice));expect(services.select).toHaveBeenCalledWith('p',1);expect(services.open).toHaveBeenCalledWith('p',expect.anything());expect(services.add).not.toHaveBeenCalled();
 ui.rerender(draw(2));expect(ui.queryByRole('button',choice)).toBeNull();
 expect(ui.container.querySelector('[data-time-marker-id="p"]')).toBeTruthy();expect(ui.container.querySelector('[data-time-marker-id="normal"]')).toBeNull();
 ui.rerender(draw(1+1/60));expect(ui.getByRole('button',choice)).toBeTruthy();
 ui.rerender(draw(1+1/30));expect(ui.queryByRole('button',choice)).toBeNull();
 services.markers=[normal,{...split,end:2,occurrences:[{start:1,end:2}]}];
 ui.rerender(draw(1.5));expect(ui.getByRole('button',choice)).toBeTruthy();
 ui.rerender(draw(2.1));expect(ui.queryByRole('button',choice)).toBeNull();
});

it('only discards pending user split requests and stays open when cleanup fails',async()=>{
 const split={id:'p',timeSpace:'project' as const,label:'Pro',start:1,intent:{kind:'pro-edit' as const}},ordinary={id:'n',timeSpace:'project' as const,label:'Note',start:1};
 expect(proRequestIds({p:split,n:ordinary,done:{...split,id:'done',completion:{requestVersion:1}},agent:{...split,id:'agent',origin:'agent'}})).toEqual(['p']);
 expect(proRequestIds({p:split,n:ordinary,done:{...split,id:'done',completion:{requestVersion:1}}},true)).toEqual(['p','done']);
 const ui=render(<Theme><ProWorkflowProvider projectType="standard" marking={true} markers={{p:split}} onMarkingChange={vi.fn()} onDiscard={vi.fn().mockRejectedValue(new Error('Project is busy; wait or cancel the running operation before closing'))} request={vi.fn()} locked={false}><ProWorkflowBanner/></ProWorkflowProvider></Theme>);
 fireEvent.click(await ui.findByRole('button',{name:'退回标准模式'}));fireEvent.click(ui.getByRole('button',{name:'删除并退回'}));await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('工程正忙；请等待或取消正在进行的操作后再关闭'));
 expect(ui.getByRole('alertdialog')).toBeTruthy();
});
