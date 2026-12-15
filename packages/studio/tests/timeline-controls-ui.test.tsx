import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, act, within, waitFor } from "@testing-library/react";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { PointerMenu } from "../src/components/common/PointerMenu.js";
import { TimelineMenuTime } from "../src/components/timeline/TimelineMenuTime.js";
import { TimelineScrollbar } from "../src/studio/TimelineScrollbar.js";
import { useState } from "react";
import { TimelineZoomControls } from "../src/components/timeline/TimelineZoomControls.js";
import { createTimelineState, applyTimelineOperation, type TimelineOperation } from "../src/studio/timeline.js";
import { defineAudioComponent, defineComponent, defineComposition, discoverComposition, field } from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import { CompositionTimeline } from "../src/studio/CompositionTimeline.js";
import { ToolbarOverflow } from "../src/components/common/ToolbarOverflow.js";
import { UiProvider } from "@motionharness/ui/provider";
import { evaluateEasing, cubicBezier } from "@motionharness/sdk/easing";
import { CurvePresetPanel, curvePresetPath } from "../src/components/timeline/CurvePresetPanel.js";
import { BezierEditor } from "../src/components/timeline/BezierEditor.js";

describe("timeline-menu-time", () => {
it('shows seconds and zero-based project frames for points and intervals',()=>{
 const ui=render(<StudioThemeProvider><PointerMenu point={{x:0,y:0}} close={()=>{}}><TimelineMenuTime time={1.4} fps={30}/></PointerMenu></StudioThemeProvider>);
 expect(screen.getByText('1.4 s · 42 帧')).toBeTruthy();
 ui.rerender(<StudioThemeProvider><PointerMenu point={{x:0,y:0}} close={()=>{}}><TimelineMenuTime time={0} end={1.4} fps={60}/></PointerMenu></StudioThemeProvider>);
 expect(screen.getByText('0 s · 0 帧 — 1.4 s · 84 帧')).toBeTruthy();
});
});

describe("timeline-scrollbar", () => {
it('uses native scrolling and synchronizes wheel/zoom positions without feeding changes back',()=>{
 const onScrollOffset=vi.fn(),props={width:200,contentWidth:800,scroll:100,locked:false,onScrollOffset};
 const view=render(<TimelineScrollbar {...props}/>),bar=screen.getByRole('region',{name:'时间轴横向滚动'});
 expect(bar.scrollLeft).toBe(100);expect(bar.querySelector('input')).toBeNull();
 bar.scrollLeft=240;fireEvent.scroll(bar);expect(onScrollOffset).toHaveBeenCalledExactlyOnceWith(240,expect.any(Function));
 view.rerender(<TimelineScrollbar {...props} scroll={240}/>);fireEvent.scroll(bar);expect(onScrollOffset).toHaveBeenCalledTimes(1);
 view.rerender(<TimelineScrollbar {...props} scroll={240} locked/>);bar.scrollLeft=300;fireEvent.scroll(bar);expect(bar.scrollLeft).toBe(240);expect(onScrollOffset).toHaveBeenCalledTimes(1);
 view.rerender(<TimelineScrollbar {...props} contentWidth={200} scroll={0}/>);expect(screen.queryByRole('region',{name:'时间轴横向滚动'})).toBeNull();
});
it('shows the native thumb while scrolling and releases that state after inactivity',()=>{
 vi.useFakeTimers();const props={width:200,contentWidth:800,scroll:0,locked:false,onScrollOffset:()=>{}};
 const view=render(<TimelineScrollbar {...props}/>);view.rerender(<TimelineScrollbar {...props} scroll={40}/>);
 expect(screen.getByRole('region').getAttribute('data-scrolling')).toBe('true');
 act(()=>vi.advanceTimersByTime(700));expect(screen.getByRole('region').hasAttribute('data-scrolling')).toBe(false);
});
it('keeps newer native positions while a previous frame commits, then follows external navigation',()=>{
 const onScrollOffset=vi.fn(),props={width:200,contentWidth:800,scroll:100,locked:false,onScrollOffset};
 const view=render(<TimelineScrollbar {...props}/>),bar=screen.getByRole('region',{name:'时间轴横向滚动'});
 bar.scrollLeft=200;fireEvent.scroll(bar);
 bar.scrollLeft=240;view.rerender(<TimelineScrollbar {...props} scroll={200} nativeCommit/>);expect(bar.scrollLeft).toBe(240);
 fireEvent.scroll(bar);view.rerender(<TimelineScrollbar {...props} scroll={240} nativeCommit/>);expect(bar.scrollLeft).toBe(240);
 view.rerender(<TimelineScrollbar {...props} scroll={350}/>);expect(bar.scrollLeft).toBe(350);
 expect(onScrollOffset).toHaveBeenCalledTimes(2);
});
});

