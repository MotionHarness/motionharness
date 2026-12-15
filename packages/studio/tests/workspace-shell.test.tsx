import { beforeEach, expect, it, vi } from 'vitest';
import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {setLocale} from '@motionharness/core/i18n';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {PreviewSettingsMenu} from '../src/components/canvas/PreviewSettingsMenu.js';
import {TimelineTransport} from '../src/components/timeline/TimelineTransport.js';
import {WorkspaceShell} from '../src/components/workspace/WorkspaceShell.js';
import {readWorkspaceLayout,writeWorkspaceLayout} from '../src/studio/workspace-layout-storage.js';
import {createPlaybackState} from '../src/studio/playback.js';
import {defaultPreviewSettings} from '../src/studio/preview-settings.js';
import {createTimelineState} from '../src/studio/timeline.js';
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class{constructor(private callback:(entries:unknown[])=>void){}observe(){this.callback([]);}unobserve(){}disconnect(){}});vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(1200);vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(800);});
const props={title:'Actual project',saveStatus:'Saved',actions:<button>Export</button>,canvas:()=> <div data-testid="author-frame">Authored frame</div>,inspector:<p>Live parameters</p>,settings:<p>Project settings</p>,history:<p>Checkpoint history</p>,transport:<button>Play</button>,timeline:<p>Keyframe tracks</p>,onThemeChange:()=>{},locked:false};
const annotationToolbar=(active:boolean,change:(active:boolean)=>void,addMarker?:()=>void)=><><button type="button" aria-keyshortcuts="M" onClick={()=>{change(false);addMarker?.();}}>AI 标记</button><button type="button" aria-pressed={active} onClick={()=>change(!active)}>点选标记</button></>;
it('returns to selection when one annotation consumes the tool and can be armed again',()=>{
 function App(){
  const [active,setActive]=useState(false);
  return <><button onClick={()=>setActive(false)}>Marker created</button><WorkspaceShell {...props} markerToolActive={active} onToolChange={tool=>setActive(tool==='markers')} transport={annotationToolbar(active,setActive)}/></>;
 }
 render(<StudioThemeProvider><App/></StudioThemeProvider>);
 expect(document.querySelector('[data-telemetry-id="toolrail.markers"]')).toBeNull();
 const tool=screen.getByRole('button',{name:'点选标记'});
 fireEvent.click(tool);expect(tool.getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'Marker created'}));expect(tool.getAttribute('aria-pressed')).toBe('false');
 expect(screen.getByRole('button',{name:'选择'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(tool);expect(tool.getAttribute('aria-pressed')).toBe('true');
});
it.each(['standard', 'pro'] as const)('remembers a divider reset and follows the new container size on reopening %s', mode => {
 const heightKey = mode === 'standard' ? 'standardTimelineHeight' : 'timelineHeight';
 localStorage.setItem(`mh.studio.layout.${mode}`, JSON.stringify({dockWidth: 400, [heightKey]: 340}));
 const mount = () => render(<StudioThemeProvider><WorkspaceShell {...props} projectType={mode}
   initialLayout={readWorkspaceLayout(mode)} onLayoutChange={layout => writeWorkspaceLayout(mode, layout)}/></StudioThemeProvider>);
 const view = mount();
 for (const label of ['调整时间线高度', '调整设置面板宽度']) {
   const divider = screen.getByRole('separator', {name: label});
   for (let click = 0; click < 2; click++) {
     fireEvent.pointerDown(divider, {button: 0, pointerId: 1});
     fireEvent.pointerUp(divider, {pointerId: 1});
   }
   fireEvent.doubleClick(divider);
   if (label === '调整时间线高度') expect(readWorkspaceLayout(mode).dockWidth).toBe(400);
 }
 expect(readWorkspaceLayout(mode).dockWidth).toBeUndefined();
 expect(readWorkspaceLayout(mode)[heightKey]).toBeUndefined();
 view.unmount();
 vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1100);
 vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
 mount();
 expect(screen.getByRole('separator', {name: '调整设置面板宽度'}).getAttribute('aria-valuenow')).toBe('300');
 expect(screen.getByRole('separator', {name: '调整时间线高度'}).getAttribute('aria-valuenow')).toBe(mode === 'standard' ? '168' : '306');
});

