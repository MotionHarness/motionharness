// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {useState} from 'react';
import {Dialog,DialogContent,DialogTitle} from '@motionharness/ui/dialog';
import {ToolbarOverflow} from '../src/components/common/ToolbarOverflow.js';
import { PlaybackProgress } from '../src/components/timeline/PlaybackProgress.js';
import { TimelineTransport } from '../src/components/timeline/TimelineTransport.js';
import {TimeEditingToolbar} from '../src/components/timeline/TimeEditingToolbar.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { setLocale } from '@motionharness/core/i18n';
import type { PreviewPlaybackMode } from '../src/studio/preview-settings.js';
import { applyPlaybackOperation, createPlaybackState, type PlaybackOperation } from '../src/studio/playback.js';
import { createTimelineState } from '../src/studio/timeline.js';
const originalScrollIntoView=Element.prototype.scrollIntoView;
beforeEach(()=>{
 vi.stubGlobal("ResizeObserver",class {observe(){}unobserve(){}disconnect(){}});
 // jsdom has no flex layout. Tests below supply intrinsic item widths; model
 // the corresponding scroll extent without treating auto margins as content.
 vi.spyOn(HTMLElement.prototype,'scrollWidth','get').mockImplementation(function(this:HTMLElement){
  if(!this.classList.contains('studio-transport'))return 0;
  const items=[...this.children].filter((node):node is HTMLElement=>node instanceof HTMLElement&&!node.hidden&&!node.classList.contains('studio-transport-hint'));
  const style=getComputedStyle(this),needed=items.reduce((sum,node)=>sum+node.offsetWidth,0)+(parseFloat(style.columnGap)||0)*Math.max(0,items.length-1)+(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0);
  return Math.max(this.clientWidth,Math.ceil(needed));
 });
});
afterEach(()=>{cleanup();setLocale('zh-CN');vi.restoreAllMocks();vi.unstubAllGlobals();Element.prototype.scrollIntoView=originalScrollIntoView;});
it('retains play, seek, keyframe and curve actions without preview range, loop or step buttons',()=>{
 const playback=vi.fn(),operation=vi.fn(),onAddKeyframe=vi.fn(async()=>{}),onCurveToggle=vi.fn();
 render(<TimelineTransport state={createPlaybackState({duration:3})} timeline={createTimelineState({duration:3,fps:30,width:400})}
  fps={30} locked={false} playback={playback} operation={operation} onAddKeyframe={onAddKeyframe} canAddKeyframe onCurveToggle={onCurveToggle}/>,{wrapper:StudioThemeProvider});
 for(const name of ['上一帧','下一帧','循环预览区间','预览入出点'])expect(screen.queryByRole('button',{name})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'播放时间线'}));expect(playback).toHaveBeenCalledWith({type:'play'});
 fireEvent.click(screen.getByRole('button',{name:'添加关键帧'}));expect(onAddKeyframe).toHaveBeenCalledOnce();
 fireEvent.click(screen.getByRole('button',{name:'运动曲线'}));expect(onCurveToggle).toHaveBeenCalledOnce();
 fireEvent.click(screen.getByRole('button',{name:'放大时间轴'}));expect(operation).toHaveBeenCalledWith(expect.objectContaining({type:'zoom'}));
});

