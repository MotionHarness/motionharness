import { keyframeClipboard } from '../src/studio/keyframe-clipboard.js';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Activity} from 'react';
import * as valueGraph from '../src/studio/value-graph.js';
import {defineComponent,defineComposition,discoverComposition,field,type CompositionSchema} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionTimeRemap,type CompositionDocument} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {CompositionTimeline} from '../src/studio/CompositionTimeline.js';
import {ValueGraphEditor} from '../src/components/timeline/ValueGraphEditor.js';
import {createTimelineState} from '../src/studio/timeline.js';
import {cubicBezier,NAMED_EASINGS} from '@motionharness/sdk/easing';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';
import {renderWithStudio} from './helpers/render.js';

type BatchOps = Parameters<typeof applyCompositionBatch>[2]['operations'];
const schema=discoverComposition(defineComposition({id:'graph',duration:4,fps:30,width:100,height:100,component:defineComponent({id:'root',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:0},{time:2,value:100,easing:'ease-out'},{time:3,value:50}]}})},component:()=>null})}));
type CommitFn = Parameters<typeof ValueGraphEditor>[0]['commit'];
function makeProps(doc:CompositionDocument=createCompositionDocument(schema),contract:CompositionSchema=schema,overrides:Record<string,unknown>={}){
 return {active:true,activation:{},document:doc,schema:contract,contextKey:'test',time:0,view:createTimelineState({duration:doc.settings.duration,fps:30,width:656,pixelsPerSecond:100}),locked:false,selectedInstances:[doc.rootInstanceId],selectedKeys:[] as never[],operation:vi.fn(),seek:vi.fn(),pause:vi.fn(),select:vi.fn(),toggle:vi.fn(),preview:vi.fn(),commit:vi.fn<CommitFn>(async()=>{}),...overrides};
}
function setup(withActivity=false,active=true){
 const props=makeProps(createCompositionDocument(schema),schema,{active});
 const graphProps={...props,renderLayers:((checkbox,legend)=><CompositionTimeline document={props.document} schema={schema} time={0} seek={props.seek} move={async()=>{}} labelsOnly curveCheckbox={checkbox} curveLegend={legend} disclosure={[new Set([props.document.rootInstanceId]),()=>{}]}/>) satisfies NonNullable<Parameters<typeof ValueGraphEditor>[0]['renderLayers']>};
 const graph=<ValueGraphEditor {...graphProps}/>;
 return {props:graphProps,...renderWithStudio(withActivity?<Activity mode="visible">{graph}</Activity>:graph)};
}
function applyCommit(commit:{mock:{calls:unknown[][]}},doc:CompositionDocument,index=0,contract:CompositionSchema=schema){
 const [operations,revision]=commit.mock.calls[index] as unknown as [BatchOps,number];
 return {operations,revision,next:applyCompositionBatch(doc,contract,{operations,expectedRevision:revision})};
}
beforeEach(() => { vi.spyOn(SVGElement.prototype,'getBoundingClientRect').mockReturnValue({x:0,y:0,left:0,top:0,right:700,bottom:220,width:700,height:220,toJSON:()=>({})}); });
afterEach(() => { keyframeClipboard.clear(); });
it('routes playback and zoom from the graph ruler without duplicating local navigation',()=>{
 const {props,unmount}=setup();unmount();
 const toggle=vi.fn(),step=vi.fn(),zoom=vi.fn();
 function App(){useStudioShortcuts({locked:false,toggle,step,zoom});return <div className="studio-timeline-panel"><ValueGraphEditor {...props}/><input aria-label="Curve value"/><div role="slider" aria-label="Parameter slider" tabIndex={0}/></div>;}
 const {container}=renderWithStudio(<App/>);
 const ruler=screen.getByRole('slider',{name:'曲线播放位置'});
 fireEvent.keyDown(ruler,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledOnce();
 fireEvent.keyDown(ruler,{key:' ',code:'Space',repeat:true});expect(toggle).toHaveBeenCalledOnce();
 fireEvent.keyDown(ruler,{key:'+'});expect(zoom).toHaveBeenCalledExactlyOnceWith('in');
 fireEvent.keyDown(ruler,{key:'ArrowRight'});expect(props.operation).toHaveBeenCalledExactlyOnceWith({type:'step',direction:1});expect(step).not.toHaveBeenCalled();
 fireEvent.keyDown(screen.getByLabelText('Curve value'),{key:' ',code:'Space'});
 fireEvent.keyDown(screen.getByRole('slider',{name:'Parameter slider'}),{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledOnce();
 const plot=container.querySelector('.studio-graph-plot')!;
 screen.getByLabelText('Curve value').focus();fireEvent.pointerDown(screen.getByRole('img',{name:'值图表'}),{button:0});expect(document.activeElement).toBe(plot);
 fireEvent.keyDown(plot,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledTimes(2);
 fireEvent.keyDown(container.querySelector('[data-graph-key]')!,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledTimes(3);
 const handle=container.querySelector('[data-graph-handle]')!;expect(handle).not.toBeNull();
 fireEvent.keyDown(handle,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledTimes(4);
 fireEvent.keyDown(handle,{key:' ',code:'Space',repeat:true});expect(toggle).toHaveBeenCalledTimes(4);
 const modal=document.createElement('div');modal.setAttribute('role','dialog');modal.dataset.state='open';document.body.append(modal);
 fireEvent.keyDown(plot,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledTimes(4);modal.remove();
});

it('sizes the graph in layout pixels when its parent is rotated or scaled',()=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockImplementation(function(this:HTMLElement){return this.classList.contains('studio-graph-plot')?700:0;});
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockImplementation(function(this:HTMLElement){return this.classList.contains('studio-graph-plot')?220:0;});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({x:0,y:0,left:0,top:0,right:1050,bottom:2,width:1050,height:2,toJSON:()=>({})});
 const {container,props}=setup();
 expect(container.querySelector('svg[aria-label="值图表"]')?.getAttribute('viewBox')).toBe('0 0 700 220');
 expect(props.operation).toHaveBeenCalledWith({type:'resize',width:656});
 for(const key of container.querySelectorAll('[data-graph-key]')){
  const y=Number(key.getAttribute('y'));
  expect(y).toBeGreaterThanOrEqual(0);expect(y+8).toBeLessThanOrEqual(220);
 }
});

function valueAxisRange(container:HTMLElement){
 const values=[...container.querySelectorAll('.studio-graph-axis')].map(node=>Number(node.textContent));
 return {min:values[0],max:values.at(-1)!,span:values.at(-1)!-values[0]};
}
it('keeps manual vertical zoom through edits, seeking and reopening, then restores auto-fit',async()=>{
 const {props,container,rerender}=setup(true),original=structuredClone(props.document),initial=valueAxisRange(container);
 const anchor=container.querySelector('[data-graph-key]')!,anchorY=Number(anchor.getAttribute('y'));
 fireEvent.click(screen.getByRole('button',{name:'放大纵轴'}));
 const zoomed=valueAxisRange(container);expect(zoomed.span).toBeCloseTo(initial.span/1.5,1);
 expect(Number(anchor.getAttribute('y'))).toBeCloseTo(anchorY);
 expect(props.operation).not.toHaveBeenCalled();expect(props.commit).not.toHaveBeenCalled();expect(props.document).toEqual(original);
 rerender(<Activity mode="hidden"><ValueGraphEditor {...props} active={false}/></Activity>);
 rerender(<Activity mode="visible"><ValueGraphEditor {...props} time={2}/></Activity>);
 expect(valueAxisRange(container)).toEqual(zoomed);
 const key=container.querySelector(`[data-graph-key="${props.document.instances[props.document.rootInstanceId].tracks.x.keyframes[2].id}"]`)!,svg=container.querySelector('svg[role="img"]')!;
 const x=Number(key.getAttribute('x'))+4,y=Number(key.getAttribute('y'))+4;
 fireEvent.pointerDown(key,{button:0,clientX:x,clientY:y});fireEvent.pointerUp(svg,{clientX:x,clientY:y-18.8});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,props.document);
 expect(next.instances[next.rootInstanceId].tracks.x.keyframes[2].value).toBeCloseTo(50+(initial.span/1.5)*.1);
 rerender(<Activity mode="visible"><ValueGraphEditor {...props} document={next} time={2}/></Activity>);
 await waitFor(()=>expect(container.querySelector('[aria-busy=true]')).toBeNull());expect(valueAxisRange(container)).toEqual(zoomed);
 fireEvent.click(screen.getByRole('button',{name:'纵轴自动适配'}));
 expect(valueAxisRange(container)).toEqual(initial);expect(screen.getByRole('button',{name:'纵轴自动适配'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'缩小纵轴'}));expect(valueAxisRange(container).span).toBeCloseTo(initial.span*1.5);
 rerender(<ValueGraphEditor {...props} contextKey="other-project"/>);
 expect(valueAxisRange(container)).toEqual(initial);
});

it.each([false,true])('zooms values at the mouse and pans vertically with embedded=%s',embedded=>{
 const {props,container,rerender}=setup(),before=structuredClone(props.document);
 rerender(<ValueGraphEditor {...props} embedded={embedded}/>);
 const plot=container.querySelector('.studio-graph-plot')!,initial=valueAxisRange(container),anchor=initial.max-initial.span*.25;
 fireEvent.wheel(plot,{deltaY:-120,clientY:63,altKey:true});
 const zoomed=valueAxisRange(container);expect(zoomed.span).toBeLessThan(initial.span);expect((anchor-zoomed.min)/zoomed.span).toBeCloseTo(.75,2);
 expect(props.operation).not.toHaveBeenCalled();
 fireEvent.wheel(plot,{deltaY:24});const panned=valueAxisRange(container);
 expect(panned.span).toBeCloseTo(zoomed.span,1);expect(panned.min).toBeLessThan(zoomed.min);
 fireEvent.wheel(plot,{deltaY:-120,ctrlKey:true});expect(valueAxisRange(container)).toEqual(panned);
 expect(props.operation).toHaveBeenCalledTimes(embedded?0:1);
 expect(props.commit).not.toHaveBeenCalled();expect(props.seek).not.toHaveBeenCalled();expect(props.document).toEqual(before);
});

it('disables value-axis controls while locked or no curves are displayed',()=>{
 const {props,container,rerender}=setup(),range=valueAxisRange(container);
 rerender(<ValueGraphEditor {...props} locked/>);
 expect(screen.getByRole('button',{name:'放大纵轴'}).hasAttribute('disabled')).toBe(true);
 fireEvent.wheel(container.querySelector('.studio-graph-plot')!,{deltaY:-120,altKey:true});expect(valueAxisRange(container)).toEqual(range);
 rerender(<ValueGraphEditor {...props}/>);fireEvent.click(screen.getByRole('checkbox',{name:'显示曲线：X'}));
 expect(screen.getByRole('button',{name:'放大纵轴'}).hasAttribute('disabled')).toBe(true);expect(props.commit).not.toHaveBeenCalled();
});
it('preserves curve filters across Activity reconnects and initializes a new editing context',()=>{
 const {props,container,rerender}=setup(true);
 fireEvent.click(screen.getByRole('checkbox',{name:'显示曲线：X'}));
 expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(0);
 rerender(<Activity mode="hidden"><ValueGraphEditor {...props} active={false}/></Activity>);
 rerender(<Activity mode="visible"><ValueGraphEditor {...props}/></Activity>);
 expect((screen.getByRole('checkbox',{name:'显示曲线：X'}) as HTMLInputElement).checked).toBe(false);
 expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(0);
 rerender(<Activity mode="hidden"><ValueGraphEditor {...props} contextKey="other-work"/></Activity>);
 rerender(<Activity mode="visible"><ValueGraphEditor {...props} contextKey="other-work"/></Activity>);
 expect((screen.getByRole('checkbox',{name:'显示曲线：X'}) as HTMLInputElement).checked).toBe(true);
 expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(3);
});
it('does no curve work while inactive and restores the latest document without losing filters',()=>{
 const {props,container,rerender}=setup();
 fireEvent.click(screen.getByRole('checkbox',{name:'显示曲线：X'}));
 const curves=vi.spyOn(valueGraph,'valueCurves');
 const next=structuredClone(props.document);next.instances[next.rootInstanceId].tracks.x.keyframes[1].value=75;
 rerender(<ValueGraphEditor {...props} active={false} document={next} time={2}/>);
 expect(curves).not.toHaveBeenCalled();expect(container.querySelector('.studio-graph-editor')).toBeNull();
 rerender(<ValueGraphEditor {...props} active={false} document={structuredClone(next)} time={3} hiddenInstances={[]}/>);
 expect(curves).not.toHaveBeenCalled();
 rerender(<ValueGraphEditor {...props} document={next} time={3}/>);
 expect(curves).toHaveBeenCalledOnce();
 expect((screen.getByRole('checkbox',{name:'显示曲线：X'}) as HTMLInputElement).checked).toBe(false);
 expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(0);
 fireEvent.click(screen.getByRole('checkbox',{name:'显示曲线：X'}));
 expect(screen.getByRole('button',{name:'X：2 秒，值 75'})).toBeTruthy();
});
it('defers the initial graph query until the first activation',()=>{
 const curves=vi.spyOn(valueGraph,'valueCurves'),props=makeProps(createCompositionDocument(schema),schema,{active:false,contextKey:'deferred'});
 const view=renderWithStudio(<ValueGraphEditor {...props}/>);expect(curves).not.toHaveBeenCalled();
 view.rerender(<ValueGraphEditor {...props} active/>);expect(curves).toHaveBeenCalledOnce();expect(view.container.querySelectorAll('[data-graph-key]')).toHaveLength(3);
});
it('uses explicit graph activation to include the current selection even if the hidden effect never ran',()=>{
 const Child=defineComponent({id:'activation-child',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:1}]}})},component:()=>null});
 const Root=defineComponent({id:'activation-root',parameters:{first:field.component({label:'First',component:Child}),second:field.component({label:'Second',component:Child})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'activation',component:Root,width:100,height:100,duration:4,fps:30}));
 const document=createCompositionDocument(contract),root=document.instances[document.rootInstanceId];
 const first=(root.values.first as {$instance:string}).$instance,second=(root.values.second as {$instance:string}).$instance;
 const props=makeProps(document,contract,{contextKey:'activation',selectedInstances:[first]});
 const initial={},next={};
 const content=(activation:object,selection:string[])=><Activity mode="visible"><ValueGraphEditor {...props} activation={activation} selectedInstances={selection}/></Activity>;
 const view=renderWithStudio(content(initial,[first]));
 expect(view.container.querySelectorAll('[data-graph-key]')).toHaveLength(1);
 view.rerender(content(next,[second]));
 expect(view.container.querySelectorAll('[data-graph-key]')).toHaveLength(2);
 const secondCurve=()=>view.container.querySelector(`[data-graph-key="${document.instances[second].tracks.x.keyframes[0].id}"]`)?.parentElement?.querySelector('.studio-graph-curve');
 expect(secondCurve()?.getAttribute('data-active')).toBe('true');
 view.rerender(<Activity mode="hidden"><ValueGraphEditor {...props} activation={next} selectedInstances={[first]}/></Activity>);
 view.rerender(content(next,[first]));
 expect(secondCurve()?.getAttribute('data-active')).toBe('true');
});
it('selects without switching mode, switches on double click, and filters curves without editing the document',()=>{
 const {props,container,rerender}=setup(),key=container.querySelector('[data-graph-key]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(key,{button:0,clientX:144,clientY:198});fireEvent.pointerUp(svg,{clientX:144,clientY:198});
 expect(props.select).toHaveBeenCalledOnce();expect(props.seek).toHaveBeenCalledWith(1);expect(props.toggle).not.toHaveBeenCalled();expect(props.commit).not.toHaveBeenCalled();
 fireEvent.doubleClick(key);expect(props.toggle).toHaveBeenCalledOnce();
 fireEvent.click(screen.getByRole('checkbox',{name:'显示曲线：X'}));expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(0);expect(props.commit).not.toHaveBeenCalled();
});
it('uses real group ownership for curve checkboxes when hidden ancestors reduce indentation',()=>{
 const Leaf=defineComponent({id:'curve-leaf',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}]}})},component:()=>null});
 const Group=defineComponent({id:'curve-group',parameters:{leaf:field.component({label:'标题',component:Leaf})},component:()=>null});
 const Root=defineComponent({id:'curve-root',parameters:{group:field.component({label:'A组',component:Group}),other:field.component({label:'其他图层',component:Leaf})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'曲线层级',component:Root,width:100,height:100,fps:30,duration:4}));
 const document=createCompositionDocument(schema),before=structuredClone(document),root=document.rootInstanceId,group=(document.instances[root].values.group as {$instance:string}).$instance;
 const props=makeProps(document,schema,{contextKey:'nested',selectedInstances:[group]});
 const {container}=renderWithStudio(<ValueGraphEditor {...props} renderLayers={(checkbox,legend)=><CompositionTimeline document={document} schema={schema} time={0} seek={props.seek} move={async()=>{}} hiddenInstances={[root]} labelsOnly curveCheckbox={checkbox} curveLegend={legend}/>}/>);
 expect(screen.queryByRole('button',{name:'选择曲线层级'})).toBeNull();
 const checkbox=screen.getByRole('checkbox',{name:'显示A组运动曲线'});
 const groupLines=()=>container.querySelectorAll(`[data-timeline-row-id="${group}"] .studio-timeline-curve-legend>[data-curve-id]`);
 expect(groupLines()).toHaveLength(1);
 fireEvent.click(checkbox);expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(0);
 expect(groupLines()).toHaveLength(0);
 fireEvent.click(checkbox);expect(container.querySelectorAll('[data-graph-key]')).toHaveLength(2);
 expect((screen.getByRole('checkbox',{name:'显示其他图层运动曲线'}) as HTMLInputElement).checked).toBe(false);
 expect(document).toEqual(before);expect(props.commit).not.toHaveBeenCalled();
});
it('shows all numeric axes of a compound track with their actual plot colors',()=>{
 const position={x:0,y:20,scaleX:1,scaleY:1,rotation:0};
 const schema=discoverComposition(defineComposition({id:'compound-legend',duration:4,fps:30,width:100,height:100,component:defineComponent({id:'compound-root',parameters:{
  position:field.transform({label:'Position',default:position,animatable:true,defaultAnimation:{keyframes:[{time:0,value:position},{time:2,value:{...position,x:100,y:50}}]}}),
  gain:field.number({label:'Gain',default:1,animatable:true,defaultAnimation:{keyframes:[{time:0,value:1},{time:2,value:2}]}}),
 },component:()=>null})}));
 const document=createCompositionDocument(schema),before=structuredClone(document),props=makeProps(document,schema,{contextKey:'compound'}),commit=props.commit;
 const {container}=renderWithStudio(<ValueGraphEditor {...props}
  renderLayers={(checkbox,legend)=><CompositionTimeline document={document} schema={schema} time={0} seek={vi.fn()} move={async()=>{}} labelsOnly curveCheckbox={checkbox} curveLegend={legend} disclosure={[new Set([document.rootInstanceId]),()=>{}]}/>}/>);
 const row=container.querySelector(`[data-property-row] [aria-label="选择Position"]`)!,curves=valueGraph.valueCurves(document,schema).filter(curve=>curve.axis);
 expect(curves.length).toBeGreaterThan(1);
 expect(row.querySelectorAll('[data-curve-id]')).toHaveLength(curves.length);
 for(const curve of curves){
  const line=[...row.querySelectorAll<HTMLElement>('[data-curve-id]')].find(line=>line.dataset.curveId===curve.id)!;
  const path=screen.getByLabelText(`曲线：${curve.label}`);
  expect(line.title).toBe(curve.label);expect(line.style.backgroundColor).toBe(path.closest('g')!.style.color);
 }
 fireEvent.click(screen.getByRole('checkbox',{name:'显示曲线：Position'}));
 expect(row.querySelector('.studio-timeline-curve-legend')).toBeNull();
 expect(container.querySelectorAll('.studio-graph-curve')).toHaveLength(1);
 expect(document).toEqual(before);expect(commit).not.toHaveBeenCalled();
});
it('holds a curve drag through early capture loss and a reply before document publication',async()=>{
 const {props,container,rerender}=setup();let finish!:()=>void;
 const commit=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 rerender(<ValueGraphEditor {...props} commit={commit}/>);
 const key=container.querySelector('[data-graph-key]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(key,{button:0,clientX:144,clientY:198});fireEvent.pointerMove(svg,{clientX:159,clientY:183});
 fireEvent.lostPointerCapture(svg);fireEvent.pointerUp(window,{clientX:174,clientY:168});fireEvent.pointerUp(window,{clientX:190,clientY:150});
 expect(commit).toHaveBeenCalledOnce();
 const {operations,next}=applyCommit(commit,props.document);
 await act(async()=>finish());fireEvent.blur(window);fireEvent.keyDown(window,{key:'Escape'});
 expect(container.querySelector('[aria-busy=true]')).not.toBeNull();expect(props.preview).toHaveBeenLastCalledWith(operations);
 rerender(<ValueGraphEditor {...props} commit={commit} document={structuredClone(props.document)}/>);
 expect(props.preview).toHaveBeenLastCalledWith(operations);
 rerender(<ValueGraphEditor {...props} commit={commit} document={next}/>);
 expect(container.querySelector('[aria-busy=true]')).toBeNull();expect(props.preview).toHaveBeenLastCalledWith(undefined);
});
it('commits one time/value transaction from release coordinates and cancels a later draft with Escape',async()=>{
 const {props,container,rerender}=setup(),key=container.querySelector('[data-graph-key]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(key,{button:0,clientX:144,clientY:198});fireEvent.pointerMove(svg,{clientX:159,clientY:183});fireEvent.pointerUp(svg,{clientX:174,clientY:168});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,props.document),updated=next.instances[next.rootInstanceId].tracks.x.keyframes[0];
 expect(updated.time).toBeCloseTo(1+30/props.view.pixelsPerSecond);expect(updated.value).toBeGreaterThan(0);
 rerender(<ValueGraphEditor {...props} document={next}/>);
 await waitFor(()=>expect(container.querySelector('[aria-busy=true]')).toBeNull());
 fireEvent.pointerDown(key,{button:0,clientX:144,clientY:198});fireEvent.pointerMove(svg,{clientX:154,clientY:178});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(svg,{clientX:154,clientY:178});
 expect(props.commit).toHaveBeenCalledOnce();expect(props.preview).toHaveBeenLastCalledWith(undefined);
});
it('edits only the outgoing easing with a handle and respects a locked editor',async()=>{
 const {props,container,rerender}=setup(),handle=container.querySelector('[data-graph-handle="1"]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(handle,{button:0,clientX:177,clientY:100});fireEvent.pointerMove(svg,{clientX:184,clientY:110});fireEvent.pointerUp(svg,{clientX:184,clientY:110});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,props.document);
 expect(next.instances[next.rootInstanceId].tracks.x.keyframes[1]).toEqual(props.document.instances[props.document.rootInstanceId].tracks.x.keyframes[1]);
 expect(next.instances[next.rootInstanceId].tracks.x.keyframes[0].easing).toMatchObject({type:'cubic-bezier'});
 rerender(<ValueGraphEditor {...props} locked/>);fireEvent.pointerDown(handle,{button:0,clientX:177,clientY:100});fireEvent.pointerUp(svg,{clientX:184,clientY:110});expect(props.commit).toHaveBeenCalledOnce();
});
it.each(NAMED_EASINGS.filter(name=>name!=='step-start'&&name!=='step-end'))('shows handles for %s without changing the authored easing',easing=>{
 const {props,container,rerender}=setup(),document=structuredClone(props.document);
 document.instances[document.rootInstanceId].tracks.x.keyframes[0].easing=easing;document.revision++;
 const saved=JSON.stringify(document);rerender(<ValueGraphEditor {...props} document={document}/>);
 expect(container.querySelectorAll('[data-graph-handle]')).toHaveLength(2);
 fireEvent.pointerDown(container.querySelector('[data-graph-handle]')!,{button:0,clientX:180,clientY:100});fireEvent.pointerUp(container.querySelector('.studio-graph-plot svg')!,{clientX:180,clientY:100});
 expect(props.commit).not.toHaveBeenCalled();expect(JSON.stringify(document)).toBe(saved);
});
it.each([1,2] as const)('shows both sides of an interior key and edits the correct source for handle %s',async control=>{
 const {props,container}=setup(),keys=props.document.instances[props.document.rootInstanceId].tracks.x.keyframes,svg=container.querySelector('.studio-graph-plot svg')!;
 const key=container.querySelector(`[data-graph-key="${keys[1].id}"]`)!;
 fireEvent.pointerDown(key,{button:0,clientX:244,clientY:35});fireEvent.pointerUp(svg,{clientX:244,clientY:35});
 const handles=container.querySelectorAll('[data-graph-handle]');expect(handles).toHaveLength(2);
 for(const handle of handles)expect(handle.getAttribute('data-graph-handle-key')).toBe(keys[1].id);
 const handle=container.querySelector(`[data-graph-handle="${control}"]`)!;
 fireEvent.pointerDown(handle,{button:0,clientX:230,clientY:50});fireEvent.pointerUp(svg,{clientX:250,clientY:70});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {operations,next}=applyCommit(props.commit,props.document);
 const source=control===1?1:0;expect(operations[0]).toMatchObject({type:'keyframe/edit',keyframeId:keys[source].id});
 const edited=next.instances[next.rootInstanceId].tracks.x.keyframes;
 for(let index=0;index<keys.length;index++){expect(edited[index].time).toBe(keys[index].time);expect(edited[index].value).toBe(keys[index].value);if(index!==source)expect(edited[index]).toEqual(keys[index]);}
});
it('follows parameter-panel selections after a key has been selected inside the graph',()=>{
 const {props,container,rerender}=setup(),keys=props.document.instances[props.document.rootInstanceId].tracks.x.keyframes,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(container.querySelector('[data-graph-key]')!,{button:0,clientX:144,clientY:180});fireEvent.pointerUp(svg,{clientX:144,clientY:180});
 const reference={instanceId:props.document.rootInstanceId,parameter:'x',keyframeId:keys[2].id};rerender(<ValueGraphEditor {...props} selectedKeys={[reference]}/>);
 expect(container.querySelectorAll('[data-graph-handle]')).toHaveLength(1);expect(container.querySelector('[data-graph-handle]')?.getAttribute('data-graph-handle-key')).toBe(keys[2].id);
});
it('keeps a collapsed control clear of its key and starts dragging from its authored position',async()=>{
 const {props,container,rerender}=setup(),document=structuredClone(props.document),keys=document.instances[document.rootInstanceId].tracks.x.keyframes;
 keys[0].easing='ease-out';document.revision++;rerender(<ValueGraphEditor {...props} document={document}/>);
 const handle=container.querySelector('[data-graph-handle="1"]')!,dot=handle.querySelector('.studio-graph-handle-dot')!,key=container.querySelector('[data-graph-key]')!;
 const cx=Number(dot.getAttribute('cx')),cy=Number(dot.getAttribute('cy'));
 expect(Math.hypot(cx-Number(key.getAttribute('x'))-4,cy-Number(key.getAttribute('y'))-4)).toBeCloseTo(18);
 expect(handle.querySelector('.studio-graph-handle-hit')?.getAttribute('r')).toBe('10');
 fireEvent.pointerDown(handle,{button:0,clientX:cx,clientY:cy});fireEvent.pointerUp(container.querySelector('.studio-graph-plot svg')!,{clientX:cx+20,clientY:cy});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const [operations]=props.commit.mock.calls[0] as unknown as [{easing:ReturnType<typeof cubicBezier>}[],number];expect(operations[0].easing.x1).toBeCloseTo(20/props.view.pixelsPerSecond);expect(operations[0].easing).toMatchObject({y1:0,x2:.58,y2:1});
});
it('locks handle direction with Shift and cancels its preview with Escape',async()=>{
 const {props,container}=setup(),handle=container.querySelector('[data-graph-handle="1"]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(handle,{button:0,clientX:180,clientY:150});fireEvent.pointerMove(svg,{clientX:200,clientY:110,shiftKey:true});
 const operations=props.preview.mock.calls.at(-1)![0] as {easing:ReturnType<typeof cubicBezier>}[];expect(operations[0].easing.x1).toBeCloseTo(operations[0].easing.y1);
 fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(svg,{clientX:200,clientY:110,shiftKey:true});expect(props.commit).not.toHaveBeenCalled();expect(props.preview).toHaveBeenLastCalledWith(undefined);
});
it('exposes flat segment handles without changing values or inventing a bump',async()=>{
 const {props,container,rerender}=setup(),document=structuredClone(props.document);for(const key of document.instances[document.rootInstanceId].tracks.x.keyframes)key.value=7;document.revision++;
 rerender(<ValueGraphEditor {...props} document={document}/>);expect(screen.getByText('相邻关键帧数值相同，曲线保持水平')).toBeTruthy();
 const handle=container.querySelector('[data-graph-handle="1"]')!,dot=handle.querySelector('.studio-graph-handle-dot')!,cx=Number(dot.getAttribute('cx')),cy=Number(dot.getAttribute('cy'));
 fireEvent.pointerDown(handle,{button:0,clientX:cx,clientY:cy});fireEvent.pointerUp(container.querySelector('.studio-graph-plot svg')!,{clientX:cx+20,clientY:cy-30});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());const {next}=applyCommit(props.commit,document);
 const curve=valueGraph.valueCurves(next,schema).find(curve=>curve.label==='X')!;for(const time of [1,1.2,1.8,2.5])expect(valueGraph.graphValue(curve,time)).toBe(7);
});
it('converts a fitted named curve only when a handle is edited',async()=>{
 const {props,container,rerender}=setup(),document=structuredClone(props.document);document.instances[document.rootInstanceId].tracks.x.keyframes[0].easing='sine-in-out';document.revision++;
 rerender(<ValueGraphEditor {...props} document={document}/>);expect(screen.getByText('拖动控制柄将转为贝塞尔缓动')).toBeTruthy();expect(container.querySelector('[data-graph-handle][data-approximate]')).toBeTruthy();
 fireEvent.keyDown(container.querySelector('[data-graph-handle="1"]')!,{key:'ArrowRight',altKey:true});await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const [operations]=props.commit.mock.calls[0] as unknown as [{easing:ReturnType<typeof cubicBezier>}[],number];expect(operations[0].easing.x1).toBeCloseTo(valueGraph.graphBezier('sine-in-out').x1+.002);
});
it.each(['step-start','step-end'] as const)('offers explicit conversion for %s',async easing=>{
 const {props,container,rerender}=setup(),document=structuredClone(props.document);document.instances[document.rootInstanceId].tracks.x.keyframes[0].easing=easing;document.revision++;
 rerender(<ValueGraphEditor {...props} document={document}/>);expect(container.querySelector('[data-graph-handle]')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'转为贝塞尔'}));await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,document);rerender(<ValueGraphEditor {...props} document={next}/>);
 expect(container.querySelectorAll('[data-graph-handle]')).toHaveLength(2);
});
it('edits a reverse occurrence handle on its source segment and respects project arrow directions',async()=>{
 const {props,container,rerender}=setup(),source=structuredClone(props.document);source.instances[source.rootInstanceId].tracks.x.keyframes[1].easing=cubicBezier(.3,.1,.7,.9);
 const document=editCompositionTimeRemap(source,schema,{instanceId:source.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:4,value:4},{time:8,value:0}]},expectedRevision:source.revision});document.settings.duration=8;
 rerender(<ValueGraphEditor {...props} document={document} view={createTimelineState({duration:8,fps:30,width:656,pixelsPerSecond:80})}/>);const key=screen.getByRole('button',{name:'X：6 秒，值 100'}),svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(key,{button:0,clientX:644,clientY:35});fireEvent.pointerUp(svg,{clientX:644,clientY:35});expect(container.querySelectorAll('[data-graph-handle]')).toHaveLength(2);
 const handle=container.querySelector('[data-graph-handle="1"]')!;fireEvent.keyDown(handle,{key:'ArrowRight'});await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const keys=document.instances[document.rootInstanceId].tracks.x.keyframes,[operations]=props.commit.mock.calls[0] as unknown as [{keyframeId:string;easing:ReturnType<typeof cubicBezier>}[],number];expect(operations[0].keyframeId).toBe(keys[1].id);expect(operations[0].easing.x1).toBeCloseTo(.28);
});
it('explains why nonlinear clock projections use source presets instead of cubic tangents',()=>{
 const {props,container,rerender}=setup(),document=editCompositionTimeRemap(props.document,schema,{instanceId:props.document.rootInstanceId,remap:{keyframes:[{time:0,value:0,easing:'ease-in'},{time:4,value:4}]},expectedRevision:props.document.revision});
 rerender(<ValueGraphEditor {...props} document={document}/>);expect(container.querySelector('[data-graph-handle]')).toBeNull();expect(screen.getByText('非线性时间映射：点击曲线段调整原始缓动')).toBeTruthy();
});
it('keeps exact time-map slices until explicit conversion and leaves the sibling slice intact',async()=>{
 const {props,container,rerender}=setup(),id=props.document.rootInstanceId;
 let document=editCompositionTimeRemap(props.document,schema,{instanceId:id,remap:{keyframes:[{id:'start',time:0,value:0,easing:'ease-in'},{id:'end',time:4,value:4}]},expectedRevision:props.document.revision});
 document=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[{type:'time-remap/retime',instanceId:id,operation:'add',time:1}]});
 const before=JSON.stringify(document),keys=document.instances[id].timeRemap!.keyframes;
 rerender(<ValueGraphEditor {...props} document={document} focus={{instanceId:id,channel:'time-remap',keyframeId:'start',occurrenceTime:0}}/>);
 expect(container.querySelector('[data-graph-handle]')).toBeNull();expect(screen.getByText('精确裁切曲线：可转为贝塞尔后调节手柄')).toBeTruthy();expect(JSON.stringify(document)).toBe(before);
 fireEvent.click(screen.getByRole('button',{name:'转为贝塞尔'}));await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,document),edited=next.instances[id].timeRemap!.keyframes;
 expect(edited[0].curveSlice).toBeUndefined();expect(edited[1]).toEqual(keys[1]);for(let index=0;index<keys.length;index++){expect(edited[index].time).toBe(keys[index].time);expect(edited[index].value).toBe(keys[index].value);}
});
it('clicking a segment opens presets for that segment, while right-clicking a key opens key operations',async()=>{
 const {props,container,rerender}=setup(),hit=container.querySelector('.studio-graph-hit')!;
 fireEvent.click(hit,{clientX:44+2.5*props.view.pixelsPerSecond,clientY:100});
 fireEvent.click(await screen.findByRole('button',{name:'缓入'}));
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,props.document),keys=next.instances[next.rootInstanceId].tracks.x.keyframes;
 expect(keys[1].easing).toBe('ease-in');expect(keys[2].easing).toBe('linear');
 rerender(<ValueGraphEditor {...props} document={next}/>);
 await waitFor(()=>expect(container.querySelector('[aria-busy=true]')).toBeNull());
 fireEvent.contextMenu(container.querySelector('[data-graph-key]')!,{clientX:100,clientY:100});
 expect(await screen.findByRole('menuitem',{name:'删除选中关键帧'})).toBeTruthy();expect(screen.queryByRole('menuitem',{name:'缓入'})).toBeNull();
});

