// @vitest-environment jsdom
import {StrictMode,Suspense,startTransition,useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,render} from '@testing-library/react';
import {PageBackground,Threads} from '../src/components/page-background.js';

type RecordedAnimation={
 element:Element;
 keyframes:Keyframe[];
 options:KeyframeAnimationOptions;
 animation:Animation;
 finish:()=>void;
 cancel:ReturnType<typeof vi.fn>;
 pause:ReturnType<typeof vi.fn>;
 play:ReturnType<typeof vi.fn>;
};

function stubAnimate(){
 const calls:RecordedAnimation[]=[];
 const original=Element.prototype.animate;
 const mock=vi.fn(function(this:Element,keyframes:Keyframe[]|PropertyIndexedKeyframes|null,options?:number|KeyframeAnimationOptions){
  const cancel=vi.fn();
  const pause=vi.fn();
  const play=vi.fn();
  const handle={
   cancel,
   pause,
   play,
   onfinish:null as ((this:Animation,ev:AnimationPlaybackEvent)=>unknown)|null,
   oncancel:null as ((this:Animation,ev:AnimationPlaybackEvent)=>unknown)|null,
  } as unknown as Animation;
  calls.push({
   element:this,
   keyframes:Array.isArray(keyframes)?keyframes:[],
   options:typeof options==='object'&&options!==null?options:{},
   animation:handle,
   finish(){
    handle.onfinish?.call(handle,{} as AnimationPlaybackEvent);
   },
   cancel,
   pause,
   play,
  });
  return handle;
 });
 Element.prototype.animate=mock as unknown as typeof Element.prototype.animate;
 return {
  calls,
  restore(){
   Element.prototype.animate=original;
  },
 };
}

function stubSvgRect(svg:Element,rect:{left:number;top:number;width:number;height:number}){
 vi.spyOn(svg,'getBoundingClientRect').mockReturnValue({
  left:rect.left,
  top:rect.top,
  width:rect.width,
  height:rect.height,
  right:rect.left+rect.width,
  bottom:rect.top+rect.height,
  x:rect.left,
  y:rect.top,
  toJSON(){return {};},
 });
}

function dispatchPointerDown(init:{clientX?:number;clientY?:number;button?:number;isPrimary?:boolean}={}){
 const event=new MouseEvent('pointerdown',{
  bubbles:true,
  button:init.button??0,
  clientX:init.clientX??800,
  clientY:init.clientY??450,
 });
 if(init.isPrimary!==undefined){
  Object.defineProperty(event,'isPrimary',{value:init.isPrimary,configurable:true});
 }
 window.dispatchEvent(event);
}

function setDocumentHidden(hidden:boolean){
 Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
}