it('switches units without seeking, converts frame edits using current FPS, and keeps the same time across FPS changes',async()=>{
 const playback=vi.fn(),operation=vi.fn();
 const props={state:createPlaybackState({duration:4,time:1.25}),timeline:createTimelineState({duration:4,fps:24,width:400}),fps:24,locked:false,playback,operation};
 const view=render(<TimelineTransport {...props}/>,{wrapper:StudioThemeProvider});
 const changeUnit=async(name:string)=>{
  fireEvent.keyDown(screen.getByRole('combobox',{name:'时间显示单位'}),{key:'ArrowDown'});
  fireEvent.click(await screen.findByRole('option',{name}));
 };
 // Radix scrolls the selected option into view; jsdom has no layout implementation.
 Element.prototype.scrollIntoView=vi.fn();
 await changeUnit('帧');
 expect((screen.getByRole('spinbutton',{name:'时间（帧）'}) as HTMLInputElement).value).toBe('30');
 expect(playback).not.toHaveBeenCalled();
 view.rerender(<TimelineTransport {...props} fps={60}/>);
 expect((screen.getByRole('spinbutton',{name:'时间（帧）'}) as HTMLInputElement).value).toBe('75');
 const field=screen.getByRole('spinbutton',{name:'时间（帧）'});
 fireEvent.focus(field);fireEvent.change(field,{target:{value:'90'}});fireEvent.blur(field);
 await waitFor(()=>expect(playback).toHaveBeenCalledWith({type:'seek',time:1.5}));
 view.rerender(<TimelineTransport {...props} fps={60} state={createPlaybackState({duration:4,time:1.5})}/>);
 playback.mockClear();await changeUnit('秒');
 expect((screen.getByRole('spinbutton',{name:'Time (seconds)'}) as HTMLInputElement).value).toBe('1.5');
 expect(playback).not.toHaveBeenCalled();
});

it.each(['seconds','frames'])('moves the playhead during a %s input drag and restores the exact time on Escape',async unit=>{
 vi.stubGlobal('PointerEvent',MouseEvent);
 const start=1.01234,fps=24,seeks:number[]=[];
 function Player(){
  const [state,setState]=useState(()=>createPlaybackState({duration:4,time:start,playing:true}));
  const playback=(op:PlaybackOperation)=>{if(op.type==='seek')seeks.push(op.time);setState(current=>applyPlaybackOperation(current,op));};
  return <><TimelineTransport state={state} fps={fps} timeline={createTimelineState({duration:4,fps,width:400})} locked={false} playback={playback} operation={()=>{}}/>
   <PlaybackProgress state={state} fps={fps} locked={false} playback={playback}/></>;
 }
 render(<Player/>,{wrapper:StudioThemeProvider});
 if(unit==='frames'){
  Element.prototype.scrollIntoView=vi.fn();
  fireEvent.keyDown(screen.getByRole('combobox',{name:'时间显示单位'}),{key:'ArrowDown'});
  fireEvent.click(await screen.findByRole('option',{name:'帧'}));
 }
 const input=screen.getByRole('spinbutton',{name:unit==='frames'?'时间（帧）':'Time (seconds)'});
 const head=()=>Number(screen.getByRole('slider',{name:'播放位置'}).getAttribute('aria-valuenow'));
 const down=()=>fireEvent.pointerDown(input,{button:0,clientX:100});
 const move=(x:number)=>fireEvent.pointerMove(document,{buttons:1,clientX:x});
 down();expect(screen.getByRole('button',{name:'播放时间线'})).toBeTruthy();
 move(124);expect(head()).toBeCloseTo(unit==='frames'?1.5:1.512);
 move(112);expect(head()).toBeCloseTo(unit==='frames'?1.25:1.262);
 fireEvent.keyDown(document,{key:'Escape'});expect(head()).toBe(start);
 down();move(148);expect(head()).toBeCloseTo(unit==='frames'?2:2.012);
 const count=seeks.length;fireEvent.pointerUp(document,{button:0,clientX:148});
 expect(seeks).toHaveLength(count);expect(head()).toBe(seeks.at(-1));
});

