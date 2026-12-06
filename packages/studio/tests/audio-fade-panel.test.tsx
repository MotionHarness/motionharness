// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio} from '@motionharness/core/composition';
import {AudioFadePanel} from '../src/components/timeline/AudioFadePanel.js';
beforeEach(()=>vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
function fixture(computed=false){
 const base=defineAudioComponent({id:'sound',asset});
 const Sound=defineComponent({id:'sound',parameters:{...base.definition.parameters,fadeIn:field.number({label:'Fade',default:0,min:0,animatable:true})},audio:base.definition.audio,...(computed?{computed:{fade:{parameter:'fadeIn',evaluate:(_values:unknown,{time}:{time:number})=>time+1}}}:{}),component:()=>null});
 const composition=defineComposition({id:'fade',component:Sound,width:100,height:100,fps:30,duration:4}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 return {composition,schema,document,instanceId:document.rootInstanceId,locked:false,commit:vi.fn(async()=>{})};
}
it('reads animated fades at the current content time and commits a changed evaluated value',()=>{
 const props=fixture(),id=props.instanceId;props.document.instances[id].tracks.fadeIn={keyframes:[{id:'a',time:0,value:0,easing:'linear'},{id:'b',time:4,value:4,easing:'linear'}]};
 const pause=vi.fn(),ui=render(<AudioFadePanel {...props} time={1} onEditStart={pause}/>);
 const fade=ui.getByRole('slider',{name:'淡入时长滑条'});expect(fade.getAttribute('aria-valuenow')).toBe('1');
 ui.rerender(<AudioFadePanel {...props} time={2} onEditStart={pause}/>);expect(fade.getAttribute('aria-valuenow')).toBe('2');
 fireEvent.keyDown(fade,{key:'Home'});expect(pause).toHaveBeenCalledOnce();
 expect(props.commit).toHaveBeenCalledWith('fadeIn',0);
});
it('displays computed fade values without allowing a write to their stored defaults',()=>{
 const props=fixture(true),ui=render(<AudioFadePanel {...props} time={2}/>);
 const fade=ui.getByRole('slider',{name:'淡入时长滑条'});
 expect(fade.getAttribute('aria-valuenow')).toBe('3');expect(fade.closest('[data-slot="slider"]')!.hasAttribute('data-disabled')).toBe(true);
 fireEvent.keyDown(fade,{key:'Home'});expect(props.commit).not.toHaveBeenCalled();
});
it('previews numeric fades in the shared slider and clears the preview after saving',async()=>{
 const props=fixture(),preview=vi.fn(),ui=render(<AudioFadePanel {...props} time={0} preview={preview}/>);
 const input=ui.getByRole('spinbutton',{name:'淡入时长'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'0.5'}});
 expect(ui.getByRole('slider',{name:'淡入时长滑条'}).getAttribute('aria-valuenow')).toBe('0.5');
 expect(preview).toHaveBeenLastCalledWith('fadeIn',.5);
 fireEvent.blur(input);
 await waitFor(()=>expect(props.commit).toHaveBeenCalledExactlyOnceWith('fadeIn',.5));
 await waitFor(()=>expect(preview).toHaveBeenLastCalledWith('fadeIn',undefined));
});
it('restores the saved fade and clears its waveform preview when a slider edit fails',async()=>{
 const props=fixture();props.document.instances[props.instanceId].values.fadeIn=1;
 const preview=vi.fn(),commit=vi.fn(async()=>{throw new Error('Revision changed');});
 const ui=render(<AudioFadePanel {...props} commit={commit} time={0} preview={preview}/>);
 const slider=ui.getByRole('slider',{name:'淡入时长滑条'});
 fireEvent.keyDown(slider,{key:'Home'});
 await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('Revision changed'));
 expect(slider.getAttribute('aria-valuenow')).toBe('1');
 expect(preview).toHaveBeenLastCalledWith('fadeIn',undefined);
});
it('reads a legacy cut sound without restarting its inherited fade envelope',()=>{
 const Root=defineComponent({id:'root',parameters:{},component:()=>null});
 const composition=defineComposition({id:'split-fade',component:Root,width:100,height:100,fps:30,duration:3}),schema=discoverComposition(composition);
 let document=createCompositionDocument(schema);
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:document.rootInstanceId,asset,duration:3,expectedRevision:0});
 const left=document.instances[document.rootInstanceId].sounds![0].$instance;document.instances[left].values.fadeIn=2;
 document.instances[left].timing={start:1,offset:1,duration:2};
 document.instances[left].fadeWindow={start:-1,end:2};
 const right=left;
 const ui=render(<AudioFadePanel composition={composition} schema={schema} document={document} instanceId={right} time={1} locked={false} commit={vi.fn(async()=>{})}/>);
 expect(ui.container.querySelector('polyline')!.getAttribute('points')!.split(' ')[0]).toBe('0,17');
});