describe("timeline-zoom-controls", () => {
it('shares scale and playhead anchoring between the inline group and compact popover',async()=>{
 const changes=vi.fn();
 function Harness(){const [timeline,setTimeline]=useState(()=>createTimelineState({width:400,duration:4,fps:30}));const operation=(op:TimelineOperation)=>{changes(op);setTimeline(current=>applyTimelineOperation(current,op));};return <TimelineZoomControls timeline={timeline} time={2} locked={false} operation={operation}/>;}
 const view=render(<Harness/>,{wrapper:StudioThemeProvider});
 const inline=within(view.container.querySelector('.studio-zoom-inline') as HTMLElement);
 fireEvent.click(inline.getByRole('button',{name:'放大时间轴'}));
 expect(changes).toHaveBeenLastCalledWith({type:'zoom',pixelsPerSecond:125,anchorPixel:200});
 expect(Number(inline.getByRole('slider').getAttribute('aria-valuenow'))).toBeCloseTo(Math.log2(1.25));
 fireEvent.click(screen.getByRole('button',{name:'时间线缩放'}));
 const popup=within(await screen.findByRole('dialog',{name:'时间线缩放'}));
 expect(Number(popup.getByRole('slider').getAttribute('aria-valuenow'))).toBeCloseTo(Math.log2(1.25));
 fireEvent.click(popup.getByRole('button',{name:'放大时间轴'}));
 expect(changes).toHaveBeenLastCalledWith({type:'zoom',pixelsPerSecond:156.25,anchorPixel:200});
 expect(Number(inline.getByRole('slider').getAttribute('aria-valuenow'))).toBeCloseTo(Math.log2(1.5625));
 fireEvent.click(popup.getByRole('button',{name:'适配时间轴'}));
 expect(changes).toHaveBeenLastCalledWith({type:'fit'});
 expect(inline.getByRole('slider').getAttribute('aria-valuenow')).toBe('0');
 expect(view.container.textContent).not.toContain('%');
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('locks the whole group and its compact entry during blocked edits',()=>{
 const operation=vi.fn(),view=render(<TimelineZoomControls timeline={createTimelineState({width:400,duration:4,fps:30})} time={0} locked operation={operation}/>,{wrapper:StudioThemeProvider});
 for(const button of view.container.querySelectorAll('button')){expect(button.disabled).toBe(true);fireEvent.click(button);}
 expect(operation).not.toHaveBeenCalled();
});
});

describe("timeline-audio-state", () => {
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
});

describe("toolbar-overflow", () => {
it('retains overflow field edits and returns focus after a timeline action',async()=>{
 const action=vi.fn();
 render(<ToolbarOverflow label="更多时间线工具" telemetryId="timeline.more"><button onClick={action}>添加关键帧</button><input aria-label="监听音量" defaultValue="0"/></ToolbarOverflow>,{wrapper:StudioThemeProvider});
 expect(screen.queryByRole('button',{name:'添加关键帧'})).toBeNull();
 const more=screen.getByRole('button',{name:'更多时间线工具'});
 fireEvent.click(more);
 fireEvent.change(screen.getByRole('textbox',{name:'监听音量'}),{target:{value:'-9'}});
 fireEvent.click(screen.getByRole('button',{name:'添加关键帧'}));expect(action).toHaveBeenCalledOnce();
 expect(screen.queryByRole('dialog',{name:'更多时间线工具'})).toBeNull();
 await waitFor(()=>expect(document.activeElement).toBe(more));
 fireEvent.click(more);
 expect((screen.getByRole('textbox',{name:'监听音量'}) as HTMLInputElement).value).toBe('-9');
 fireEvent.keyDown(screen.getByRole('textbox',{name:'监听音量'}),{key:'Escape'});
 expect(screen.queryByRole('dialog',{name:'更多时间线工具'})).toBeNull();
 await waitFor(()=>expect(document.activeElement).toBe(more));
});
it('closes the focused overflow even when a later closed popover retains its contents',async()=>{
 render(<><ToolbarOverflow label="时间线工具" telemetryId="timeline.more"><button>添加关键帧</button></ToolbarOverflow><ToolbarOverflow label="顶部工具" telemetryId="topbar.more"><button>工程设置</button></ToolbarOverflow></>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'时间线工具'}));
 const action=screen.getByRole('button',{name:'添加关键帧'});
 action.focus();
 fireEvent.keyDown(action,{key:'Escape'});
 expect(screen.queryByRole('dialog',{name:'时间线工具'})).toBeNull();
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'时间线工具'})));
});
});