it.each(['seconds','frames'] as const)('restricts %s time entry to numbers without showing an inline error',async unit=>{
 const playback=vi.fn();
 render(<TimelineTransport state={createPlaybackState({duration:4,time:1.25})} timeline={createTimelineState({duration:4,fps:30,width:400})}
  fps={30} locked={false} playback={playback} operation={vi.fn()}/>,{wrapper:StudioThemeProvider});
 if(unit==='frames'){
  Element.prototype.scrollIntoView=vi.fn();
  fireEvent.keyDown(screen.getByRole('combobox',{name:'时间显示单位'}),{key:'ArrowDown'});
  fireEvent.click(await screen.findByRole('option',{name:'帧'}));
 }
 const input=screen.getByRole('spinbutton',{name:unit==='frames'?'时间（帧）':'Time (seconds)'}) as HTMLInputElement;
 act(()=>input.focus());
 const original=input.value;
 for(const value of ['大','abc','2s','1:23','1.2.3','-1','1e2','NaN','Infinity']){
  fireEvent.change(input,{target:{value}});
  expect(input.value).toBe(original);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button',{name:'取消修改'})).toBeNull();
 }
 fireEvent.change(input,{target:{value:unit==='frames'?'90':'2.375'}});
 expect(playback.mock.calls.some(([op])=>op.type==='seek')).toBe(false);
 fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(playback).toHaveBeenCalledWith({type:'seek',time:unit==='frames'?3:2.375}));
 expect(playback.mock.calls.filter(([op])=>op.type==='seek')).toHaveLength(1);
});

it('restores incomplete and out-of-range times on blur without growing an error row',()=>{
 const playback=vi.fn();
 render(<TimelineTransport state={createPlaybackState({duration:4,time:1.25})} timeline={createTimelineState({duration:4,fps:30,width:400})}
  fps={30} locked={false} playback={playback} operation={vi.fn()}/>,{wrapper:StudioThemeProvider});
 const input=screen.getByRole('spinbutton',{name:'Time (seconds)'}) as HTMLInputElement;
 for(const value of ['', '.', '100', '9'.repeat(400)]){
  act(()=>input.focus());
  fireEvent.change(input,{target:{value}});
  act(()=>input.blur());
  expect(input.value).toBe('1.25');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button',{name:'取消修改'})).toBeNull();
 }
 expect(playback.mock.calls.some(([op])=>op.type==='seek')).toBe(false);
});