it('keeps the annotation tool through target navigation and closing an annotation dialog',()=>{
 function App(){
  const [active,setActive]=useState(true),[sequence,setSequence]=useState(0);
  return <><button onClick={()=>setSequence(value=>value+1)}>Reveal target</button><div role="dialog"><input aria-label="Note"/></div><WorkspaceShell {...props} markerToolActive={active} onToolChange={tool=>setActive(tool==='markers')} transport={annotationToolbar(active,setActive)} proNavigation={sequence?{instanceId:'target',sequence}:undefined}/></>;
 }
 render(<StudioThemeProvider><App/></StudioThemeProvider>);
 expect(screen.getByRole('button',{name:'点选标记'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'Reveal target'}));
 expect(screen.getByRole('button',{name:'点选标记'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.keyDown(screen.getByRole('textbox',{name:'Note'}),{key:'Escape'});
 expect(screen.getByRole('button',{name:'点选标记'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'选择'}));
 expect(screen.getByRole('button',{name:'点选标记'}).getAttribute('aria-pressed')).toBe('false');
});
it('keeps marker actions available when the timeline collapses, and Escape exits point mode',()=>{
 const add=vi.fn();
 function App(){const [active,setActive]=useState(false);return <WorkspaceShell {...props} quickControls={<p>Quick controls</p>}
  markerToolActive={active} onToolChange={tool=>setActive(tool==='markers')}
  transport={annotationToolbar(active,setActive,add)}/>;}
 render(<StudioThemeProvider><App/></StudioThemeProvider>);
 const point=screen.getByRole('button',{name:'点选标记'}),time=screen.getByRole('button',{name:'AI 标记'});
 fireEvent.click(point);expect(point.getAttribute('aria-pressed')).toBe('true');
 fireEvent.keyDown(point,{key:'Escape'});expect(point.getAttribute('aria-pressed')).toBe('false');
 fireEvent.click(screen.getByRole('button',{name:'收起时间线'}));
 expect(screen.getByRole('button',{name:'AI 标记'})).toBe(time);
 fireEvent.click(point);fireEvent.click(time);expect(add).toHaveBeenCalledTimes(1);expect(point.getAttribute('aria-pressed')).toBe('false');
 expect(time.getAttribute('aria-keyshortcuts')).toBe('M');
 expect(document.querySelector('[data-telemetry-id="toolrail.markers"]')).toBeNull();
});
it('keeps Pro tracks active while opening quick controls and suspends them when collapsed',()=>{
 const timeline=vi.fn((visible:boolean)=><p>{visible?'Visible timeline':'Inactive timeline'}</p>);
 render(<StudioThemeProvider><WorkspaceShell {...props} timeline={timeline} quickControls={<p>Quick controls</p>}/></StudioThemeProvider>);
 expect(timeline).toHaveBeenLastCalledWith(true);
 fireEvent.click(screen.getByRole('button',{name:'自定义控件 CONTROLS'}));expect(timeline).toHaveBeenLastCalledWith(true);
 fireEvent.click(screen.getByRole('button',{name:'收起时间线'}));expect(timeline).toHaveBeenLastCalledWith(false);
 fireEvent.click(screen.getByRole('button',{name:'展开时间线'}));expect(timeline).toHaveBeenLastCalledWith(true);
});
it('preserves the Standard timeline DOM and selection while it is folded',()=>{
 render(<StudioThemeProvider><WorkspaceShell {...props} projectType="standard" standardTimeline={<input aria-label="Audio selection" defaultValue="first clip"/>} compactTimeline={<p>Playback overview</p>}/></StudioThemeProvider>);
 const input=screen.getByRole('textbox',{name:'Audio selection'});fireEvent.change(input,{target:{value:'selected clip'}});
 fireEvent.click(screen.getByRole('button',{name:'收起时间线'}));
 expect(screen.queryByRole('textbox',{name:'Audio selection'})).toBeNull();expect(screen.getByText('Playback overview')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'展开时间线'}));
 expect(screen.getByRole('textbox',{name:'Audio selection'})).toBe(input);expect((input as HTMLInputElement).value).toBe('selected clip');
});
it('folds both panels from the preview gear without losing the previous layout or timeline zoom',async()=>{
 const playback=vi.fn(),layoutChange=vi.fn();
 const timeline=createTimelineState({duration:3,fps:30,width:400,pixelsPerSecond:350});
 const project={width:960,height:540,fps:30};
 render(<StudioThemeProvider><WorkspaceShell {...props} initialLayout={{dockCollapsed:true}} onLayoutChange={layoutChange}
  stageControls={<PreviewSettingsMenu settings={defaultPreviewSettings} change={()=>{}} project={project}
   sequential={false} changeSequential={()=>{}} locked={false}/>}
  transport={timelineOpen=><TimelineTransport state={createPlaybackState({duration:3})} timeline={timeline} timelineOpen={timelineOpen}
   fps={30} locked={false} playback={playback} operation={()=>{}}/>}
  compactTimeline={<p>Playback overview</p>}/></StudioThemeProvider>);
 const zoom=screen.getByRole('slider',{name:'时间线缩放'}).getAttribute('aria-valuenow');
 const frame=screen.getByTestId('author-frame');
 const choose=async(name:string)=>{
  fireEvent.keyDown(screen.getByRole('button',{name:'预览设置'}),{key:'Enter'});
  fireEvent.click(await screen.findByRole('menuitem',{name}));
 };
 await choose('全屏预览');
 expect(screen.getByRole('button',{name:'展开侧栏'}).getAttribute('aria-expanded')).toBe('false');
 expect(screen.getByText('Playback overview')).toBeTruthy();
 expect(screen.queryByRole('slider',{name:'时间线缩放'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'播放时间线'}));
 expect(playback).toHaveBeenCalledWith({type:'play'});
 await choose('退出全屏预览');
 expect(screen.getByRole('button',{name:'展开侧栏'}).getAttribute('aria-expanded')).toBe('false');
 expect(screen.queryByText('Playback overview')).toBeNull();
 expect(screen.getByRole('slider',{name:'时间线缩放'}).getAttribute('aria-valuenow')).toBe(zoom);
 expect(screen.getByTestId('author-frame')).toBe(frame);
 expect(layoutChange).not.toHaveBeenCalled();
});
it('opens quick controls as an ordinary Pro panel without remounting the scene',()=>{
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Custom author controls</p>}/></StudioThemeProvider>);
 const frame=screen.getByTestId('author-frame');
 fireEvent.click(screen.getByRole('button',{name:'自定义控件 CONTROLS'}));expect(screen.getByText('Custom author controls')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'版本 FILES'}));expect(screen.getByText('Checkpoint history')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'自定义控件 CONTROLS'}));expect(screen.getByTestId('author-frame')).toBe(frame);
 expect(screen.getByRole('button',{name:'摄像机 CAM'}).hasAttribute('disabled')).toBe(true);
});
it('remembers resized dimensions while collapsing and reopening the timeline',()=>{
 render(<StudioThemeProvider><WorkspaceShell {...props}/></StudioThemeProvider>);const divider=screen.getByRole('separator',{name:'调整时间线高度'});fireEvent.keyDown(divider,{key:'ArrowUp'});const resized=divider.getAttribute('aria-valuenow');fireEvent.click(screen.getByRole('button',{name:'收起时间线'}));expect(screen.queryByRole('separator',{name:'调整时间线高度'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'展开时间线'}));expect(screen.getByRole('separator',{name:'调整时间线高度'}).getAttribute('aria-valuenow')).toBe(resized);
});
it('returns to global if a source update removes quick controls',()=>{
 const view=render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Quick form</p>}/></StudioThemeProvider>);
 const frame=screen.getByTestId('author-frame');fireEvent.click(screen.getByRole('button',{name:'自定义控件 CONTROLS'}));
 view.rerender(<StudioThemeProvider><WorkspaceShell {...props}/></StudioThemeProvider>);
 expect(screen.getByText('Project settings')).toBeTruthy();expect(screen.queryByText('Quick form')).toBeNull();expect(screen.getByTestId('author-frame')).toBe(frame);
});
it('keeps the Pro project when the restored type controls show an explanation',()=>{
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Simple</p>}/></StudioThemeProvider>);
 const standard=screen.getByRole('button',{name:'标准'});const pro=screen.getByRole('button',{name:'PRO'});expect(pro.getAttribute('aria-pressed')).toBe('true');fireEvent.click(standard);expect(screen.getByRole('main').dataset.mode).toBe('pro');expect(standard.getAttribute('aria-pressed')).toBe('false');
 fireEvent.click(screen.getByRole('button',{name:'自定义控件 CONTROLS'}));expect(screen.getByRole('main').dataset.mode).toBe('pro');
});