it('keeps the preset sidebar on the source key through revisions and uses the latest document for repeated choices',async()=>{
 const {props,container,rerender}=setup();fireEvent.click(container.querySelector('.studio-graph-hit')!,{clientX:44+2.5*props.view.pixelsPerSecond,clientY:100});
 const panel=await screen.findByRole('complementary',{name:'曲线预设'});expect(container.querySelector('.studio-graph-editor')!.contains(panel)).toBe(true);expect(screen.queryByRole('menu')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'缓入'}));await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,props.document);rerender(<ValueGraphEditor {...props} document={next}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'缓入'}).getAttribute('aria-pressed')).toBe('true'));expect(screen.getByRole('complementary',{name:'曲线预设'})).toBe(panel);
 fireEvent.click(screen.getByRole('button',{name:'缓出'}));await waitFor(()=>expect(props.commit).toHaveBeenCalledTimes(2));
 const {operations:second,revision:secondRevision,next:afterSecond}=applyCommit(props.commit,next,1);
 expect(secondRevision).toBe(next.revision);expect(second).toEqual([{type:'keyframe/edit',instanceId:next.rootInstanceId,parameter:'x',keyframeId:next.instances[next.rootInstanceId].tracks.x.keyframes[1].id,easing:'ease-out'}]);
 rerender(<ValueGraphEditor {...props} document={afterSecond}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'整条曲线'}).hasAttribute('disabled')).toBe(false));fireEvent.click(screen.getByRole('button',{name:'整条曲线'}));fireEvent.click(screen.getByRole('button',{name:'平滑'}));await waitFor(()=>expect(props.commit).toHaveBeenCalledTimes(3));
 expect((props.commit.mock.calls[2] as unknown as [unknown[],number])[0]).toHaveLength(2);
 fireEvent.click(screen.getByRole('button',{name:'关闭曲线预设'}));expect(screen.queryByRole('complementary',{name:'曲线预设'})).toBeNull();
});