function parseCubic(d:string){
 const match=/^M(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)C(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/.exec(d)!;
 const nums=match.slice(1).map(Number);
 return {
  ax:nums[0]!,ay:nums[1]!,
  c1x:nums[2]!,c1y:nums[3]!,
  c2x:nums[4]!,c2y:nums[5]!,
  bx:nums[6]!,by:nums[7]!,
 };
}

function evalCubic(p0:number,p1:number,p2:number,p3:number,t:number){
 const u=1-t;
 return u*u*u*p0+3*u*u*t*p1+3*u*t*t*p2+t*t*t*p3;
}

type TestBounds={minX:number;maxX:number;minY:number;maxY:number};

function clipSegment(a:{x:number;y:number},b:{x:number;y:number},bounds:TestBounds):[number,number]|null{
 const dx=b.x-a.x;
 const dy=b.y-a.y;
 let t0=0;
 let t1=1;
 for(const [p,q] of [[-dx,a.x-bounds.minX],[dx,bounds.maxX-a.x],[-dy,a.y-bounds.minY],[dy,bounds.maxY-a.y]] as const){
  if(p===0){
   if(q<0) return null;
  }else{
   const r=q/p;
   if(p<0){
    if(r>t1) return null;
    if(r>t0) t0=r;
   }else{
    if(r<t0) return null;
    if(r<t1) t1=r;
   }
  }
 }
 return [t0,t1];
}

function closestSegmentDistanceSq(d:string,x:number,y:number,bounds?:TestBounds){
 const c=parseCubic(d);
 const samples=Array.from({length:25},(_,k)=>{
  const t=k/24;
  return {
   x:evalCubic(c.ax,c.c1x,c.c2x,c.bx,t),
   y:evalCubic(c.ay,c.c1y,c.c2y,c.by,t),
  };
 });
 let bestX=samples[0]!.x;
 let bestY=samples[0]!.y;
 let bestD2=Infinity;
 for(let i=0;i<24;i+=1){
  const a=samples[i]!;
  const b=samples[i+1]!;
  let minU=0;
  let maxU=1;
  if(bounds){
   const clipped=clipSegment(a,b,bounds);
   if(!clipped) continue;
   minU=clipped[0];
   maxU=clipped[1];
  }
  const abx=b.x-a.x;
  const aby=b.y-a.y;
  const len2=abx*abx+aby*aby;
  const u=len2>0?Math.max(minU,Math.min(maxU,((x-a.x)*abx+(y-a.y)*aby)/len2)):minU;
  const px=a.x+abx*u;
  const py=a.y+aby*u;
  const dx=px-x;
  const dy=py-y;
  const d2=dx*dx+dy*dy;
  if(d2<bestD2){
   bestD2=d2;
   bestX=px;
   bestY=py;
  }
 }
 return {x:bestX,y:bestY,d2:bestD2};
}

function stubIntersectionObserver(){
 const original=globalThis.IntersectionObserver;
 const instances:Array<{
  callback:IntersectionObserverCallback;
  observed:Element[];
  disconnect:ReturnType<typeof vi.fn>;
  trigger:(isIntersecting:boolean)=>void;
 }>=[];
 class MockIntersectionObserver{
  callback:IntersectionObserverCallback;
  observed:Element[]=[];
  disconnect=vi.fn();
  observe=vi.fn((el:Element)=>{this.observed.push(el);});
  unobserve=vi.fn();
  takeRecords=vi.fn(()=>[]);
  root=null;
  rootMargin='';
  thresholds=[];
  constructor(callback:IntersectionObserverCallback){
   this.callback=callback;
   instances.push({
    callback,
    observed:this.observed,
    disconnect:this.disconnect,
    trigger:(isIntersecting:boolean)=>{
     callback([{isIntersecting} as IntersectionObserverEntry],this as unknown as IntersectionObserver);
    },
   });
  }
 }
 globalThis.IntersectionObserver=MockIntersectionObserver as unknown as typeof IntersectionObserver;
 return {
  instances,
  restore(){
   globalThis.IntersectionObserver=original;
  },
 };
}

afterEach(()=>{
 cleanup();
 vi.useRealTimers();
 vi.restoreAllMocks();
 setDocumentHidden(false);
});

it('renders deterministic neutral base threads without accents or legacy slots, and renders grid without threads',()=>{
 const first=render(<PageBackground pattern="threads"/>).container;
 const layer=first.querySelector('[data-slot="page-background"]')!;
 expect(layer.getAttribute('aria-hidden')).toBe('true');
 expect(layer.getAttribute('data-pattern')).toBe('threads');
 expect(layer.getAttribute('data-mode')).toBeNull();
 expect(layer.querySelector('[data-slot="threads"]')?.getAttribute('data-mode')).toBeNull();
 expect(layer.querySelector('[data-slot="threads-pulses"]')).toBeNull();
 expect(layer.querySelector('[data-slot="threads-signals"]')).toBeNull();
 expect(layer.querySelector('[data-slot="threads-embers"]')).not.toBeNull();
 const paths=[...layer.querySelectorAll('[data-slot="threads-base"] path')];
 expect(paths).toHaveLength(36);
 expect(paths.filter(path=>path.hasAttribute('data-accent'))).toHaveLength(0);
 const opacities=paths.map(path=>Number(path.getAttribute('opacity')));
 expect(Math.min(...opacities)).toBeGreaterThanOrEqual(.25);
 expect(Math.max(...opacities)-Math.min(...opacities)).toBeGreaterThan(.4);
 const again=render(<PageBackground pattern="threads"/>).container;
 expect([...again.querySelectorAll('[data-slot="threads-base"] path')].map(path=>path.getAttribute('d')))
  .toEqual(paths.map(path=>path.getAttribute('d')));
 cleanup();
 const grid=render(<PageBackground pattern="grid"/>).container.querySelector('[data-slot="page-background"]')!;
 expect(grid.getAttribute('data-pattern')).toBe('grid');
 expect(grid.querySelector('[data-slot="threads"]')).toBeNull();
});

it('gathers the threads on the requested focus',()=>{
 const middle=(focusX:number)=>{
  const {container}=render(<Threads focusX={focusX} focusY={.5}/>);
  const xs=[...container.querySelectorAll('[data-slot="threads-base"] path')].map(path=>{
   const [c1x, , c2x]=path.getAttribute('d')!.split('C')[1]!.split(/\s+/).map(Number);
   return (c1x!+c2x!)/2;
  });
  cleanup();
  return xs.reduce((sum,x)=>sum+x,0)/xs.length/1600;
 };
 expect(middle(.5)).toBeCloseTo(.5,1);
 expect(middle(.7)).toBeGreaterThan(.6);
});

it('breathes ambient embers gently around focus, caps at 2 staggered, and pauses off-screen via IntersectionObserver',()=>{
 vi.useFakeTimers();
 const anim=stubAnimate();
 const io=stubIntersectionObserver();
 try{
  vi.spyOn(Math,'random').mockReturnValue(0.5);
  const {container}=render(<Threads focusX={0.7} focusY={0.52} count={30} seed={11}/>);
  const embers=container.querySelector('[data-slot="threads-embers"]')!;
  const defs=container.querySelector('defs')!;

  const ambientGroups=()=>[...embers.querySelectorAll('g[data-kind="ambient"]')];
  expect(ambientGroups()).toHaveLength(1);
  expect(defs.querySelectorAll('radialGradient')).toHaveLength(1);

  const firstGrad=defs.querySelector('radialGradient')!;
  expect(firstGrad.getAttribute('gradientUnits')).toBe('userSpaceOnUse');
  expect(Number(firstGrad.getAttribute('r'))).toBeCloseTo(310,1);
  const stops=[...firstGrad.querySelectorAll('stop')];
  expect(stops.map(s=>[s.getAttribute('offset'),s.getAttribute('data-stop'),s.getAttribute('stop-opacity')])).toEqual([
   ['0%','core','1'],
   ['30%','edge','0.88'],
   ['64%','edge','0.34'],
   ['100%','edge','0'],
  ]);
  for(const path of ambientGroups()[0]!.querySelectorAll('path')){
   expect(path.getAttribute('style')).toBeNull();
   expect(path.getAttribute('stroke')).toBe(`url(#${firstGrad.getAttribute('id')})`);
  }
  expect([...ambientGroups()[0]!.querySelectorAll('path')].map(p=>p.getAttribute('data-layer'))).toEqual(['halo','core']);
  expect(anim.calls[0]?.options.duration).toBe(6400);
  expect(anim.calls[0]?.keyframes).toEqual([
   {opacity:0,offset:0,easing:'cubic-bezier(0.37, 0, 0.63, 1)'},
   {opacity:0.66,offset:0.4,easing:'cubic-bezier(0.37, 0, 0.63, 1)'},
   {opacity:0,offset:1},
  ]);

  vi.advanceTimersByTime(3750);
  expect(ambientGroups()).toHaveLength(2);
  expect(ambientGroups()[1]?.getAttribute('data-thread')).not.toBe(ambientGroups()[0]?.getAttribute('data-thread'));

  vi.advanceTimersByTime(10000);
  expect(ambientGroups()).toHaveLength(2);

  io.instances[0]!.trigger(false);
  expect(anim.calls[0]?.pause).toHaveBeenCalled();
  expect(anim.calls[1]?.pause).toHaveBeenCalled();

  anim.calls[0]?.finish();
  expect(ambientGroups()).toHaveLength(1);
  expect(defs.querySelectorAll('radialGradient')).toHaveLength(1);

  vi.advanceTimersByTime(10000);
  expect(ambientGroups()).toHaveLength(1);

  io.instances[0]!.trigger(true);
  expect(anim.calls[1]?.play).toHaveBeenCalled();
  vi.advanceTimersByTime(3750);
  expect(ambientGroups()).toHaveLength(2);
 }finally{
  io.restore();
  anim.restore();
 }
});

it('lights the nearest thread via 24-segment projection with slice mapping and exact 3.8s ember rhythm',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const {container}=render(<Threads focusX={0.5} focusY={0.5} count={36} seed={3}/>);
  const svg=container.querySelector('svg')!;
  const embers=container.querySelector('[data-slot="threads-embers"]')!;
  const defs=container.querySelector('defs')!;
  const baseDs=[...container.querySelectorAll('[data-slot="threads-base"] path')].map(p=>p.getAttribute('d')!);

  stubSvgRect(svg,{left:100,top:50,width:800,height:900});

  const targetD=baseDs[0]!;
  const c=parseCubic(targetD);
  const midA={x:evalCubic(c.ax,c.c1x,c.c2x,c.bx,6/24),y:evalCubic(c.ay,c.c1y,c.c2y,c.by,6/24)};
  const midB={x:evalCubic(c.ax,c.c1x,c.c2x,c.bx,7/24),y:evalCubic(c.ay,c.c1y,c.c2y,c.by,7/24)};
  const svgX=(midA.x+midB.x)/2;
  const svgY=(midA.y+midB.y)/2;
  const clientX=100+(svgX-400);
  const clientY=50+svgY;

  const expected=baseDs
   .map((d,index)=>({index,...closestSegmentDistanceSq(d,svgX,svgY)}))
   .sort((a,b)=>a.d2-b.d2)[0]!;

  const animBefore=anim.calls.length;
  dispatchPointerDown({clientX,clientY,button:0,isPrimary:true});

  const clickGroups=[...embers.querySelectorAll('g[data-kind="click"]')];
  expect(clickGroups).toHaveLength(1);
  expect(Number(clickGroups[0]!.getAttribute('data-thread'))).toBe(expected.index);

  const clickAnim=anim.calls[animBefore]!;
  expect(clickAnim.options.duration).toBe(3800);
  expect(clickAnim.keyframes).toEqual([
   {opacity:0,offset:0,easing:'cubic-bezier(0.37, 0, 0.63, 1)'},
   {opacity:0.88,offset:0.22,easing:'cubic-bezier(0.42, 0, 0.58, 1)'},
   {opacity:0.88*0.88,offset:0.34,easing:'cubic-bezier(0.37, 0, 0.63, 1)'},
   {opacity:0.88*0.32,offset:0.72,easing:'cubic-bezier(0.37, 0, 0.63, 1)'},
   {opacity:0,offset:1},
  ]);

  const strokeRef=clickGroups[0]!.querySelector('path[data-layer="core"]')!.getAttribute('stroke')!;
  const gid=strokeRef.slice(5,-1);
  const grad=defs.querySelector(`[id="${gid}"]`)!;
  expect(Number(grad.getAttribute('r'))).toBeCloseTo(295,1);
  expect(Number(grad.getAttribute('cx'))).toBeCloseTo(expected.x,0);
  expect(Number(grad.getAttribute('cy'))).toBeCloseTo(expected.y,0);
  expect(Math.hypot(Number(grad.getAttribute('cx'))-svgX,Number(grad.getAttribute('cy'))-svgY)).toBeLessThan(5);
  expect(Math.hypot(Number(grad.getAttribute('cx'))-midA.x,Number(grad.getAttribute('cy'))-midA.y)).toBeGreaterThan(15);
  expect(Math.hypot(Number(grad.getAttribute('cx'))-midB.x,Number(grad.getAttribute('cy'))-midB.y)).toBeGreaterThan(15);

  clickAnim.finish();
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(0);
  expect(defs.querySelector(`[id="${gid}"]`)).toBeNull();
 }finally{
  anim.restore();
 }
});