it('leaves the current tool open when Escape cancels IME composition',()=>{
 render(<StudioThemeProvider><WorkspaceShell {...props} toolPanels={{assets:<input aria-label="Asset search"/>}}/></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button',{name:'素材'}));
 const input=screen.getByLabelText('Asset search');
 fireEvent.keyDown(input,{key:'Escape',isComposing:true});
 expect(screen.getByLabelText('Asset search')).toBe(input);
 expect(screen.getByRole('button',{name:'素材'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.keyDown(input,{key:'Escape'});
 expect(screen.queryByLabelText('Asset search')).toBeNull();
 expect(screen.getByRole('button',{name:'选择'}).getAttribute('aria-pressed')).toBe('true');
});

it.each([850,1200])('shares collapsed and expanded timeline behavior at %i pixels',width=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(width);
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Quick controls</p>}
   compactTimeline={<div role="slider" aria-label="Playback progress"/>} initialLayout={{timelineCollapsed:true}}/></StudioThemeProvider>);
 expect(screen.getByRole('button',{name:'Play'})).toBeTruthy();
 expect(screen.getByRole('slider',{name:'Playback progress'})).toBeTruthy();
 expect(screen.queryByText('Clip overview')).toBeNull();
 const tracks=screen.queryByText('Keyframe tracks');
 if(tracks)expect(tracks.closest('[style*="display: none"]')).not.toBeNull();
 expect(screen.getByRole('button',{name:'展开时间线'}).closest('.studio-transport')).not.toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'展开时间线'}));
 expect(screen.getByRole('button',{name:'收起时间线'}).closest('.studio-transport')).not.toBeNull();
 expect(screen.queryByRole('slider',{name:'Playback progress'})).toBeNull();
 expect(screen.getByText('Keyframe tracks')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'收起时间线'}));
 expect(screen.getByRole('slider',{name:'Playback progress'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'展开时间线'}).getAttribute('aria-expanded')).toBe('false');
});