it('shows keyframe and motion-curve help tooltips after a 250ms hover without inline hint or separate info icon', async () => {
 vi.useFakeTimers();
 try {
  const props = {
   state: createPlaybackState({ duration: 3 }),
   timeline: createTimelineState({ duration: 3, fps: 30, width: 400 }),
   fps: 30, locked: false, playback: vi.fn(), operation: vi.fn(),
   onAddKeyframe: vi.fn(async () => {}), onCurveToggle: vi.fn(),
  };
  const view = render(<TimelineTransport {...props} />, { wrapper: StudioThemeProvider });
  expect(screen.queryByRole('button', { name: '关键帧操作说明' })).toBeNull();
  expect(document.querySelector('.studio-transport-hint')).toBeNull();

  // Disabled Add Keyframe button still exposes keyframe help on 250ms hover via its wrapper.
  const keyframeTrigger = screen.getByRole('button', { name: '添加关键帧' }).parentElement as HTMLElement;
  fireEvent.pointerMove(keyframeTrigger, { pointerType: 'mouse' });
  act(() => { vi.advanceTimersByTime(200); });
  expect(document.querySelector('.studio-info-tooltip')).toBeNull();
  act(() => { vi.advanceTimersByTime(60); });
  const keyframeTooltip = document.querySelector('.studio-info-tooltip')!;
  expect(keyframeTooltip).toBeTruthy();
  expect(keyframeTooltip.querySelector('strong')?.textContent).toBe('关键帧操作说明');
  expect(keyframeTooltip.querySelectorAll(':scope > p')).toHaveLength(2);
  expect(keyframeTooltip.textContent).toContain('在属性面板点击菱形添加关键帧');
  expect(keyframeTooltip.textContent).toContain('双击编辑运动曲线');
  expect(keyframeTooltip.querySelector('[data-slot="tooltip-arrow"]')).toBeNull();
  fireEvent.pointerLeave(keyframeTrigger, { pointerType: 'mouse' });
  expect(document.querySelector('.studio-info-tooltip')).toBeNull();

  // Keyboard focus also opens the tooltip and Escape dismisses it.
  fireEvent.focus(keyframeTrigger);
  expect(document.querySelector('.studio-info-tooltip')?.textContent).toContain('关键帧操作说明');
  fireEvent.keyDown(keyframeTrigger, { key: 'Escape' });
  expect(document.querySelector('.studio-info-tooltip')).toBeNull();

  // Motion Curves button shows the selection/timing hint after 250ms hover and updates when curve view opens.
  const curveButton = screen.getByRole('button', { name: '运动曲线' });
  fireEvent.pointerMove(curveButton, { pointerType: 'mouse' });
  act(() => { vi.advanceTimersByTime(200); });
  expect(document.querySelector('.studio-info-tooltip')).toBeNull();
  act(() => { vi.advanceTimersByTime(60); });
  expect(document.querySelector('.studio-info-tooltip')?.textContent).toContain('Shift / ⌘ / Ctrl 多选 · 空白处框选 · 拖动改时间');
  fireEvent.pointerLeave(curveButton, { pointerType: 'mouse' });

  view.rerender(<TimelineTransport {...props} curveOpen />);
  fireEvent.pointerMove(curveButton, { pointerType: 'mouse' });
  act(() => { vi.advanceTimersByTime(260); });
  expect(document.querySelector('.studio-info-tooltip')?.textContent).toContain('拖动关键帧 · Shift 仅改时间 · 右键缓动');
  fireEvent.pointerLeave(curveButton, { pointerType: 'mouse' });
 } finally {
  vi.useRealTimers();
 }
});
it('keeps AI marker creation on the narrowest bar and moves time and secondary tools into More',()=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(240);
 vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockImplementation(function(this:HTMLElement){
  let width=31;
  if(this.classList.contains('studio-transport-time'))width=100;
  if(this.classList.contains('studio-transport-markers'))width=this.querySelectorAll('button').length>1?180:90;
  if(this.classList.contains('studio-timeline-zoom-controls'))width=this.hasAttribute('data-compact')?31:100;
  if(this.classList.contains('studio-transport-divider')||this.classList.contains('studio-transport-hint'))width=0;
  return width;
 });
 const addMarker=vi.fn(),point=vi.fn();
 render(<StudioThemeProvider><div className="studio-transport"><TimelineTransport state={createPlaybackState({duration:3})} timeline={createTimelineState({duration:3,fps:30,width:400})} fps={30} locked={false} playback={vi.fn()} operation={vi.fn()}
  markers={presentation=><TimeEditingToolbar presentation={presentation} locked={false} addingMarker={false} creationColor="#169cff" pointActive onPointActiveChange={point} retimeOpen={false} hasRetimeTarget={false} addMarker={addMarker} openMarkerSettings={()=>{}} closeRetime={()=>{}} addSpeedPoint={()=>{}}/>}/><button>Timeline toggle</button></div></StudioThemeProvider>);
 const marker=screen.getByRole('button',{name:/^AI 标记$/});
 expect(marker.closest('.studio-transport')).toBeTruthy();expect(marker.getAttribute('aria-keyshortcuts')).toBe('M');
 expect(screen.queryByRole('button',{name:'点选标记'})).toBeNull();
 expect(screen.queryByRole('spinbutton',{name:'Time (seconds)'})).toBeNull();
 fireEvent.click(marker);expect(addMarker).toHaveBeenCalledOnce();expect(point).toHaveBeenCalledWith(false);
 fireEvent.click(screen.getByRole('button',{name:'更多时间线工具'}));
 const menu=screen.getByRole('dialog',{name:'更多时间线工具'});
 expect(within(menu).getByRole('button',{name:'点选标记'})).toBeTruthy();
 expect(within(menu).getByRole('spinbutton',{name:'Time (seconds)'})).toBeTruthy();
 expect(within(menu).queryByRole('button',{name:/^AI 标记$/})).toBeNull();
});

