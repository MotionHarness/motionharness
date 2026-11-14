// @vitest-environment jsdom
import {createRef} from 'react';
import {act,cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument,evaluateInstanceNumber} from '@motionharness/core/composition';
import {evaluateEasing} from '@motionharness/sdk/easing';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {Studio,type StudioHandle} from '../src/studio/CompositionStudio.js';
import {createProjectSession,type ProjectState,type ProjectSession} from '../src/studio/project-session.js';
import {createOperationTransport} from '../src/studio/transport.js';
import {keyframeClipboard} from '../src/studio/keyframe-clipboard.js';
import { directRuntime } from './fixtures/work-runtime.js';
const projects:ProjectSession[]=[];
function fixture(){
 const Child=defineComponent({id:'animated-child',parameters:{x:field.number({label:'位置',default:0,min:0,max:500,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100},{time:2,value:200}]}}),y:field.number({label:'垂直位置',default:0,animatable:true,defaultAnimation:{keyframes:[{time:.5,value:10},{time:1.5,value:20}]}})},component:({x})=><div>{x}</div>});
 const Root=defineComponent({id:'keyframe-root',parameters:{child:field.component({label:'动画图层',component:Child})},component:()=>null});
 const composition=defineComposition({id:'关键帧验收',component:Root,width:320,height:180,duration:5,fps:30}),schema=discoverComposition(composition);
 let state:ProjectState={document:createCompositionDocument(schema),schema,buildId:'keyframes',generation:'1',styles:[],sourceAssets:[],assets:[],history:{revision:0,cursor:null,entries:[]},sourceCurrent:true};
 const project=createProjectSession({id:'keyframes',pollInterval:10000,content:{loadBuild:async()=>({runtime:directRuntime(composition),activate(){},dispose(){}}),assetUrl:r=>r.$asset,downloadProject:async()=>new Blob(),exportArtifactUrl:id=>id},transport:createOperationTransport(async<T,>(path:string,body?:unknown)=>{
  if(path.startsWith('state'))return state as T;
  if(path==='studio/report')return {command:null} as T;
  if(path==='batch'){state={...state,document:applyCompositionBatch(state.document,schema,body as Parameters<typeof applyCompositionBatch>[2])};return state as T;}
  return {} as T;
 })});projects.push(project);
 const id=Object.keys(state.document.instances).find(id=>id!==state.document.rootInstanceId)!,key=state.document.instances[id].tracks.x.keyframes[1];
 return {project,id,key,read:()=>state};
}
beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId=1;});
 for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])Object.defineProperty(HTMLElement.prototype,name,{configurable:true,value:vi.fn(()=>false)});
 Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve(),load:async()=>[],check:()=>true,add(){},delete(){}}});
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
});
afterEach(()=>{cleanup();projects.splice(0).forEach(p=>p.dispose());keyframeClipboard.clear();vi.restoreAllMocks();vi.unstubAllGlobals();for(const name of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])delete (HTMLElement.prototype as any)[name];});
async function setup(){
 const f=fixture(),ref=createRef<StudioHandle>(),view=render(<Studio ref={ref} project={f.project}/>);await waitFor(()=>expect(ref.current).not.toBeNull());
 // Property interactions own their tab; the workspace may open on revision notes.
 fireEvent.click(within(view.container).getByRole('button',{name:'属性 PROP'}));
 const select=()=>act(()=>ref.current!.dispatch({type:'select',keyframes:{keys:[{instanceId:f.id,parameter:'x',keyframeId:f.key.id}]}}));
 select();return {...f,ref,select,...view,ui:within(view.container)};
}
it('keeps selection through property and key-navigation interactions but clears it on scrubbing and unrelated clicks',async()=>{
 const f=await setup();expect(f.ref.current!.getContext().selection.keys).toHaveLength(1);
 fireEvent.pointerDown(f.ui.getByRole('slider',{name:'位置滑条'}),{button:0});expect(f.ref.current!.getContext().selection.keys).toHaveLength(1);
 fireEvent.click(f.ui.getByRole('button',{name:'下一个位置关键帧'}));expect(f.ref.current!.getContext().playback.time).toBe(1);expect(f.ref.current!.getContext().selection.keys).toHaveLength(1);
 fireEvent.pointerDown(f.ui.getByRole('slider',{name:'Timeline position'}),{button:0});expect(f.ref.current!.getContext().selection.keys).toHaveLength(0);
 f.select();fireEvent.pointerDown(f.ui.getByRole('button',{name:'播放时间线'}),{button:0});expect(f.ref.current!.getContext().selection.keys).toHaveLength(0);
 f.select();fireEvent.click(f.ui.getByRole('button',{name:'运动曲线'}));expect(f.ref.current!.getContext().selection.keys).toHaveLength(1);
 fireEvent.pointerDown(f.container.querySelector('.studio-graph-plot')!,{button:0});expect(f.ref.current!.getContext().selection.keys).toHaveLength(1);
 fireEvent.pointerDown(f.ui.getByRole('slider',{name:'Timeline position'}),{button:0});expect(f.ref.current!.getContext().selection.keys).toHaveLength(0);
});
it('copies a selected key, clears the selection, and pastes at the moved playhead through the shared edit command',async()=>{
 const f=await setup(),key=f.ui.getByRole('button',{name:`Timeline keyframe ${f.key.id}`});
 fireEvent.keyDown(key,{key:'c',metaKey:true});expect(keyframeClipboard.read()!.keyframes).toMatchObject([{parameter:'x',value:100,offset:0}]);
 act(()=>f.ref.current!.dispatch({type:'timeline',operation:{type:'seek',time:3}}));
 const ruler=f.ui.getByRole('slider',{name:'Timeline position'});fireEvent.click(ruler);expect(f.ref.current!.getContext().selection.keys).toHaveLength(0);
 fireEvent.keyDown(ruler,{key:'v',metaKey:true});await waitFor(()=>expect(f.read().document.instances[f.id].tracks.x.keyframes).toHaveLength(4));
 const pasted=f.read().document.instances[f.id].tracks.x.keyframes.find(k=>k.time===3)!;expect(pasted.value).toBe(100);expect(pasted.id).not.toBe(f.key.id);
 // Serialized project data retains the newly pasted key using existing storage semantics.
 expect(JSON.parse(JSON.stringify(f.read().document)).instances[f.id].tracks.x.keyframes.find((k:any)=>k.time===3).value).toBe(100);
});