it('closes presets for locking, project changes, and removal of the targeted source key',async()=>{
 const {props,container,rerender}=setup();const open=()=>fireEvent.click(container.querySelector('.studio-graph-hit')!,{clientX:44+1.5*props.view.pixelsPerSecond,clientY:100});open();
 expect(await screen.findByRole('complementary',{name:'曲线预设'})).toBeTruthy();rerender(<ValueGraphEditor {...props} locked/>);expect(screen.queryByRole('complementary',{name:'曲线预设'})).toBeNull();
 rerender(<ValueGraphEditor {...props}/>);expect(screen.queryByRole('complementary',{name:'曲线预设'})).toBeNull();open();
 const removed=structuredClone(props.document);removed.revision++;removed.instances[removed.rootInstanceId].tracks.x.keyframes.shift();rerender(<ValueGraphEditor {...props} document={removed}/>);expect(screen.queryByRole('complementary',{name:'曲线预设'})).toBeNull();
 rerender(<ValueGraphEditor {...props}/>);open();rerender(<ValueGraphEditor {...props} contextKey="another-project"/>);expect(screen.queryByRole('complementary',{name:'曲线预设'})).toBeNull();
});

it.each([
 {name:'reverse',remap:[{time:0,value:0},{time:4,value:4},{time:8,value:0}],at:5.5,key:1},
 {name:'repeated source occurrence',remap:[{time:0,value:0},{time:4,value:4},{time:8,value:0}],at:6.5,key:0},
 {name:'held content clock',remap:[{time:0,value:0},{time:2,value:1.5},{time:4,value:1.5},{time:8,value:4}],at:3,key:0},
])('uses the actual source clock for $name presets',async({remap,at,key})=>{
 let document=createCompositionDocument(schema);document.settings.duration=8;document=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:remap},expectedRevision:document.revision});
 const openLocal=vi.fn(),props=makeProps(document,schema,{contextKey:'mapped-presets',openLocal});
 const {container,rerender}=renderWithStudio(<ValueGraphEditor {...props}/>);fireEvent.click(container.querySelector('[aria-label="曲线：X"]')!,{clientX:44+at*100,clientY:100});
 expect(await screen.findByRole('complementary',{name:'曲线预设'})).toBeTruthy();expect(openLocal).not.toHaveBeenCalled();expect(screen.getByText(/工程时间 ·/)).toBeTruthy();expect(screen.queryByRole('button',{name:'局部时间'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'缓入'}));
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {operations,next}=applyCommit(props.commit,document);
 expect((operations[0] as {keyframeId:string}).keyframeId).toBe(document.instances[document.rootInstanceId].tracks.x.keyframes[key].id);
 rerender(<ValueGraphEditor {...props} document={next}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'整条曲线'}).hasAttribute('disabled')).toBe(false));fireEvent.click(screen.getByRole('button',{name:'整条曲线'}));fireEvent.click(screen.getByRole('button',{name:'线性'}));await waitFor(()=>expect(props.commit).toHaveBeenCalledTimes(2));expect((props.commit.mock.calls[1] as unknown as [unknown[],number])[0]).toHaveLength(2);
});