describe("curve-preset-panel", () => {
it('draws real easing samples and explicit jump endpoints',()=>{
 expect(curvePresetPath('ease-in')).toContain(`L32 ${32-evaluateEasing('ease-in',.5)*28}`);
 expect(curvePresetPath('ease-in')).not.toBe(curvePresetPath('linear'));
 expect(curvePresetPath('step-start')).toMatch(/^M4 32 L4 4/);expect(curvePresetPath('step-end')).toMatch(/L60 32 L60 4$/);
});
it('keeps reduced-motion previews static and does not dismiss the panel after selection',()=>{
 vi.stubGlobal('matchMedia',()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));const raf=vi.fn();vi.stubGlobal('requestAnimationFrame',raf);
 const close=vi.fn(),apply=vi.fn();render(<UiProvider><CurvePresetPanel label="X" scope="segment" onScopeChange={()=>{}} canApply locked={false} close={close} apply={apply}/></UiProvider>);
 const preset=screen.getByRole('button',{name:'缓入'});fireEvent.focus(preset);fireEvent.click(preset);
 expect(raf).not.toHaveBeenCalled();expect(preset.querySelector('circle')?.getAttribute('cx')).toBe('32');expect(apply).toHaveBeenCalledWith('ease-in');expect(close).not.toHaveBeenCalled();expect(screen.queryByRole('menu')).toBeNull();
 fireEvent.keyDown(preset,{key:'Escape'});expect(close).toHaveBeenCalledOnce();
});
});

describe("bezier-editor", () => {
beforeEach(() => { Object.defineProperty(SVGElement.prototype,'focus',{configurable:true,value:vi.fn()}); });
afterEach(() => { delete (SVGElement.prototype as any).focus; });
function setup(){const commit=vi.fn(async()=>{}),preview=vi.fn(),props={value:cubicBezier(.25,.1,.25,1),contextKey:'one',onCommit:commit,onPreview:preview};const view=render(<BezierEditor {...props}/>),svg=screen.getByLabelText('贝塞尔缓动曲线');Object.assign(svg,{getBoundingClientRect:()=>({left:0,top:0,width:240,height:160}),setPointerCapture:vi.fn(),hasPointerCapture:()=>false});return {commit,preview,props,view,svg};}
it('previews handle drag then commits once; Escape and source changes cancel without writing',async()=>{
 const {commit,preview,props,view,svg}=setup();const handle=screen.getByRole('slider',{name:'贝塞尔控制点 1'});
 fireEvent.pointerDown(handle,{button:0,clientX:72,clientY:90});fireEvent.pointerMove(svg,{clientX:120,clientY:70});expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({x1:.5}));expect((screen.getByRole('spinbutton',{name:'贝塞尔 x1'}) as HTMLInputElement).value).toBe('0.5');expect(commit).not.toHaveBeenCalled();fireEvent.pointerUp(svg);await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
 fireEvent.pointerDown(handle,{button:0});fireEvent.pointerMove(svg,{clientX:140,clientY:60});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(svg);expect(commit).toHaveBeenCalledTimes(1);
 fireEvent.pointerDown(handle,{button:0});fireEvent.pointerMove(svg,{clientX:130,clientY:60});view.rerender(<BezierEditor {...props} contextKey="two"/>);fireEvent.pointerUp(svg);expect(commit).toHaveBeenCalledTimes(1);
});
it('keyboard fine adjustment commits a valid curve and keeps x coordinates bounded',async()=>{
 const {commit}=setup();fireEvent.keyDown(screen.getByRole('slider',{name:'贝塞尔控制点 1'}),{key:'ArrowRight',shiftKey:true});await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({x1:.251})));
});
it('commits typed coordinates even after their live preview updates the curve',async()=>{
 const {commit,preview}=setup();const input=screen.getByRole('spinbutton',{name:'贝塞尔 y1'});act(()=>input.focus());
 fireEvent.change(input,{target:{value:'0.4'}});expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({y1:0.4}));expect(commit).not.toHaveBeenCalled();
 fireEvent.keyDown(input,{key:'Enter'});await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(cubicBezier(.25,.4,.25,1)));
});
});