it('keeps wide controls expanded when resolved auto margins and rounded widths overestimate occupied space',()=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(1600);
 vi.spyOn(HTMLElement.prototype,'scrollWidth','get').mockReturnValue(1600);
 vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockImplementation(function(this:HTMLElement){
  if(this.hidden||this.classList.contains('studio-transport-hint'))return 0;
  if(this.classList.contains('studio-transport-time'))return 136;
  if(this.classList.contains('studio-transport-divider'))return 5;
  if(this.classList.contains('studio-timeline-zoom-controls'))return 206;
  if(this.classList.contains('studio-audio-monitor'))return 245;
  return 32;
 });
 const computed=window.getComputedStyle.bind(window);
 vi.spyOn(window,'getComputedStyle').mockImplementation((node,pseudo)=>{
  const style=computed(node,pseudo);if(node.classList.contains('studio-timeline-zoom-controls'))style.setProperty('margin-left','944.75px');return style;
 });
 const ui=render(<StudioThemeProvider><div className="studio-transport"><TimelineTransport state={createPlaybackState({duration:114.48})} timeline={createTimelineState({duration:114.48,fps:60,width:1600})} fps={60} locked={false} playback={()=>{}} operation={()=>{}} monitor={<div className="studio-audio-monitor"><input aria-label="监听音量"/></div>}/><button>Timeline toggle</button></div></StudioThemeProvider>);
 expect(ui.getByRole('textbox',{name:'监听音量'}).closest('.studio-transport')).toBeTruthy();
 expect(ui.container.querySelector('.studio-timeline-zoom-controls')?.hasAttribute('data-compact')).toBe(false);
 expect(ui.queryByRole('button',{name:'更多时间线工具'})).toBeNull();
});