it('shows disabled presets when there is no editable segment',async()=>{
 const {props,container,rerender}=setup(),document=structuredClone(props.document);document.instances[document.rootInstanceId].tracks.x.keyframes.splice(1);document.revision++;
 rerender(<ValueGraphEditor {...props} document={document}/>);fireEvent.click(container.querySelector('.studio-graph-hit')!,{clientX:144,clientY:100});
 expect(await screen.findByText('当前范围没有可编辑的曲线段。')).toBeTruthy();expect(screen.getByRole('button',{name:'缓入'}).hasAttribute('disabled')).toBe(true);fireEvent.click(screen.getByRole('button',{name:'整条曲线'}));expect(screen.getByRole('button',{name:'缓入'}).hasAttribute('disabled')).toBe(true);expect(props.commit).not.toHaveBeenCalled();
});

it('focuses a requested time-remap point on the main project ruler and exposes its interval speed',async()=>{
 const {props,container,rerender}=setup();const document=editCompositionTimeRemap(props.document,schema,{instanceId:props.document.rootInstanceId,remap:{keyframes:[{id:'speed-a',time:0,value:0},{id:'speed-b',time:2,value:4}]},expectedRevision:props.document.revision});
 rerender(<ValueGraphEditor {...props} document={document} focus={{instanceId:document.rootInstanceId,channel:'time-remap',keyframeId:'speed-b',occurrenceTime:2}}/>);
 await waitFor(()=>expect(props.seek).toHaveBeenLastCalledWith(2));expect(props.select).toHaveBeenLastCalledWith({instanceId:document.rootInstanceId,channel:'time-remap',keyframeId:'speed-b'});
 expect(container.querySelectorAll('[data-graph-channel="parameter"]')).toHaveLength(1);
 expect(screen.getByRole('button',{name:'速度曲线'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(container.querySelector('[aria-label="曲线：时间重映射"]')!,{clientX:44+props.view.pixelsPerSecond,clientY:100});
 const speed=await screen.findByRole('spinbutton',{name:'区间平均速度'});expect((speed as HTMLInputElement).value).toBe('200');
 fireEvent.focus(speed);fireEvent.change(speed,{target:{value:'50'}});fireEvent.blur(speed);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());expect((props.commit.mock.calls[0] as unknown as [unknown[],number])[0]).toEqual([{type:'time-remap/retime',instanceId:document.rootInstanceId,operation:'speed',keyframeId:'speed-a',percent:50}]);
 expect(screen.queryByText('局部时间')).toBeNull();
});

it('drags from a chosen point inside a held occurrence without adding the interval offset twice',async()=>{
 const {props,container,rerender}=setup();const document=editCompositionTimeRemap(props.document,schema,{instanceId:props.document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:1,value:2},{time:3,value:2},{time:4,value:4}]},expectedRevision:props.document.revision});
 rerender(<ValueGraphEditor {...props} document={document}/>);const keyId=document.instances[document.rootInstanceId].tracks.x.keyframes[1].id,held=container.querySelector(`[data-graph-held-key="${keyId}"]`)!,svg=container.querySelector('.studio-graph-plot svg')!;
 expect(held).toBeTruthy();fireEvent.pointerDown(held,{button:0,clientX:44+2.5*props.view.pixelsPerSecond,clientY:100});fireEvent.pointerUp(svg,{clientX:44+3.25*props.view.pixelsPerSecond,clientY:100,shiftKey:true});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());const {operations,next}=applyCommit(props.commit,document);
 expect(operations[0]).toMatchObject({operation:'move',delta:.75,keys:[{keyframeId:keyId,occurrenceTime:2.5}]});expect(next.instances[next.rootInstanceId].tracks.x.keyframes.find(key=>key.id===keyId)!.time).toBeCloseTo(2.5);
});
it('clears an uncommitted retime preview when a speed point crosses its neighbor',()=>{
 let document=createCompositionDocument(schema);const id=document.rootInstanceId;
 document=editCompositionTimeRemap(document,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{id:'a',time:0,value:0},{id:'b',time:1,value:1},{id:'c',time:2,value:2},{id:'d',time:4,value:4}]}});
 const props=makeProps(document,schema,{contextKey:'invalid-retime-drag',focus:{instanceId:id,channel:'time-remap',keyframeId:'b',occurrenceTime:1}}),{preview,commit}=props;
 const {container}=renderWithStudio(<ValueGraphEditor {...props}/>);
 const key=container.querySelector('[data-graph-key="b"]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(key,{button:0,clientX:144,clientY:150});fireEvent.pointerMove(svg,{clientX:159,clientY:150,shiftKey:true});
 expect(preview.mock.calls.at(-1)?.[0]).toBeTruthy();
 fireEvent.pointerMove(svg,{clientX:-300,clientY:150,shiftKey:true});fireEvent.pointerUp(svg,{clientX:-300,clientY:150,shiftKey:true});
 expect(preview).toHaveBeenLastCalledWith(undefined);expect(commit).not.toHaveBeenCalled();expect(screen.getByRole('alert')).toBeTruthy();
});

