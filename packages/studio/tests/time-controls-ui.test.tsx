import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {useState} from 'react';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {ParameterGroup} from '../src/components/parameters/ParameterGroup.js';
import {TimeRemapPanel} from '../src/components/timeline/TimeRemapPanel.js';
const schema=discoverComposition(defineComposition({id:'time-ui',duration:3,width:100,height:100,fps:30,component:defineComponent({id:'root',parameters:{},component:()=>null})}));
it('keeps time separate from content and commits percentage edits through one versioned batch',async()=>{
 const commit=vi.fn();function Harness(){const [doc,setDoc]=useState(()=>createCompositionDocument(schema));return <StudioThemeProvider><ParameterGroup label="Root" instanceId={doc.rootInstanceId} onReset={async()=>{}} timeControls={<TimeRemapPanel document={doc} schema={schema} instanceId={doc.rootInstanceId} locked={false} commit={async(operations,revision)=>{commit(operations,revision);setDoc(applyCompositionBatch(doc,schema,{operations,expectedRevision:revision}));}}/>}><p>Content</p></ParameterGroup></StudioThemeProvider>;}
 const ui=render(<Harness/>),content=screen.getByText('Content').closest('details'),input=screen.getByRole('spinbutton',{name:'播放速度'});
 expect(content?.contains(input)).toBe(false);expect(screen.queryByText('片段时间')).toBeNull();expect(ui.container.querySelectorAll('.studio-parameter-section')).toHaveLength(2);
 expect(input.getAttribute('value')).toBe('100');fireEvent.focus(input);fireEvent.change(input,{target:{value:'50'}});fireEvent.blur(input);
 await waitFor(()=>expect(commit).toHaveBeenCalledWith([expect.objectContaining({type:'time-remap/stretch',factor:2})],0));
 await waitFor(()=>expect((screen.getByRole('spinbutton',{name:'播放速度'}) as HTMLInputElement).value).toBe('50'));
});
it('shows custom curve state without flattening it and respects locks on the advanced entry',()=>{
 const doc=createCompositionDocument(schema);doc.instances[doc.rootInstanceId].timeRemap={keyframes:[{id:'a',time:0,value:0,easing:'ease-in'},{id:'b',time:3,value:3,easing:'linear'}]};const commit=vi.fn(),openRetime=vi.fn();
 render(<StudioThemeProvider><TimeRemapPanel document={doc} schema={schema} instanceId={doc.rootInstanceId} locked openRetime={openRetime} commit={commit}/></StudioThemeProvider>);
 expect(screen.getByText('分段变速')).toBeTruthy();expect(screen.queryByRole('spinbutton')).toBeNull();expect(screen.queryByLabelText('播放时间 1')).toBeNull();expect(screen.getByRole('button',{name:'变速控制'}).hasAttribute('disabled')).toBe(true);expect(commit).not.toHaveBeenCalled();
});

it('opens retime controls without creating a second clock editor or changing the document',async()=>{
 const doc=createCompositionDocument(schema),openRetime=vi.fn(),commit=vi.fn();
 render(<StudioThemeProvider><TimeRemapPanel document={doc} schema={schema} instanceId={doc.rootInstanceId} locked={false} openRetime={openRetime} commit={commit}/></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button',{name:'变速控制'}));expect(openRetime).toHaveBeenCalledOnce();expect(commit).not.toHaveBeenCalled();
 expect(screen.queryByRole('button',{name:'进入内容时间'})).toBeNull();
});
it('uses the same inspector button to close an open retime strip',()=>{
 const doc=createCompositionDocument(schema),toggle=vi.fn();render(<StudioThemeProvider><TimeRemapPanel document={doc} schema={schema} instanceId={doc.rootInstanceId} locked={false} retimeOpen openRetime={toggle} commit={async()=>{}}/></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button',{name:'关闭变速控制'}));expect(toggle).toHaveBeenCalledOnce();
});

it('does not offer curve edits as a workaround for a locked timing contract',()=>{
 const Child=defineComponent({id:'fixed',parameters:{},component:()=>null});
 const Root=defineComponent({id:'fixed-root',parameters:{child:field.component({label:'Child',component:Child,editableTiming:false})},component:()=>null});
 const fixed=discoverComposition(defineComposition({id:'fixed-project',component:Root,width:100,height:100,fps:30,duration:3}));
 const doc=createCompositionDocument(fixed),id=(doc.instances[doc.rootInstanceId].values.child as {$instance:string}).$instance;
 render(<StudioThemeProvider><TimeRemapPanel document={doc} schema={fixed} instanceId={id} locked={false} openRetime={vi.fn()} commit={vi.fn()}/></StudioThemeProvider>);
 expect(screen.getByRole('button',{name:'变速控制'}).hasAttribute('disabled')).toBe(true);
 expect(screen.getByRole('spinbutton',{name:'播放速度'}).hasAttribute('disabled')).toBe(true);
 expect(screen.getByText('片段时间由组件固定，无法编辑时间或变速。')).toBeTruthy();
});

it('links speed and duration, keeps speed positive on reverse and freezes the playhead',async()=>{
 const doc=createCompositionDocument(schema),id=doc.rootInstanceId,commit=vi.fn();
 const ui=render(<StudioThemeProvider><TimeRemapPanel time={1.25} document={doc} schema={schema} instanceId={id} locked={false} commit={commit}/></StudioThemeProvider>);
 const duration=screen.getByRole('spinbutton',{name:'变速后时长'});fireEvent.focus(duration);fireEvent.change(duration,{target:{value:'6'}});fireEvent.blur(duration);
 await waitFor(()=>expect(commit).toHaveBeenCalledWith([expect.objectContaining({factor:2})],0));
 fireEvent.click(screen.getByRole('button',{name:'倒放'}));await waitFor(()=>expect(commit).toHaveBeenCalledTimes(2));
 const reversed=applyCompositionBatch(doc,schema,{operations:commit.mock.calls[1][0],expectedRevision:0});
 ui.rerender(<StudioThemeProvider><TimeRemapPanel time={1.25} document={reversed} schema={schema} instanceId={id} locked={false} commit={commit}/></StudioThemeProvider>);
 expect(screen.getByRole('button',{name:'倒放'}).getAttribute('aria-pressed')).toBe('true');expect((screen.getByRole('spinbutton',{name:'播放速度'}) as HTMLInputElement).value).toBe('100');
 fireEvent.click(screen.getByRole('button',{name:'定格'}));await waitFor(()=>expect(commit).toHaveBeenLastCalledWith([expect.objectContaining({operation:'freeze',time:1.25,duration:1})],reversed.revision));
});