it('keeps the Pro timeline open on narrow screens and preserves manual visibility across resizes',()=>{
 let width=320,resize=()=>{};
 const onLayoutChange=vi.fn();
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockImplementation(()=>width);
 vi.stubGlobal('ResizeObserver',class{constructor(private callback:(entries:unknown[])=>void){}observe(element:HTMLElement){this.callback([]);if(element.hasAttribute('data-studio-shell'))resize=()=>this.callback([]);}unobserve(){}disconnect(){}});
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Quick controls</p>} onLayoutChange={onLayoutChange}/></StudioThemeProvider>);
 expect(screen.getByRole('button',{name:'收起时间线'})).toBeTruthy();
 for(const next of [1200,900,600,320,240,1200]){
  act(()=>{width=next;resize();});
  expect(screen.getByRole('button',{name:'收起时间线'}).getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('separator',{name:'调整时间线高度'})).toBeTruthy();
 }
 expect(onLayoutChange).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'收起时间线'}));
 for(const next of [320,1200,390]){
  act(()=>{width=next;resize();});
  expect(screen.getByRole('button',{name:'展开时间线'}).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('separator',{name:'调整时间线高度'})).toBeNull();
 }
 fireEvent.click(screen.getByRole('button',{name:'展开时间线'}));
 for(const next of [1200,390]){act(()=>{width=next;resize();});expect(screen.getByRole('button',{name:'收起时间线'})).toBeTruthy();}
 expect(onLayoutChange).toHaveBeenCalledTimes(2);
});

const putDockAway=()=>{const divider=screen.getByRole('separator',{name:'调整设置面板宽度'});for(let i=0;i<20&&screen.queryByRole('separator',{name:'调整设置面板宽度'});i++)fireEvent.keyDown(divider,{key:'ArrowRight'});};
it('puts the dock away at the screen edge and brings it back from its handle in both modes',()=>{
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Standard controls</p>}/></StudioThemeProvider>);
 const shell=screen.getByRole('main');
 expect(screen.queryByRole('button',{name:'收起侧栏'})).toBeNull();
 for(const mode of ['属性 PROP','自定义控件 CONTROLS']){
  fireEvent.click(screen.getByRole('button',{name:mode}));
  putDockAway();
  expect(shell.getAttribute('data-dock-collapsed')).toBe('true');
  const reopen=screen.getByRole('button',{name:'展开侧栏'});expect(reopen.getAttribute('aria-expanded')).toBe('false');
  expect(window.document.getElementById(reopen.getAttribute('aria-controls')!)).toBeTruthy();
  fireEvent.click(reopen);expect(shell.getAttribute('data-dock-collapsed')).toBe('false');
  expect(screen.getByRole('separator',{name:'调整设置面板宽度'})).toBeTruthy();
 }
});