it('prefers unlit local threads within 220px delta without jumping to distant threads, never interrupts active embers, and respects 50ms debounce and 20 cap',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const {container}=render(<Threads focusX={0.5} focusY={0.5} count={36} seed={3}/>);
  const svg=container.querySelector('svg')!;
  const embers=container.querySelector('[data-slot="threads-embers"]')!;
  const baseDs=[...container.querySelectorAll('[data-slot="threads-base"] path')].map(p=>p.getAttribute('d')!);
  stubSvgRect(svg,{left:0,top:0,width:1600,height:900});

  const clickX=60;
  const clickY=20;
  const viewportBounds:TestBounds={minX:0,maxX:1600,minY:0,maxY:900};
  const ranked=baseDs
   .map((d,index)=>({index,...closestSegmentDistanceSq(d,clickX,clickY,viewportBounds)}))
   .filter(item=>Number.isFinite(item.d2))
   .sort((a,b)=>a.d2-b.d2);
  const best=ranked[0]!;
  const localIndices=ranked.filter(item=>item.d2<=best.d2+220*220).map(item=>item.index);
  const distantIndices=ranked.filter(item=>item.d2>best.d2+220*220).map(item=>item.index);
  expect(localIndices.length).toBeGreaterThanOrEqual(2);
  expect(distantIndices.length).toBeGreaterThan(0);

  const activeClickAnims=new Set<RecordedAnimation>();
  const clickAnims:RecordedAnimation[]=[];
  const picked:number[]=[];
  const finishAnim=(item:RecordedAnimation)=>{
   activeClickAnims.delete(item);
   item.finish();
  };
  for(let k=0;k<localIndices.length+1;k+=1){
   now+=60;
   const before=anim.calls.length;
   dispatchPointerDown({clientX:clickX,clientY:clickY,button:0,isPrimary:true});
   expect(anim.calls.length).toBe(before+1);
   const created=anim.calls[before]!;
   clickAnims.push(created);
   activeClickAnims.add(created);
   picked.push(Number(created.element.getAttribute('data-thread')));
  }

  expect(picked.slice(0,localIndices.length)).toEqual(localIndices);
  expect(picked[localIndices.length]).toBe(best.index);
  for(const idx of picked){
   expect(distantIndices).not.toContain(idx);
  }
  for(const a of activeClickAnims){
   expect(a.cancel).not.toHaveBeenCalled();
  }

  finishAnim(clickAnims[0]!);
  finishAnim(clickAnims[1]!);
  now+=60;
  const beforeRefCountCheck=anim.calls.length;
  dispatchPointerDown({clientX:clickX,clientY:clickY,button:0,isPrimary:true});
  expect(anim.calls.length).toBe(beforeRefCountCheck+1);
  expect(Number(anim.calls[beforeRefCountCheck]!.element.getAttribute('data-thread'))).toBe(localIndices[1]);
  activeClickAnims.add(anim.calls[beforeRefCountCheck]!);

  finishAnim(clickAnims[localIndices.length]!);
  now+=60;
  const beforeBestReleased=anim.calls.length;
  dispatchPointerDown({clientX:clickX,clientY:clickY,button:0,isPrimary:true});
  expect(anim.calls.length).toBe(beforeBestReleased+1);
  expect(Number(anim.calls[beforeBestReleased]!.element.getAttribute('data-thread'))).toBe(best.index);
  activeClickAnims.add(anim.calls[beforeBestReleased]!);

  now+=20;
  const beforeDebounce=anim.calls.length;
  dispatchPointerDown({clientX:clickX,clientY:clickY,button:0,isPrimary:true});
  expect(anim.calls.length).toBe(beforeDebounce);

  const remaining=20-embers.querySelectorAll('g[data-kind="click"]').length;
  for(let k=0;k<remaining;k+=1){
   now+=60;
   const before=anim.calls.length;
   dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
   if(anim.calls.length>before) activeClickAnims.add(anim.calls[before]!);
  }
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(20);

  now+=60;
  const beforeCap=anim.calls.length;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(anim.calls.length).toBe(beforeCap);
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(20);
  for(const a of activeClickAnims){
   expect(a.cancel).not.toHaveBeenCalled();
  }
 }finally{
  anim.restore();
 }
});