it('defers hidden graph preparation and reuses prepared curves during seeking',()=>{
 const prepare=vi.spyOn(valueGraph,'valueCurves');
 const {props,rerender}=setup(false,false);
 rerender(<ValueGraphEditor {...props} active={false}/>);
 rerender(<ValueGraphEditor {...props} active={false} time={2} hiddenInstances={[]}/>);
 expect(prepare).not.toHaveBeenCalled();
 rerender(<ValueGraphEditor {...props} active activation={{}} hiddenInstances={[]}/>);
 expect(prepare).toHaveBeenCalledTimes(1);
 expect(screen.getByRole('checkbox',{name:'显示曲线：X'})).toBeTruthy();
 rerender(<ValueGraphEditor {...props} active time={3} hiddenInstances={[]}/>);
 expect(prepare).toHaveBeenCalledTimes(1);
});

it.each([false,true])('snaps graph key time to the playhead on release, with Alt=%s',async altKey=>{
 const {props,container,rerender}=setup();rerender(<ValueGraphEditor {...props} time={1.5}/>);
 const key=container.querySelector('[data-graph-key]')!,svg=container.querySelector('svg[role="img"]')!;
 fireEvent.pointerDown(key,{button:0,clientX:144,clientY:180});fireEvent.pointerUp(svg,{clientX:222,clientY:180,altKey});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({delta:expect.closeTo(altKey?78/164:.5)})],0));
});

