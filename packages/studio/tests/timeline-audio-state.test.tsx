// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render} from '@testing-library/react';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {CompositionTimeline} from '../src/studio/CompositionTimeline.js';
beforeEach(()=>vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function fixture(computed=false){
 const base=defineAudioComponent({id:'sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'}});
 const Sound=defineComponent({id:'sound',parameters:{...base.definition.parameters,muted:field.boolean({label:'Muted',default:false,animatable:true})},audio:base.definition.audio,...(computed?{computed:{mute:{parameter:'muted',evaluate:()=>true}}}:{}),component:()=>null});
 const schema=discoverComposition(defineComposition({id:'timeline-sound',component:Sound,width:100,height:100,fps:30,duration:4})),document=createCompositionDocument(schema);
 return {schema,document,seek:vi.fn(),move:vi.fn(async()=>{}),toggleMuted:vi.fn()};
}
it('updates the row mute button from the remapped playback time',()=>{
 const props=fixture(),id=props.document.rootInstanceId;
 props.document.instances[id].timeRemap={keyframes:[{id:'a',time:0,value:0,easing:'linear'},{id:'b',time:4,value:2,easing:'linear'}]};
 props.document.instances[id].tracks.muted={keyframes:[{id:'m0',time:0,value:false,easing:'linear'},{id:'m1',time:1,value:true,easing:'linear'}]};
 const ui=render(<CompositionTimeline {...props} time={1}/>,{wrapper:StudioThemeProvider});
 const mute=()=>ui.container.querySelector<HTMLButtonElement>('[data-telemetry-id="timeline.audio.mute"]')!;
 expect(mute().getAttribute('aria-pressed')).toBe('false');
 ui.rerender(<CompositionTimeline {...props} time={3}/>);
 expect(mute().getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(mute());expect(props.toggleMuted).toHaveBeenCalledWith(id);
});
it('disables computed mute controls instead of advertising an ineffective edit',()=>{
 const props=fixture(true),ui=render(<CompositionTimeline {...props} time={1}/>,{wrapper:StudioThemeProvider});
 const mute=ui.container.querySelector<HTMLButtonElement>('[data-telemetry-id="timeline.audio.mute"]')!;
 expect(mute.disabled).toBe(true);fireEvent.click(mute);expect(props.toggleMuted).not.toHaveBeenCalled();
});