it('ignores keyboard events, non-primary pointers, and interactive=false without cancelling active embers',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const view=render(<Threads interactive={false}/>);
  const svg=view.container.querySelector('svg')!;
  const embers=view.container.querySelector('[data-slot="threads-embers"]')!;
  stubSvgRect(svg,{left:0,top:0,width:1600,height:900});

  expect(embers.querySelectorAll('g[data-kind="ambient"]')).toHaveLength(1);

  for(const key of ['a','Enter',' ','Escape','Shift']){
   window.dispatchEvent(new KeyboardEvent('keydown',{key}));
  }
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(0);

  view.rerender(<Threads interactive={true}/>);
  stubSvgRect(svg,{left:0,top:0,width:1600,height:900});

  dispatchPointerDown({clientX:800,clientY:450,button:2,isPrimary:true});
  dispatchPointerDown({clientX:800,clientY:450,button:1,isPrimary:true});
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:false});
  dispatchPointerDown({clientX:-10,clientY:450,button:0,isPrimary:true});
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'k'}));
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(0);

  now+=60;
  const beforeClick=anim.calls.length;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(1);
  const clickAnim=anim.calls[beforeClick]!;

  view.rerender(<Threads interactive={false}/>);
  expect(clickAnim.cancel).not.toHaveBeenCalled();
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(1);

  now+=60;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(1);
 }finally{
  anim.restore();
 }
});