it('pastes copied keys at the clicked curve-background time',async()=>{
 const {props,container}=setup(),id=props.document.rootInstanceId,key=props.document.instances[id].tracks.x.keyframes[0];
 keyframeClipboard.copy(props.document,props.schema,[{instanceId:id,parameter:'x',keyframeId:key.id}]);
 fireEvent.contextMenu(container.querySelector('svg[role="img"]')!,{clientX:618,clientY:60});
 fireEvent.click(await screen.findByRole('menuitem',{name:'在此处粘贴关键帧'}));
 await waitFor(()=>expect(props.commit).toHaveBeenCalledWith([expect.objectContaining({operation:'paste',time:3.5,keyframes:[expect.objectContaining({parameter:'x',value:0})]})],0));
});

it('switches views without editing or moving the playhead, and drags only the rate handle',async()=>{
 const {props,container}=setup(),before=structuredClone(props.document);
 const key=container.querySelector('[data-graph-key]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.keyDown(key,{key:'Enter'});
 const keyX=key.getAttribute('x'),keyId=key.getAttribute('data-graph-key');
 props.seek.mockClear(); props.select.mockClear();
 fireEvent.click(screen.getByRole('button',{name:'变化率'}));
 expect(container.querySelector('[data-graph-mode="rate"]')).toBeTruthy();
 expect(key.getAttribute('x')).toBe(keyX);
 expect(container.querySelector('[data-graph-handle]')?.getAttribute('data-graph-handle-key')).toBe(keyId);
 expect(props.commit).not.toHaveBeenCalled();expect(props.operation).not.toHaveBeenCalled();expect(props.seek).not.toHaveBeenCalled();expect(props.select).not.toHaveBeenCalled();
 const handle=container.querySelector('[data-graph-handle="1"]')!;
 fireEvent.pointerDown(handle,{button:0,clientX:165,clientY:90});fireEvent.pointerUp(svg,{clientX:190,clientY:65});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {next}=applyCommit(props.commit,props.document),keys=next.instances[next.rootInstanceId].tracks.x.keyframes;
 expect(keys[0].easing).toMatchObject({type:'cubic-bezier',x1:1/3,x2:2/3});
 expect((keys[0].easing as {y1:number}).y1).toBeGreaterThan(1/3);
 expect(keys.map(k=>[k.time,k.value])).toEqual([[1,0],[2,100],[3,50]]);
 expect(props.document).toEqual(before);
});

it('shares one mode control and retains each checked curve’s view when focusing another',()=>{
 const {props,container,rerender}=setup();const id=props.document.rootInstanceId;
 fireEvent.click(screen.getByRole('button',{name:'变化率'}));
 const document=editCompositionTimeRemap(props.document,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{id:'a',time:0,value:0},{id:'b',time:4,value:4}]}});
 rerender(<ValueGraphEditor {...props} document={document} focus={{instanceId:id,channel:'time-remap',keyframeId:'a'}}/>);
 expect(container.querySelectorAll('[data-graph-mode="rate"]')).toHaveLength(2);
 fireEvent.click(screen.getByRole('button',{name:'时间映射'}));
 expect(container.querySelector('[data-graph-channel="time-remap"]')?.getAttribute('data-graph-mode')).toBe('value');
 fireEvent.keyDown(container.querySelector('[data-graph-channel="parameter"] [data-graph-key]')!,{key:'Enter'});
 expect(screen.getByRole('button',{name:'变化率'}).getAttribute('aria-pressed')).toBe('true');
 expect(screen.queryByRole('button',{name:'时间映射'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'数值'}));
 expect(container.querySelectorAll('[data-graph-mode="value"]')).toHaveLength(2);
 expect(props.commit).not.toHaveBeenCalled();expect(props.preview).not.toHaveBeenCalled();
});

