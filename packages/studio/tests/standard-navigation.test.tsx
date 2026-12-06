// @vitest-environment jsdom
import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {t} from '@motionharness/core/i18n';
import { mountStandardStudio } from '../src/standard/index.js';
import type { mountStandardWorkspace } from '../src/standard/workspace.js';
import type { createPlaybackController } from '../src/studio/playback.js';
const mocks=vi.hoisted(()=>({workspace:undefined as ReturnType<typeof mountStandardWorkspace>|undefined,playback:undefined as ReturnType<typeof createPlaybackController>|undefined,
 previewPlayback:{sequential:false,slow:false,changeSequential:vi.fn()}}));
vi.mock('../src/standard/workspace.js',async importOriginal=>{
  const original=await importOriginal<typeof import('../src/standard/workspace.js')>();
  return {...original,mountStandardWorkspace:(...args:Parameters<typeof mountStandardWorkspace>)=>{mocks.playback=args[4].playback;return mocks.workspace=original.mountStandardWorkspace(...args);}};
});
vi.mock('../src/studio/usePreviewPlayback.js',()=>({usePreviewPlayback:()=>mocks.previewPlayback}));
vi.mock('../src/components/moments/OpeningBall.js',()=>({OpeningBall:()=> <canvas/>}));
vi.mock('@motionharness/core/standard-preview',()=>({createStandardPreview:(_node:unknown,_base:unknown,state:any,callbacks:any)=>({
  setTarget(target:any){callbacks.presented({...target,id:1,buildId:state.buildId,generation:state.generation});},invalidate(){},dispose:async()=>{},
})}));
beforeEach(()=>{
  mocks.previewPlayback.sequential=false;mocks.previewPlayback.slow=false;
  vi.useFakeTimers();vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>0);
  vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,400,200));
  Object.defineProperty(navigator,'sendBeacon',{value:vi.fn(),configurable:true});
  document.head.innerHTML='<meta name="mh-api" content="/api"><meta name="mh-base" content="/base"><meta name="mh-client" content="test">';
  document.body.innerHTML='<div id="root"></div>';
});
afterEach(()=>{act(()=>window.dispatchEvent(new Event('pagehide')));vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();document.head.replaceChildren();document.body.replaceChildren();mocks.workspace=undefined;mocks.playback=undefined;});
async function mount(){
  const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:400,height:200,duration:10,fps:30} as const;
  const state={projectType:'standard',schema:config,buildId:'b',generation:'1',styles:[],sourceCurrent:true,
    uiPreferences:{theme:'dark',previewPerformanceNoticeDismissed:false},document:{version:2,projectType:'standard',revision:1,settings:config,audio:[]}};
  const fetcher=vi.fn(async(url:string,options?:RequestInit)=>{
    if(url.endsWith('studio/preferences')){
      const {previewPerformanceNoticeDismissed}=JSON.parse(String(options?.body));
      state.uiPreferences={...state.uiPreferences,previewPerformanceNoticeDismissed};
      return {ok:true,json:async()=>state.uiPreferences};
    }
    return {ok:true,json:async()=>url.endsWith('agent-sync')?{enabled:false,agents:[]}:url.endsWith('exports/capabilities')?{proRes:false}:url.endsWith('studio/report')?{}:{...state}};
  });
  vi.stubGlobal('fetch',fetcher);
  await act(async()=>{await mountStandardStudio({config,buildId:'b'});await vi.advanceTimersByTimeAsync(0);});
  if(toggle().getAttribute('aria-expanded')==='false')fireEvent.click(toggle());
  return fetcher;
}
const toggle=()=>document.querySelector('.studio-timeline-toggle')!;
const clock=(time:number,playing:boolean)=>act(()=>mocks.workspace!.updatePlayback({time,playing,starting:false}));
const bar=()=>document.querySelector('.studio-standard-timeline .studio-timeline-scrollbar') as HTMLElement;
const scale=()=>{
  const [a,b]=document.querySelectorAll<HTMLElement>('.studio-standard-ruler [data-tick-time]');
  return (parseFloat(b.style.left)-parseFloat(a.style.left))/(Number(b.dataset.tickTime)-Number(a.dataset.tickTime));
};

it('shows the hint above the Standard preview controls and saves dismissal for the project',async()=>{
 const fetcher=await mount();
 const hint=()=>document.querySelector<HTMLElement>('.studio-stage-view [role="note"]');
 act(()=>mocks.playback!.dispatch({type:'play'}));expect(hint()).toBeNull();
 act(()=>mocks.playback!.dispatch({type:'pause'}));
 mocks.previewPlayback.slow=true;mocks.previewPlayback.sequential=true;
 act(()=>mocks.playback!.dispatch({type:'play'}));
 expect(hint()?.textContent).toContain(t('逐帧慢放中 · 监视器右下角齿轮可调整'));
 act(()=>mocks.playback!.dispatch({type:'pause'}));expect(hint()).toBeNull();
 mocks.previewPlayback.sequential=false;
 act(()=>mocks.playback!.dispatch({type:'play'}));
 expect(hint()?.textContent).toContain(t('预览卡顿 · 可在监视器右下角齿轮降低预览分辨率或帧率'));
 fireEvent.click(within(hint()!).getByRole('button',{name:t('关闭预览性能提示')}));
 expect(hint()).toBeNull();
 expect(mocks.playback!.read().view.playing).toBe(true);
 await act(async()=>{});
 expect(fetcher).toHaveBeenCalledWith('/api/studio/preferences',expect.objectContaining({
  body:expect.stringContaining('"previewPerformanceNoticeDismissed":true'),
 }));
 act(()=>mocks.playback!.dispatch({type:'pause'}));
 act(()=>mocks.playback!.dispatch({type:'play'}));
 expect(hint()).toBeNull();
});