it('clips click hit-testing to the visible sliced SVG bounds and falls back when no thread crosses extreme bounds',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const {container}=render(<Threads focusX={0.5} focusY={0.5} count={36} seed={3}/>);
  const svg=container.querySelector('svg')!;
  const embers=container.querySelector('[data-slot="threads-embers"]')!;
  const defs=container.querySelector('defs')!;
  const baseDs=[...container.querySelectorAll('[data-slot="threads-base"] path')].map(p=>p.getAttribute('d')!);

  stubSvgRect(svg,{left:0,top:0,width:1600,height:240});
  const slicedBounds:TestBounds={minX:0,maxX:1600,minY:330,maxY:570};

  let probe:{svgX:number;svgY:number;unclipped:{index:number};clipped:{index:number;x:number;y:number;d2:number}}|undefined;
  for(const svgY of [331,569]){
   for(let svgX=20;svgX<=1580;svgX+=20){
    const unclipped=baseDs
     .map((d,index)=>({index,...closestSegmentDistanceSq(d,svgX,svgY)}))
     .sort((a,b)=>a.d2-b.d2)[0]!;
    const clipped=baseDs
     .map((d,index)=>({index,...closestSegmentDistanceSq(d,svgX,svgY,slicedBounds)}))
     .filter(item=>Number.isFinite(item.d2))
     .sort((a,b)=>a.d2-b.d2)[0]!;
    if(unclipped.index!==clipped.index){
     probe={svgX,svgY,unclipped,clipped};
     break;
    }
   }
   if(probe) break;
  }
  expect(probe).toBeDefined();

  const clientX=probe!.svgX;
  const clientY=probe!.svgY-slicedBounds.minY;
  dispatchPointerDown({clientX,clientY,button:0,isPrimary:true});
  const clickGroups=[...embers.querySelectorAll('g[data-kind="click"]')];
  expect(clickGroups).toHaveLength(1);
  expect(Number(clickGroups[0]!.getAttribute('data-thread'))).toBe(probe!.clipped.index);
  expect(Number(clickGroups[0]!.getAttribute('data-thread'))).not.toBe(probe!.unclipped.index);

  const gid=clickGroups[0]!.querySelector('path[data-layer="core"]')!.getAttribute('stroke')!.slice(5,-1);
  const grad=defs.querySelector(`[id="${gid}"]`)!;
  const cx=Number(grad.getAttribute('cx'));
  const cy=Number(grad.getAttribute('cy'));
  expect(cx).toBeCloseTo(probe!.clipped.x,0);
  expect(cy).toBeCloseTo(probe!.clipped.y,0);
  expect(cx).toBeGreaterThanOrEqual(slicedBounds.minX-0.1);
  expect(cx).toBeLessThanOrEqual(slicedBounds.maxX+0.1);
  expect(cy).toBeGreaterThanOrEqual(slicedBounds.minY-0.1);
  expect(cy).toBeLessThanOrEqual(slicedBounds.maxY+0.1);

  cleanup();

  const fallbackView=render(<Threads focusX={0.5} focusY={2.5} count={1} seed={1}/>);
  const fallbackSvg=fallbackView.container.querySelector('svg')!;
  const fallbackEmbers=fallbackView.container.querySelector('[data-slot="threads-embers"]')!;
  const onlyD=fallbackView.container.querySelector('[data-slot="threads-base"] path')!.getAttribute('d')!;
  stubSvgRect(fallbackSvg,{left:0,top:0,width:1600,height:1});
  const tinyBounds:TestBounds={minX:0,maxX:1600,minY:449.5,maxY:450.5};
  expect(closestSegmentDistanceSq(onlyD,800,450,tinyBounds).d2).toBe(Infinity);

  now+=60;
  dispatchPointerDown({clientX:800,clientY:0.5,button:0,isPrimary:true});
  const fallbackClicks=[...fallbackEmbers.querySelectorAll('g[data-kind="click"]')];
  expect(fallbackClicks).toHaveLength(1);
  expect(fallbackClicks[0]!.getAttribute('data-thread')).toBe('0');
 }finally{
  anim.restore();
 }
});