it.each(['tracks','curves'] as const)('applies context-menu ease-in-out to every selected key across tracks in %s mode',async mode=>{
 const f=await setup(),user=userEvent.setup(),before=structuredClone(f.read().document.instances[f.id]);
 const selected=[...before.tracks.x.keyframes.map(key=>({instanceId:f.id,parameter:'x',keyframeId:key.id})),{instanceId:f.id,parameter:'y',keyframeId:before.tracks.y.keyframes[0].id}];
 act(()=>f.ref.current!.dispatch({type:'select',keyframes:{keys:selected}}));
 if(mode==='curves')fireEvent.click(f.ui.getByRole('button',{name:'运动曲线'}));
 const key=mode==='tracks'?f.ui.getByRole('button',{name:`Timeline keyframe ${f.key.id}`}):f.container.querySelector(`[data-graph-key="${f.key.id}"]`)!;
 fireEvent.contextMenu(key,{clientX:100,clientY:100});
 expect(await f.ui.findByText('已选 4 个关键帧')).toBeTruthy();
 const trigger=f.ui.getByRole('menuitem',{name:'缓动'});trigger.focus();await user.keyboard('{ArrowRight}');
 await user.click(await f.ui.findByRole('menuitem',{name:'缓入缓出'}));
 await waitFor(()=>expect(f.read().document.revision).toBe(1));
 const next=f.read().document.instances[f.id];
 expect(next.tracks.x.keyframes).toEqual(before.tracks.x.keyframes.map(key=>({...key,easing:'ease-in-out'})));
 expect(next.tracks.y.keyframes).toEqual([{...before.tracks.y.keyframes[0],easing:'ease-in-out'},before.tracks.y.keyframes[1]]);
 expect(f.ref.current!.getContext().selection.keys).toHaveLength(4);
 expect(f.ui.queryByRole('menu')).toBeNull();
 // Check the resulting interpolation on every changed segment, including after serialization.
 for(const instance of [next,JSON.parse(JSON.stringify(next))]){
  expect(evaluateInstanceNumber(instance,f.read().schema,'x',.25)).toBeCloseTo(100*evaluateEasing('ease-in-out',.25));
  expect(evaluateInstanceNumber(instance,f.read().schema,'x',1.25)).toBeCloseTo(100+100*evaluateEasing('ease-in-out',.25));
  expect(evaluateInstanceNumber(instance,f.read().schema,'y',.75)).toBeCloseTo(10+10*evaluateEasing('ease-in-out',.25));
 }
});

it('disables empty heading selection in both modes and enables explicit layer and key selections',async()=>{
 const f=await setup();
 act(()=>f.ref.current!.dispatch({type:'select',instances:[]}));
 const heading=()=>f.ui.getByRole('region',{name:'Timeline'}).querySelector('.studio-keyframe-navigation')!;
 for(const button of heading().querySelectorAll<HTMLButtonElement>('button'))expect(button.disabled).toBe(true);
 act(()=>f.ref.current!.dispatch({type:'select',instances:[f.id]}));
 expect(f.ui.getByRole<HTMLButtonElement>('button',{name:'下一个关键帧'}).disabled).toBe(false);
 expect(f.ui.getByRole<HTMLButtonElement>('button',{name:'下一个位置关键帧'}).disabled).toBe(false);
 act(()=>f.ref.current!.dispatch({type:'select',instances:[]}));
 fireEvent.click(f.ui.getByRole('button',{name:'运动曲线'}));
 for(const button of heading().querySelectorAll<HTMLButtonElement>('button'))expect(button.disabled).toBe(true);
 fireEvent.keyDown(f.container.querySelector('[data-graph-key]')!,{key:'Enter'});
 expect(f.ref.current!.getContext().selection.keys).toHaveLength(1);
 expect(f.ui.getByRole<HTMLButtonElement>('button',{name:'下一个关键帧'}).disabled).toBe(false);
 fireEvent.click(f.ui.getByRole('button',{name:'下一个关键帧'}));
 expect(f.ref.current!.getContext().playback.time).toBe(1);
 expect(f.ref.current!.getContext().selection.keys.every(key=>key.parameter==='x')).toBe(true);
 fireEvent.pointerDown(f.ui.getByRole('slider',{name:'Timeline position'}),{button:0});
 for(const button of heading().querySelectorAll<HTMLButtonElement>('button'))expect(button.disabled).toBe(true);
});

it('retains the selected layer while jumping across its interleaved property tracks',async()=>{
 const f=await setup();act(()=>f.ref.current!.dispatch({type:'select',instances:[f.id]}));
 for(const [time,parameter] of [[.5,'y'],[1,'x'],[1.5,'y']] as const){
  fireEvent.click(f.ui.getByRole('button',{name:'下一个关键帧'}));
  const context=f.ref.current!.getContext();expect(context.playback.time).toBe(time);expect(context.selection.instances).toEqual([f.id]);expect(context.selection.keys[0].parameter).toBe(parameter);
 }
});