it('retries a failed playback from the monitor instead of seeking and retaining the same failure',async()=>{
 await mount();
 act(()=>mocks.playback!.failed(new Error('Audio device unavailable')));
 expect(document.querySelector('[data-monitor-state="error"]')?.textContent).toContain('Audio device unavailable');
 fireEvent.click(document.querySelector('[data-telemetry-id="monitor.retry"]')!);
 await act(async()=>{});
 expect(mocks.playback!.read().view.playing).toBe(true);
 expect(mocks.playback!.read().view.error).toBe('Audio device unavailable');
 act(()=>mocks.playback!.started());
 expect(document.querySelector('[data-monitor-state="error"]')).toBeNull();
});

it('pages the real Standard timeline while playing and preserves its view across paused navigation and collapse',async()=>{
  await mount();act(()=>mocks.workspace!.timelineOperation({type:'zoom',pixelsPerSecond:1000,anchorPixel:0}));
  clock(.3,true);expect(bar().scrollLeft).toBe(0);
  clock(.4,true);expect(bar().scrollLeft).toBe(400);
  clock(1.5,true);expect(bar().scrollLeft).toBe(1200);
  clock(9.9,true);expect(bar().scrollLeft).toBe(9600);
  clock(.1,true);expect(bar().scrollLeft).toBe(0);
  clock(.1,false);act(()=>mocks.workspace!.timelineOperation({type:'scroll',delta:2000}));
  clock(6.5,false);expect(bar().scrollLeft).toBe(2000);
  clock(6.5,true);expect(bar().scrollLeft).toBe(6400);
  fireEvent.click(toggle());clock(7.6,true);
  fireEvent.click(toggle());expect(bar().scrollLeft).toBe(7600);expect(scale()).toBeCloseTo(1000);
  clock(7.6,false);act(()=>mocks.workspace!.timelineOperation({type:'scroll',delta:-1000}));
  fireEvent.click(toggle());clock(3,false);
  fireEvent.click(toggle());expect(bar().scrollLeft).toBe(6600);expect(scale()).toBeCloseTo(1000);
});
it('uses shared timeline keyboard zoom, single-frame stepping and browser zoom guards in the real workspace',async()=>{
  await mount();const ruler=document.querySelector('.studio-standard-ruler')!;
  const before=scale();fireEvent.keyDown(ruler,{key:'=',ctrlKey:true});expect(scale()).toBeCloseTo(before*1.25);
  fireEvent.keyDown(ruler,{key:'-',metaKey:true});expect(scale()).toBeCloseTo(before);
  fireEvent.keyDown(ruler,{key:'+'});fireEvent.keyDown(ruler,{key:'\\'});expect(scale()).toBe(40);
  fireEvent.keyDown(ruler,{key:'ArrowRight'});expect(Number(ruler.getAttribute('aria-valuenow'))).toBeCloseTo(1/30);
  const zoom=new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,deltaY:-100});
  fireEvent(document.querySelector('.studio-topbar')!,zoom);expect(zoom.defaultPrevented).toBe(true);
});

it('the mounted Standard monitor uses cursor-anchored zoom and cancels hand drags with Escape',async()=>{
 await mount();vi.stubGlobal('PointerEvent',class extends MouseEvent {pointerId=1;pointerType='mouse';});
 const monitor=document.querySelector<HTMLElement>('.standard-monitor')!,stage=document.querySelector<HTMLElement>('.standard-stage')!;
 Object.assign(monitor,{setPointerCapture:vi.fn(),hasPointerCapture:()=>false});
 const view=()=>({x:parseFloat(stage.style.left),y:parseFloat(stage.style.top),scale:parseFloat(stage.style.width)/400});
 fireEvent.wheel(monitor,{deltaX:16,deltaY:24});expect(view()).toEqual({x:-16,y:-24,scale:1});
 const before=view();fireEvent.wheel(monitor,{ctrlKey:true,deltaY:-100,clientX:100,clientY:80});const after=view();
 expect((100-after.x)/after.scale).toBeCloseTo((100-before.x)/before.scale);
 expect((80-after.y)/after.scale).toBeCloseTo((80-before.y)/before.scale);
 fireEvent.pointerDown(monitor,{button:1,clientX:10,clientY:20});fireEvent.pointerMove(monitor,{clientX:50,clientY:70});
 expect(view().x).toBeCloseTo(after.x+40);expect(view().y).toBeCloseTo(after.y+50);
 fireEvent.keyDown(monitor,{key:'Escape'});expect(view()).toEqual(after);
});
