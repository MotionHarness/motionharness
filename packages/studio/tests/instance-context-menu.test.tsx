import {audioMuteState} from '../src/studio/audio-state.js';
// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio} from '@motionharness/core/composition';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {InstanceContextMenu,type InstanceMenuTarget} from '../src/components/layers/InstanceContextMenu.js';
import {StudioThemeProvider} from '../src/lib/theme.js';

beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function fixture(computed=false){
 const Sound=defineAudioComponent({id:'sound-base',asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'}});
 const Audio=defineComponent({id:'sound',parameters:{...Sound.definition.parameters,silenced:field.boolean({label:'Muted',default:false,animatable:true})},audio:{...Sound.definition.audio!,muted:'silenced'},...(computed?{computed:{muting:{parameter:'silenced',evaluate:()=>true}}}:{}),component:()=>null});
 const Group=defineComponent({id:'group',parameters:{sound:field.component({label:'Voice',component:Audio,timing:{start:.25}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'mute-menu',component:Group,width:100,height:100,fps:30,duration:4})),document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.sound as InstanceReference).$instance;
 return {document,schema,id};
}
function animatedFixture(){
 const f=fixture();
 f.document.instances[f.document.rootInstanceId].timeRemap={keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:4,value:2,easing:'linear'}]};
 f.document.instances[f.id].timeRemap={keyframes:[{id:'s0',time:0,value:0,easing:'linear'},{id:'s1',time:2,value:4,easing:'linear'}]};
 f.document.instances[f.id].tracks.silenced={keyframes:[{id:'m0',time:0,value:false,easing:'linear'},{id:'m1',time:.5,value:true,easing:'linear'}]};
 return f;
}
it('reads a custom mute binding through inherited and own remapping',()=>{
 const {document,schema,id}=animatedFixture();
 expect(audioMuteState(document,schema,id,.5)).toEqual({parameter:'silenced',muted:false,readOnly:false});
 expect(audioMuteState(document,schema,id,1.5)).toEqual({parameter:'silenced',muted:true,readOnly:false});
 expect(document.instances[id].values.silenced).toBe(false);
 expect(audioMuteState(document,schema,document.rootInstanceId,1)).toBeUndefined();
});
it('follows ordinary boolean track looping and reports computed outputs as read-only',()=>{
 const f=fixture();f.document.instances[f.id].timing.start=0;
 f.document.instances[f.id].tracks.silenced={loop:{start:0,end:1,mode:'repeat'},keyframes:[{id:'m0',time:0,value:false,easing:'linear'},{id:'m1',time:.5,value:true,easing:'linear'}]};
 expect(audioMuteState(f.document,f.schema,f.id,1.25)?.muted).toBe(false);expect(audioMuteState(f.document,f.schema,f.id,1.75)?.muted).toBe(true);
 const computed=fixture(true);expect(audioMuteState(computed.document,computed.schema,computed.id,1)).toEqual({parameter:'silenced',muted:undefined,readOnly:true});
 computed.document.instances[computed.id].drivers={silenced:'static'};expect(audioMuteState(computed.document,computed.schema,computed.id,1)).toEqual({parameter:'silenced',muted:false,readOnly:false});
});
function Menu({fixture:f,time,commit}:{fixture:ReturnType<typeof fixture>;time:number;commit(operations:CompositionOperation[],revision:number):Promise<void>}){
 const [target,setTarget]=useState<InstanceMenuTarget>();
 return <><button onClick={()=>setTarget({x:20,y:20,id:f.id,ids:[f.id]})}>Open</button><InstanceContextMenu target={target} close={()=>setTarget(undefined)} document={f.document} schema={f.schema} time={time} locked={false} select={()=>{}} commit={commit} openRetime={()=>{}}/></>;
}
it('updates an open menu with the playback clock and toggles the evaluated value',async()=>{
 const f=animatedFixture(),commit=vi.fn(async()=>{});const view=render(<Menu fixture={f} time={.5} commit={commit}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'Open'}));expect(screen.getByRole('menuitem',{name:'静音'})).toBeTruthy();
 view.rerender(<Menu fixture={f} time={1.5} commit={commit}/>);fireEvent.click(screen.getByRole('menuitem',{name:'取消静音'}));
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'edit',instanceId:f.id,parameter:'silenced',value:false,time:1.5}],f.document.revision));
});
it('does not send an edit for a computed mute value',()=>{
 const f=fixture(true),commit=vi.fn(async()=>{});render(<Menu fixture={f} time={1} commit={commit}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'Open'}));const item=screen.getByRole('menuitem',{name:'静音'});expect(item.getAttribute('aria-disabled')).toBe('true');
 expect(item.title).toContain('代码计算');fireEvent.click(item);expect(commit).not.toHaveBeenCalled();
});