it.each([700,850])('uses the same compact dock breakpoint at %i pixels in an embedded Studio',width=>{
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(width);
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Standard controls</p>}/></StudioThemeProvider>);
 const shell=screen.getByRole('main');
 expect(shell.getAttribute('data-dock-collapsed')).toBe('true');
 const toggleDock=()=>{fireEvent.click(screen.getByRole('button',{name:shell.getAttribute('data-dock-collapsed')==='true'?'展开侧栏':'收起侧栏'}));};
 toggleDock();expect(shell.getAttribute('data-dock-collapsed')).toBe('false');
 toggleDock();expect(shell.getAttribute('data-dock-collapsed')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'属性 PROP'}));
 toggleDock();expect(shell.getAttribute('data-dock-collapsed')).toBe('false');
 toggleDock();expect(shell.getAttribute('data-dock-collapsed')).toBe('true');
});

it('collapses Standard on entering compact layout without losing the desktop dock preference',()=>{
 let width=1200,resize=()=>{};
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockImplementation(()=>width);
 vi.stubGlobal('ResizeObserver',class{constructor(private callback:(entries:unknown[])=>void){}observe(element:HTMLElement){this.callback([]);if(element.hasAttribute('data-studio-shell'))resize=()=>this.callback([]);}unobserve(){}disconnect(){}});
 render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Standard controls</p>}/></StudioThemeProvider>);
 const shell=screen.getByRole('main');
 expect(shell.getAttribute('data-dock-collapsed')).toBe('false');
 act(()=>{width=596;resize();});
 expect(screen.getByRole('button',{name:'展开侧栏'}).getAttribute('aria-expanded')).toBe('false');
 fireEvent.click(screen.getByRole('button',{name:'展开侧栏'}));
 expect(shell.getAttribute('data-dock-collapsed')).toBe('false');
 act(()=>{width=1200;resize();});
 expect(shell.getAttribute('data-dock-collapsed')).toBe('false');
 act(()=>{width=390;resize();});
 expect(shell.getAttribute('data-dock-collapsed')).toBe('true');
});

it('preserves timeline state across quick-control panels and current props',()=>{
 function Tracks({time}:{time:number}){const [count,setCount]=useState(0);return <button onClick={()=>setCount(n=>n+1)}>Tracks {count} at {time}</button>;}
 const view=render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Simple</p>} timeline={<Tracks time={0}/>}/></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button',{name:'Tracks 0 at 0'}));fireEvent.click(screen.getByRole('button',{name:'自定义控件 CONTROLS'}));
 view.rerender(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Simple</p>} timeline={<Tracks time={2}/>}/></StudioThemeProvider>);
 expect(screen.getByRole('button',{name:'Tracks 1 at 2'})).toBeTruthy();
});

it('opens the PRO property dock and timeline for an explicit navigation request',()=>{
 const view=render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Quick controls</p>} initialLayout={{timelineCollapsed:true,dockCollapsed:true}}/></StudioThemeProvider>);
 expect(screen.getByRole('main').dataset.mode).toBe('pro');
 view.rerender(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Quick controls</p>} initialLayout={{timelineCollapsed:true,dockCollapsed:true}} proNavigation={{request:1}}/></StudioThemeProvider>);
 expect(screen.getByRole('main').dataset.mode).toBe('pro');
 expect(screen.getByRole('separator',{name:'调整时间线高度'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'属性 PROP'}).getAttribute('aria-pressed')).toBe('true');
});
it('opens project settings from the project menu and routes project PRO links to Global',()=>{
 const view=render(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Clip controls</p>}/></StudioThemeProvider>);
 expect(view.container.querySelector('[data-telemetry-id="standard.global-settings"]')).toBeNull();
 fireEvent.keyDown(screen.getByRole('button',{name:'工程菜单'}),{key:'Enter'});
 fireEvent.keyDown(screen.getByRole('menuitem',{name:'当前工程'}),{key:'ArrowRight'});
 fireEvent.click(screen.getByRole('menuitem',{name:'工程设置'}));expect(screen.getByText('Project settings')).toBeTruthy();expect(screen.getByRole('main').dataset.mode).toBe('pro');
 fireEvent.click(screen.getByRole('button',{name:'属性 PROP'}));view.rerender(<StudioThemeProvider><WorkspaceShell {...props} quickControls={<p>Clip controls</p>} proNavigation={{panel:'global',request:1}}/></StudioThemeProvider>);
 expect(screen.getByText('Project settings')).toBeTruthy();expect(screen.queryByText('Live parameters')).toBeNull();
});