it.each([.4,1,1.5])('keeps toolbar priorities and restores tools after resizing at visual scale %s',scale=>{
 let width=840,notifyResize=()=>{};
 vi.stubGlobal('ResizeObserver',class{constructor(private callback:()=>void){}observe(element:Element){if(element.classList.contains('studio-transport'))notifyResize=this.callback;}unobserve(){}disconnect(){}});
 // The bar can shrink with its grid column when the editing group moves out.
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockImplementation(function(this:HTMLElement){
  return width-(this.classList.contains('studio-transport')&&!this.querySelector('.studio-transport-editing')?30:0);
 });
 vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockImplementation(function(this:HTMLElement){
  const compact=this.hasAttribute('data-compact');
  let width=32;
  if(this.classList.contains('studio-transport-time'))width=compact?78:136;
  if(this.classList.contains('studio-transport-editing'))width=compact?91:223;
  if(this.classList.contains('studio-transport-markers'))width=this.querySelectorAll('button').length>1?138:75;
  if(this.classList.contains('studio-timeline-zoom-controls'))width=compact?32:206;
  if(this.classList.contains('studio-audio-monitor'))width=245;
  if(this.classList.contains('studio-transport-divider'))width=compact?0:5;
  if(this.classList.contains('studio-transport-hint'))width=0;
  return width;
 });
 vi.spyOn(Element.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const width=this.offsetWidth*scale,height=32*scale;
  return {width,height,x:0,y:0,top:0,bottom:height,left:0,right:width,toJSON(){return {};}};
 });
 const view=render(<StudioThemeProvider><div className="studio-transport"><TimelineTransport
  state={createPlaybackState({duration:3})} timeline={createTimelineState({duration:3,fps:30,width:400})}
  fps={30} locked={false} playback={vi.fn()} operation={vi.fn()} onAddKeyframe={vi.fn(async()=>{})} onCurveToggle={vi.fn()}
  monitor={<div className="studio-audio-monitor"><input aria-label="监听音量" defaultValue="0"/></div>}
  markers={presentation=><>{presentation!=='secondary'&&<button>AI 标记</button>}{presentation!=='primary'&&<button>标记设置</button>}</>}
 /><button>Timeline toggle</button></div></StudioThemeProvider>);
 const bar=within(view.container.querySelector('.studio-transport') as HTMLElement);
 expect(bar.getByRole('button',{name:'添加关键帧'}).closest('.studio-transport-editing')?.hasAttribute('data-compact')).toBe(true);
 expect(bar.getByRole('button',{name:'运动曲线'})).toBeTruthy();
 expect(bar.getByRole('textbox',{name:'监听音量'})).toBeTruthy();
 expect(screen.queryByRole('button',{name:'更多时间线工具'})).toBeNull();
 act(()=>{width=700;notifyResize();});
 expect(bar.getByRole('button',{name:'运动曲线'})).toBeTruthy();
 expect(bar.getByRole('button',{name:'放大时间轴'}).closest('.studio-timeline-zoom-controls')?.hasAttribute('data-compact')).toBe(false);
 expect(bar.queryByRole('textbox',{name:'监听音量'})).toBeNull();
 fireEvent.click(bar.getByRole('button',{name:'更多时间线工具'}));
 const menu=within(screen.getByRole('dialog',{name:'更多时间线工具'}));
 expect(menu.getByRole('textbox',{name:'监听音量'})).toBeTruthy();
 expect(menu.queryByRole('button',{name:'运动曲线'})).toBeNull();
 expect(menu.queryByRole('button',{name:'放大时间轴'})).toBeNull();
 fireEvent.keyDown(menu.getByRole('textbox',{name:'监听音量'}),{key:'Escape'});
 act(()=>{width=240;notifyResize();});
 expect(bar.queryByRole('spinbutton',{name:'Time (seconds)'})).toBeNull();
 expect(bar.getByRole('button',{name:'时间线缩放'}).parentElement?.hasAttribute('data-compact')).toBe(true);
 act(()=>{width=0;notifyResize();});
 act(()=>{width=840;notifyResize();});
 expect(bar.getByRole('spinbutton',{name:'Time (seconds)'})).toBeTruthy();
 expect(bar.getByRole('button',{name:'运动曲线'})).toBeTruthy();
 expect(bar.getByRole('textbox',{name:'监听音量'})).toBeTruthy();
 expect(screen.queryByRole('button',{name:'更多时间线工具'})).toBeNull();
 act(()=>{width=1100;notifyResize();});
 expect(bar.getByRole('button',{name:'添加关键帧'}).closest('.studio-transport-editing')?.hasAttribute('data-compact')).toBe(false);
});