it('disables retime menu actions when the author owns the clip timing',()=>{
 const f=fixture();f.schema.components.group.parameters.sound.editableTiming=false;
 f.document.instances[f.id].timeRemap={keyframes:[{id:'a',time:0,value:0,easing:'linear'},{id:'b',time:2,value:2,easing:'linear'}]};
 const commit=vi.fn(async()=>{});render(<Menu fixture={f} time={1} commit={commit}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'Open'}));
 for(const name of ['变速控制','回到原始速度']){
  const item=screen.getByRole('menuitem',{name});expect(item.getAttribute('aria-disabled')).toBe('true');fireEvent.click(item);
 }
 expect(commit).not.toHaveBeenCalled();
});

it('moves native audio out of its group while preserving project placement',async()=>{
 const Group=defineComponent({id:'owner',parameters:{},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{group:field.component({label:'Group',component:Group})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'audio-owner',component:Root,width:100,height:100,fps:30,duration:4}));
 let document=createCompositionDocument(schema);
 const owner=(document.instances[document.rootInstanceId].values.group as InstanceReference).$instance;
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:owner,asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'},expectedRevision:0});
 const id=document.instances[owner].sounds![0].$instance,commit=vi.fn(async()=>{});
 render(<Menu fixture={{document,schema,id}} time={0} commit={commit}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'Open'}));
 expect(screen.queryByRole('menuitem',{name:/分割/})).toBeNull();
 expect(screen.getByRole('menuitem',{name:'复制选中图层'}).getAttribute('aria-disabled')).not.toBe('true');
 fireEvent.keyDown(screen.getByRole('menuitem',{name:'更改所属组…'}),{key:'ArrowRight'});
 fireEvent.click(await screen.findByRole('menuitem',{name:'工程音频'}));
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'audio',operation:'reparent',instanceId:id,ownerId:document.rootInstanceId,preserve:'project'}],document.revision));
});

it('offers keyframe paste on a timeline clip and uses the clicked time',async()=>{
 const f=fixture(),commit=vi.fn(async()=>{}),ops:CompositionOperation[]=[{type:'keyframes/selection',operation:'paste',time:2.5,keyframes:[]}],operations=vi.fn(()=>ops);
 function App(){const [target,setTarget]=useState<InstanceMenuTarget|undefined>();return <><button onClick={()=>setTarget({x:20,y:20,id:f.id,ids:[f.id],at:2.5})}>Open paste</button><InstanceContextMenu target={target} close={()=>setTarget(undefined)} document={f.document} schema={f.schema} time={1} locked={false} select={()=>{}} commit={commit} keyframePaste={{enabled:true,operations}}/></>;}
 render(<App/>,{wrapper:StudioThemeProvider});fireEvent.click(screen.getByRole('button',{name:'Open paste'}));fireEvent.click(await screen.findByRole('menuitem',{name:'在此处粘贴关键帧'}));
 await waitFor(()=>expect(commit).toHaveBeenCalledWith(ops,0));expect(operations).toHaveBeenCalledWith(2.5);
});