it('contains the settings resize target inside the dock and removes it when the dock closes',()=>{
 const view=render(<StudioThemeProvider><WorkspaceShell {...props}/></StudioThemeProvider>);
 const divider=screen.getByRole('separator',{name:'调整设置面板宽度'});
 expect(divider.parentElement).toBe(view.container.querySelector('.studio-right-dock'));
 expect(view.container.querySelector('.studio-workspace-grid > .studio-divider-x')).toBeNull();
 putDockAway();
 expect(screen.queryByRole('separator',{name:'调整设置面板宽度'})).toBeNull();
});

it('places Global before Controls and Properties in Pro and opens Global first when Notes is omitted',()=>{
 const full=render(<StudioThemeProvider><WorkspaceShell {...props} notes={<p>Notes</p>} quickControls={<p>Custom controls</p>}/></StudioThemeProvider>);
 const fullOrder=[...full.container.querySelectorAll<HTMLElement>('.studio-dock-tabs > button')].map(button=>button.dataset.telemetryId);
 expect(fullOrder).toEqual(['dock.notes','dock.global','dock.controls','dock.properties','dock.camera','dock.history']);
 expect(full.container.querySelector('.studio-right-dock')?.getAttribute('data-tab')).toBe('notes');
 cleanup();

 const template=render(<StudioThemeProvider><WorkspaceShell {...props} notes={undefined} quickControls={<p>Custom controls</p>}/></StudioThemeProvider>);
 const templateOrder=[...template.container.querySelectorAll<HTMLElement>('.studio-dock-tabs > button')].map(button=>button.dataset.telemetryId);
 expect(templateOrder).toEqual(['dock.global','dock.controls','dock.properties','dock.camera','dock.history']);
 expect(template.container.querySelector('.studio-right-dock')?.getAttribute('data-tab')).toBe('global');
 expect(screen.getByText('Project settings')).toBeTruthy();
});

it('shows the Standard Parameters tab only when declared, localizes it, and falls back when removed',()=>{
 const baseline=render(<StudioThemeProvider><WorkspaceShell {...props} projectType="standard" notes={<p>Standard notes</p>}/></StudioThemeProvider>);
 const baselineOrder=[...baseline.container.querySelectorAll<HTMLElement>('.studio-dock-tabs > button')].map(button=>button.dataset.telemetryId);
 expect(baselineOrder).toEqual(['dock.notes','dock.history']);
 cleanup();

 const view=render(<StudioThemeProvider><WorkspaceShell {...props} projectType="standard" notes={<p>Standard notes</p>} parameters={<p>Declared parameters</p>}/></StudioThemeProvider>);
 const order=[...view.container.querySelectorAll<HTMLElement>('.studio-dock-tabs > button')].map(button=>button.dataset.telemetryId);
 expect(order).toEqual(['dock.notes','dock.parameters','dock.history']);
 const tab=screen.getByRole('button',{name:'参数 PARAMS'});
 fireEvent.click(tab);
 expect(screen.getByText('Declared parameters')).toBeTruthy();
 expect(view.container.querySelector('.studio-right-dock')?.getAttribute('data-tab')).toBe('properties');

 act(()=>setLocale('en'));
 expect(screen.getByRole('button',{name:'Parameters 参数'}).getAttribute('title')).toBe('Parameters');

 view.rerender(<StudioThemeProvider><WorkspaceShell {...props} projectType="standard" notes={<p>Standard notes</p>} parameters={undefined}/></StudioThemeProvider>);
 const afterOrder=[...view.container.querySelectorAll<HTMLElement>('.studio-dock-tabs > button')].map(button=>button.dataset.telemetryId);
 expect(afterOrder).toEqual(['dock.notes','dock.history']);
 expect(screen.getByText('Standard notes')).toBeTruthy();
 expect(screen.queryByText('Declared parameters')).toBeNull();
});