it('keeps interactive commits pure during an uncommitted concurrent Suspense transition',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const pending=new Promise<void>(()=>{});
  let triggerTransition!:()=>void;

  function SuspendedChild({suspend}:{suspend:boolean}){
   if(suspend) throw pending;
   return null;
  }

  function Harness(){
   const [suspend,setSuspend]=useState(false);
   triggerTransition=()=>startTransition(()=>setSuspend(true));
   return <Suspense fallback={null}>
    <Threads interactive={!suspend}/>
    <SuspendedChild suspend={suspend}/>
   </Suspense>;
  }

  const {container}=render(<Harness/>);
  const svg=container.querySelector('svg')!;
  const embers=container.querySelector('[data-slot="threads-embers"]')!;
  stubSvgRect(svg,{left:0,top:0,width:1600,height:900});

  act(()=>{triggerTransition();});

  now+=60;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(embers.querySelectorAll('g[data-kind="click"]')).toHaveLength(1);
 }finally{
  anim.restore();
 }
});

it('isolates SVG radialGradient IDs across dual Threads instances via useId',()=>{
 const anim=stubAnimate();
 try{
  const {container}=render(<>
   <Threads className="first"/>
   <Threads className="second"/>
  </>);
  const svgs=[...container.querySelectorAll('svg')];
  expect(svgs).toHaveLength(2);
  stubSvgRect(svgs[0]!,{left:0,top:0,width:1600,height:900});
  stubSvgRect(svgs[1]!,{left:0,top:0,width:1600,height:900});

  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});

  const ids=[...container.querySelectorAll('defs radialGradient')].map(g=>g.getAttribute('id'));
  expect(ids.length).toBeGreaterThanOrEqual(4);
  expect(new Set(ids).size).toBe(ids.length);

  for(const svg of svgs){
   const ownIds=new Set([...svg.querySelectorAll('defs radialGradient')].map(g=>g.getAttribute('id')));
   for(const path of svg.querySelectorAll('[data-slot="threads-embers"] path')){
    const stroke=path.getAttribute('stroke')!;
    expect(stroke.startsWith('url(#')&&stroke.endsWith(')')).toBe(true);
    expect(ownIds.has(stroke.slice(5,-1))).toBe(true);
   }
  }
 }finally{
  anim.restore();
 }
});