it('changes a speed segment through the native retime operation when dragging its rate graph',async()=>{
 const doc=createCompositionDocument(schema),id=doc.rootInstanceId;
 const document=editCompositionTimeRemap(doc,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{id:'a',time:0,value:0},{id:'b',time:4,value:4}]}});
 const props=makeProps(document,schema,{focus:{instanceId:id,channel:'time-remap',keyframeId:'a'}});
 const {container}=renderWithStudio(<ValueGraphEditor {...props}/>);
 const hit=container.querySelector('[data-graph-channel="time-remap"] .studio-graph-hit')!;
 fireEvent.pointerDown(hit,{button:0,clientX:144,clientY:80});fireEvent.pointerMove(hit,{clientX:144,clientY:40});fireEvent.pointerUp(hit,{clientX:144,clientY:40});
 await waitFor(()=>expect(props.commit).toHaveBeenCalledOnce());
 const {operations,next}=applyCommit(props.commit,document);
 expect(operations[0]).toMatchObject({type:'time-remap/retime',operation:'speed',keyframeId:'a'});
 const points=next.instances[id].timeRemap!.keyframes;
 expect(points[1].value).toBe(4);expect(points[1].time).toBeLessThan(4);
});

it('retains signed units and a separate vertical viewport per graph unit',()=>{
 const {props,container,rerender}=setup();
 fireEvent.click(screen.getByRole('button',{name:'放大纵轴'}));
 const old=valueAxisRange(container);
 fireEvent.click(screen.getByRole('button',{name:'变化率'}));
 expect(container.querySelector('[data-graph-unit="1/s"]')).toBeTruthy();
 expect(valueAxisRange(container).min).toBeLessThan(0);
 fireEvent.click(screen.getByRole('button',{name:'数值'}));
 expect(valueAxisRange(container)).toEqual(old);
 const document=editCompositionTimeRemap(props.document,schema,{instanceId:props.document.rootInstanceId,expectedRevision:0,remap:{keyframes:[{id:'a',time:0,value:4},{id:'b',time:4,value:0}]}});
 rerender(<ValueGraphEditor {...props} document={document} focus={{instanceId:document.rootInstanceId,channel:'time-remap'}}/>);
 expect(container.querySelectorAll('[data-graph-unit]')).toHaveLength(2);
 expect(container.querySelector('[data-graph-unit="%"]')).toBeTruthy();
 expect(container.querySelector('[data-graph-channel="time-remap"] [data-graph-key]')?.getAttribute('aria-label')).toContain('-100');
 fireEvent.click(screen.getByRole('button',{name:'时间映射'}));
 expect(container.querySelector('[data-graph-unit="s"]')).toBeTruthy();
 expect(props.commit).not.toHaveBeenCalled();
});