it('keeps an action-owned dialog alive after More closes and releases Escape to that dialog',async()=>{
 function Tool(){
  const [open,setOpen]=useState(false);
  return <><button onClick={()=>setOpen(true)}>Edit tool</button><Dialog open={open} onOpenChange={setOpen}>
   <DialogContent aria-describedby={undefined}><DialogTitle>Tool editor</DialogTitle><input aria-label="Tool value"/></DialogContent>
  </Dialog></>;
 }
 render(<StudioThemeProvider><ToolbarOverflow label="More tools" telemetryId="test.more"><Tool/></ToolbarOverflow></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button',{name:'More tools'}));
 fireEvent.click(screen.getByRole('button',{name:'Edit tool'}));
 expect(screen.queryByRole('dialog',{name:'More tools'})).toBeNull();
 const editor=await screen.findByRole('dialog',{name:'Tool editor'}),input=within(editor).getByRole('textbox');
 fireEvent.change(input,{target:{value:'42'}});expect((input as HTMLInputElement).value).toBe('42');
 fireEvent.keyDown(input,{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Tool editor'})).toBeNull());
});

it('omits the playback speed trigger when the host does not supply onPlaybackModeChange', () => {
 render(<TimelineTransport state={createPlaybackState({ duration: 3 })} timeline={createTimelineState({ duration: 3, fps: 30, width: 400 })}
  fps={30} locked={false} playback={vi.fn()} operation={vi.fn()} />, { wrapper: StudioThemeProvider });
 expect(screen.queryByRole('button', { name: '播放倍速' })).toBeNull();
});

it('presents the five real-time speeds in slow-to-fast order, highlights non-1x states, and exits sequential mode cleanly', async () => {
 const changes: PreviewPlaybackMode[] = [];
 function Harness({ initial = 1 }: { initial?: PreviewPlaybackMode }) {
  const [mode, setMode] = useState<PreviewPlaybackMode>(initial);
  return <TimelineTransport state={createPlaybackState({ duration: 3 })} timeline={createTimelineState({ duration: 3, fps: 30, width: 400 })}
   fps={30} locked={false} playback={vi.fn()} operation={vi.fn()}
   playbackMode={mode} onPlaybackModeChange={next => { changes.push(next); setMode(next); }} />;
 }
 const view = render(<Harness />, { wrapper: StudioThemeProvider });
 const trigger = screen.getByRole('button', { name: '播放倍速' });
 const play = screen.getByRole('button', { name: '播放时间线' });
 const zoom = screen.getByRole('button', { name: '缩小时间轴' }).closest('.studio-timeline-zoom-controls');
 expect(play.nextElementSibling?.classList.contains('studio-transport-divider')).toBe(true);
 expect(trigger.nextElementSibling).toBe(zoom);
 expect(trigger.textContent).toBe('1×');
 expect(trigger.hasAttribute('data-active')).toBe(false);

 fireEvent.click(trigger);
 const group = screen.getByRole('radiogroup', { name: '播放倍速' });
 const radios = within(group).getAllByRole('radio');
 expect(radios.map(item => item.textContent)).toEqual(['0.5×', '1×', '1.5×', '2×', '3×']);
 expect(radios[1].getAttribute('aria-checked')).toBe('true');

 // Arrow key navigation moves focus horizontally across options without closing the popover.
 radios[1].focus();
 fireEvent.keyDown(radios[1], { key: 'ArrowRight' });
 expect(document.activeElement).toBe(radios[2]);
 fireEvent.keyDown(radios[2], { key: 'Home' });
 expect(document.activeElement).toBe(radios[0]);

 // Selecting 0.5x highlights the trigger and closes the popover.
 fireEvent.click(radios[0]);
 expect(changes).toEqual([0.5]);
 expect(screen.queryByRole('radiogroup', { name: '播放倍速' })).toBeNull();
 expect(trigger.textContent).toBe('0.5×');
 expect(trigger.hasAttribute('data-active')).toBe(true);

 // English locale translates labels cleanly.
 act(() => setLocale('en'));
 expect(screen.getByRole('button', { name: 'Playback speed' }).textContent).toBe('0.5×');

 // When sequential mode is active from Preview Settings, the trigger reflects it and opens focus on 1x.
 view.unmount();
 act(() => setLocale('zh-CN'));
 render(<Harness initial="sequential" />, { wrapper: StudioThemeProvider });
 const seqTrigger = screen.getByRole('button', { name: '播放倍速' });
 expect(seqTrigger.textContent).toBe('逐帧');
 expect(seqTrigger.hasAttribute('data-active')).toBe(true);
 fireEvent.click(seqTrigger);
 const seqRadios = within(screen.getByRole('radiogroup', { name: '播放倍速' })).getAllByRole('radio');
 expect(seqRadios.every(item => item.getAttribute('aria-checked') === 'false')).toBe(true);
 expect(document.activeElement).toBe(seqRadios[1]);
 fireEvent.click(screen.getByRole('radio', { name: '2×' }));
 expect(changes).toEqual([0.5, 2]);
 expect(seqTrigger.textContent).toBe('2×');
});

it('focuses the active speed radio with a single Tab stop, restores focus on Escape, and stays closed after lock/unlock', async () => {
 function Harness({ locked }: { locked: boolean }) {
  const [mode, setMode] = useState<PreviewPlaybackMode>(2);
  return <TimelineTransport state={createPlaybackState({ duration: 3 })} timeline={createTimelineState({ duration: 3, fps: 30, width: 400 })}
   fps={30} locked={locked} playback={vi.fn()} operation={vi.fn()}
   playbackMode={mode} onPlaybackModeChange={setMode} />;
 }
 const view = render(<Harness locked={false} />, { wrapper: StudioThemeProvider });
 const trigger = screen.getByRole('button', { name: '播放倍速' });
 fireEvent.click(trigger);

 const group = screen.getByRole('radiogroup', { name: '播放倍速' });
 const radios = within(group).getAllByRole('radio');
 const active = screen.getByRole('radio', { name: '2×' });
 expect(document.activeElement).toBe(active);
 expect(radios.map(item => item.tabIndex)).toEqual([-1, -1, -1, 0, -1]);

 // Escape closes the popover and returns focus to the trigger button.
 fireEvent.keyDown(active, { key: 'Escape' });
 await waitFor(() => expect(screen.queryByRole('radiogroup', { name: '播放倍速' })).toBeNull());
 expect(document.activeElement).toBe(trigger);

 // Locking while open clears open state so unlocking does not reopen the popover.
 fireEvent.click(trigger);
 expect(screen.getByRole('radiogroup', { name: '播放倍速' })).toBeTruthy();
 view.rerender(<Harness locked={true} />);
 await waitFor(() => expect(screen.queryByRole('radiogroup', { name: '播放倍速' })).toBeNull());
 view.rerender(<Harness locked={false} />);
 expect(screen.queryByRole('radiogroup', { name: '播放倍速' })).toBeNull();
});

it('keeps 240px narrow bar within clientWidth when playback speed is enabled while preserving AI marker priority', () => {
 vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(240);
 vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
  let width = 31;
  if (this.classList.contains('studio-transport-rate')) width = 38;
  if (this.classList.contains('studio-transport-time')) width = 100;
  if (this.classList.contains('studio-transport-markers')) width = this.querySelectorAll('button').length > 1 ? 180 : 90;
  if (this.classList.contains('studio-timeline-zoom-controls')) width = this.hasAttribute('data-compact') ? 31 : 100;
  if (this.classList.contains('studio-transport-divider') || this.classList.contains('studio-transport-hint')) width = 0;
  return width;
 });
 const changes: PreviewPlaybackMode[] = [];
 function Harness() {
  const [mode, setMode] = useState<PreviewPlaybackMode>(1);
  return <div className="studio-transport"><TimelineTransport
   state={createPlaybackState({ duration: 3 })} timeline={createTimelineState({ duration: 3, fps: 30, width: 400 })}
   fps={30} locked={false} playback={vi.fn()} operation={vi.fn()}
   playbackMode={mode} onPlaybackModeChange={next => { changes.push(next); setMode(next); }}
   markers={presentation => <TimeEditingToolbar presentation={presentation} locked={false} addingMarker={false} creationColor="#169cff" pointActive onPointActiveChange={vi.fn()} retimeOpen={false} hasRetimeTarget={false} addMarker={vi.fn()} openMarkerSettings={() => {}} closeRetime={() => {}} addSpeedPoint={() => {}} />}
  /><button>Timeline toggle</button></div>;
 }
 const view = render(<StudioThemeProvider><Harness /></StudioThemeProvider>);
 const bar = view.container.querySelector('.studio-transport') as HTMLElement;
 expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
 expect(screen.getByRole('button', { name: /^AI 标记$/ }).closest('.studio-transport')).toBeTruthy();
 expect(within(bar).queryByRole('button', { name: '播放倍速' })).toBeNull();

 fireEvent.click(screen.getByRole('button', { name: '更多时间线工具' }));
 const menu = screen.getByRole('dialog', { name: '更多时间线工具' });
 expect(within(menu).getByRole('radiogroup', { name: '播放倍速' })).toBeTruthy();
 fireEvent.click(within(menu).getByRole('radio', { name: '2×' }));
 expect(changes).toEqual([2]);
});