it('respects prefers-reduced-motion live changes, visibilitychange hidden, StrictMode double-mount, and unmount cleanup',()=>{
 const anim=stubAnimate();
 const originalMatchMedia=window.matchMedia;
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  let matches=true;
  const listeners=new Set<(event:MediaQueryListEvent)=>void>();
  const mediaList={
   get matches(){return matches;},
   media:'(prefers-reduced-motion: reduce)',
   onchange:null,
   addListener:vi.fn(),
   removeListener:vi.fn(),
   addEventListener:vi.fn((type:string,listener:(event:MediaQueryListEvent)=>void)=>{
    if(type==='change') listeners.add(listener);
   }),
   removeEventListener:vi.fn((type:string,listener:(event:MediaQueryListEvent)=>void)=>{
    if(type==='change') listeners.delete(listener);
   }),
   dispatchEvent:vi.fn(),
  };
  const setReduced=(next:boolean)=>{
   matches=next;
   const event={matches:next,media:mediaList.media} as MediaQueryListEvent;
   for(const listener of [...listeners]) listener(event);
  };
  Object.defineProperty(window,'matchMedia',{
   configurable:true,
   writable:true,
   value:vi.fn((query:string)=>query==='(prefers-reduced-motion: reduce)'?mediaList:{
    matches:false,
    media:query,
    onchange:null,
    addListener:vi.fn(),
    removeListener:vi.fn(),
    addEventListener:vi.fn(),
    removeEventListener:vi.fn(),
    dispatchEvent:vi.fn(),
   }),
  });

  const reduced=render(<PageBackground pattern="threads"/>);
  const reducedSvg=reduced.container.querySelector('svg')!;
  const reducedEmbers=reduced.container.querySelector('[data-slot="threads-embers"]')!;
  const reducedDefs=reduced.container.querySelector('defs')!;
  stubSvgRect(reducedSvg,{left:0,top:0,width:1600,height:900});

  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(reducedEmbers.children).toHaveLength(0);
  expect(reducedDefs.children).toHaveLength(0);
  expect(anim.calls).toHaveLength(0);

  setReduced(false);
  expect(reducedEmbers.querySelectorAll('g[data-kind="ambient"]')).toHaveLength(1);
  now+=60;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(reducedEmbers.querySelectorAll('g[data-kind="click"]')).toHaveLength(1);

  setDocumentHidden(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(reducedEmbers.children).toHaveLength(0);
  expect(reducedDefs.children).toHaveLength(0);
  now+=60;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(reducedEmbers.children).toHaveLength(0);

  setDocumentHidden(false);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(reducedEmbers.querySelectorAll('g[data-kind="ambient"]')).toHaveLength(1);

  setReduced(true);
  expect(reducedEmbers.children).toHaveLength(0);
  expect(reducedDefs.children).toHaveLength(0);

  now+=60;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(reducedEmbers.children).toHaveLength(0);

  reduced.unmount();
  expect(listeners.size).toBe(0);

  Object.defineProperty(window,'matchMedia',{
   configurable:true,
   writable:true,
   value:originalMatchMedia,
  });

  const strict=render(<StrictMode><PageBackground pattern="threads"/></StrictMode>);
  const strictSvg=strict.container.querySelector('svg')!;
  const strictEmbers=strict.container.querySelector('[data-slot="threads-embers"]')!;
  const strictDefs=strict.container.querySelector('defs')!;
  stubSvgRect(strictSvg,{left:0,top:0,width:1600,height:900});
  expect(strictEmbers.querySelectorAll('g[data-kind="ambient"]')).toHaveLength(1);
  expect(strictDefs.children).toHaveLength(1);

  now+=60;
  const beforeStrictClick=anim.calls.length;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(strictEmbers.querySelectorAll('g[data-kind="click"]')).toHaveLength(1);
  const strictClickAnim=anim.calls[beforeStrictClick]!;

  strict.unmount();
  expect(strictClickAnim.cancel).toHaveBeenCalled();

  const afterUnmountCount=anim.calls.length;
  now+=60;
  dispatchPointerDown({clientX:800,clientY:450,button:0,isPrimary:true});
  expect(anim.calls.length).toBe(afterUnmountCount);
 }finally{
  Object.defineProperty(window,'matchMedia',{
   configurable:true,
   writable:true,
   value:originalMatchMedia,
  });
  anim.restore();
 }
});