it('samples a checked rate graph only once across playhead updates and allows cancel',()=>{
 const props=makeProps(),preparedCurves=valueGraph.valueCurves(props.document,schema);
 const rates=vi.spyOn(preparedCurves[0],'rates');
 const {container,rerender}=renderWithStudio(<ValueGraphEditor {...props} preparedCurves={preparedCurves}/>);
 fireEvent.click(screen.getByRole('button',{name:'变化率'}));
 rerender(<ValueGraphEditor {...props} preparedCurves={preparedCurves} time={1.125}/>);
 rerender(<ValueGraphEditor {...props} preparedCurves={preparedCurves} time={2.281}/>);
 expect(rates).toHaveBeenCalledTimes(1);
 const handle=container.querySelector('[data-graph-handle="1"]')!,svg=container.querySelector('.studio-graph-plot svg')!;
 fireEvent.pointerDown(handle,{button:0,clientX:160,clientY:100});fireEvent.pointerMove(svg,{clientX:160,clientY:80});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(svg,{clientX:160,clientY:50});
 expect(props.preview).toHaveBeenLastCalledWith(undefined);expect(props.commit).not.toHaveBeenCalled();
});

it('moves selected numeric points together and leaves unselected keys alone',()=>{
 const doc=createCompositionDocument(schema),id=doc.rootInstanceId,keys=doc.instances[id].tracks.x.keyframes;
 const selectedKeys=keys.slice(0,2).map(k=>({instanceId:id,parameter:'x',keyframeId:k.id}));
 const props=makeProps(doc,schema,{selectedKeys});
 const {container}=renderWithStudio(<ValueGraphEditor {...props}/>);
 const svg=container.querySelector('.studio-graph-plot svg')!,point=container.querySelector('[data-graph-key]')!;
 fireEvent.pointerDown(point,{button:0,clientX:144,clientY:155});
 fireEvent.pointerMove(svg,{clientX:185,clientY:135,altKey:true});
 fireEvent.pointerUp(svg,{clientX:185,clientY:135,altKey:true});
 expect(props.select).not.toHaveBeenCalled();
 expect(props.commit).toHaveBeenCalledOnce();
 const {operations,next}=applyCommit(props.commit,doc);
 expect(operations).toHaveLength(1);
 const changed=next.instances[id].tracks.x.keyframes;
 expect(changed[0].time).toBeCloseTo(1.25);
 expect(changed[1].time).toBeCloseTo(2.25);
 expect(Number(changed[0].value)).toBeGreaterThan(0);
 expect(Number(changed[1].value)-Number(changed[0].value)).toBeCloseTo(100);
 expect(changed[2]).toEqual(keys[2]);
});
