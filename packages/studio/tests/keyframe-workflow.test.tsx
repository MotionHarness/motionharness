import {createRef} from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {evaluateInstanceNumber} from '@motionharness/core/composition';
import {evaluateEasing} from '@motionharness/sdk/easing';
import {Studio,type StudioHandle} from '../src/studio/CompositionStudio.js';
import {keyframeClipboard} from '../src/studio/keyframe-clipboard.js';
import {createEmbeddedProjectFixture} from './helpers/composition.js';
function fixture(){
 const Child=defineComponent({id:'animated-child',parameters:{x:field.number({label:'位置',default:0,min:0,max:500,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100},{time:2,value:200}]}}),y:field.number({label:'垂直位置',default:0,animatable:true,defaultAnimation:{keyframes:[{time:.5,value:10},{time:1.5,value:20}]}})},component:({x})=><div>{x}</div>});
 const Root=defineComponent({id:'keyframe-root',parameters:{child:field.component({label:'动画图层',component:Child})},component:()=>null});
 const composition=defineComposition({id:'关键帧验收',component:Root,width:320,height:180,duration:5,fps:30});
 const built=createEmbeddedProjectFixture({id:'keyframes',buildId:'keyframes',pollInterval:10000,composition,schema:discoverComposition(composition)});
 const id=Object.keys(built.document.instances).find(id=>id!==built.document.rootInstanceId)!,key=built.document.instances[id].tracks.x.keyframes[1];
 return {project:built.project,id,key,read:built.read};
}
beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null); });
afterEach(() => { keyframeClipboard.clear(); });
async function setup(){
 const f=fixture(),ref=createRef<StudioHandle>(),view=render(<Studio ref={ref} project={f.project}/>);await waitFor(()=>expect(ref.current).not.toBeNull());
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

it('pastes easing only across tracks and leaves text-field paste alone',async()=>{
 const f=await setup(),user=userEvent.setup();
 const key=f.ui.getByRole('button',{name:'Timeline keyframe '+f.key.id});
 fireEvent.contextMenu(key,{clientX:100,clientY:100});
 const trigger=await f.ui.findByRole('menuitem',{name:'缓动'});trigger.focus();await user.keyboard('{ArrowRight}');
 await user.click(await f.ui.findByRole('menuitem',{name:'缓入缓出'}));
 await waitFor(()=>expect(f.read().document.revision).toBe(1));
 f.select();
 const before=structuredClone(f.read().document.instances[f.id].tracks);
 fireEvent.keyDown(f.ui.getByRole('button',{name:'Timeline keyframe '+f.key.id}),{key:'c',metaKey:true});
 const last=before.y.keyframes[1];
 act(()=>f.ref.current!.dispatch({type:'select',keyframes:{keys:[{instanceId:f.id,parameter:'y',keyframeId:last.id}]}}));
 const timeline=f.ui.getByRole('button',{name:'Timeline keyframe '+last.id});
 const input=document.createElement('input');timeline.parentElement!.append(input);
 const chord={key:'v',ctrlKey:true,shiftKey:true};
 expect(fireEvent.keyDown(input,chord)).toBe(true);input.remove();
 expect(f.read().document.revision).toBe(1);
 fireEvent.keyDown(timeline,chord);
 await waitFor(()=>expect(f.read().document.revision).toBe(2));
 const after=f.read().document.instances[f.id].tracks;
 expect(after.x).toEqual(before.x);
 expect(after.y.keyframes).toEqual([{...before.y.keyframes[0],easing:'ease-in-out'},last]);
});

it('keeps the selected graph as paste destination when scrubbing clears the key selection',async()=>{
 const f=await setup();
 const before=structuredClone(f.read().document.instances[f.id].tracks);
 fireEvent.keyDown(f.ui.getByRole('button',{name:'Timeline keyframe '+f.key.id}),{key:'c',metaKey:true});
 fireEvent.click(f.ui.getByRole('button',{name:'运动曲线'}));
 const target=before.y.keyframes[0];
 act(()=>f.ref.current!.dispatch({type:'select',keyframes:{keys:[{instanceId:f.id,parameter:'y',keyframeId:target.id}]}}));
 act(()=>f.ref.current!.dispatch({type:'timeline',operation:{type:'seek',time:3}}));
 const ruler=f.ui.getByRole('slider',{name:'Timeline position'});
 fireEvent.pointerDown(ruler,{button:0});
 expect(f.ref.current!.getContext().selection.keys).toHaveLength(0);
 fireEvent.keyDown(ruler,{key:'v',metaKey:true});
 await waitFor(()=>expect(f.read().document.revision).toBe(1));
 const tracks=f.read().document.instances[f.id].tracks;
 expect(tracks.x).toEqual(before.x);
 expect(tracks.y.keyframes).toEqual([...before.y.keyframes,expect.objectContaining({value:100,time:3})]);
});

it('reverses contiguous keys from the curve menu in one revision without touching adjacent tracks',async()=>{
 const f=await setup(),before=structuredClone(f.read().document.instances[f.id].tracks);
 const keys=before.x.keyframes.map(k=>({instanceId:f.id,parameter:'x',keyframeId:k.id}));
 act(()=>f.ref.current!.dispatch({type:'select',keyframes:{keys}}));
 fireEvent.click(f.ui.getByRole('button',{name:'运动曲线'}));
 const key=f.container.querySelector('[data-graph-key="'+f.key.id+'"]')!;
 fireEvent.contextMenu(key,{clientX:100,clientY:100});
 fireEvent.click(await f.ui.findByRole('menuitem',{name:'反转所选关键帧'}));
 await waitFor(()=>expect(f.read().document.revision).toBe(1));
 const after=f.read().document.instances[f.id].tracks;
 expect(after.x.keyframes.map(k=>[k.id,k.value,k.time])).toEqual(before.x.keyframes.slice().reverse().map(k=>[k.id,k.value,2-k.time]));
 expect(after.y).toEqual(before.y);
});
