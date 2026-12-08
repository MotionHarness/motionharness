// @vitest-environment jsdom
import {StrictMode} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render} from '@testing-library/react';
import {PageBackground,Threads} from '../src/components/page-background.js';

type RecordedAnimation={
 element:Element;
 keyframes:Keyframe[];
 options:KeyframeAnimationOptions;
 animation:Animation;
 finish:()=>void;
 cancel:ReturnType<typeof vi.fn>;
};

function stubAnimate(){
 const calls:RecordedAnimation[]=[];
 const original=Element.prototype.animate;
 const mock=vi.fn(function(this:Element,keyframes:Keyframe[]|PropertyIndexedKeyframes|null,options?:number|KeyframeAnimationOptions){
  const cancel=vi.fn();
  const handle={
   cancel,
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

function dispatchPointerDown(init:{button?:number;isPrimary?:boolean}={}){
 const event=new MouseEvent('pointerdown',{bubbles:true,button:init.button??0});
 if(init.isPrimary!==undefined){
  Object.defineProperty(event,'isPrimary',{value:init.isPrimary,configurable:true});
 }
 window.dispatchEvent(event);
}

function setDocumentHidden(hidden:boolean){
 Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
}

afterEach(()=>{
 cleanup();
 vi.restoreAllMocks();
 setDocumentHidden(false);
});

it('draws the same centred threads with a few accents on every render, and the grid without threads',()=>{
 const first=render(<PageBackground pattern="threads"/>).container;
 const layer=first.querySelector('[data-slot="page-background"]')!;
 expect(layer.getAttribute('aria-hidden')).toBe('true');
 expect(layer.getAttribute('data-pattern')).toBe('threads');
 const paths=[...layer.querySelectorAll('path')];
 expect(paths).toHaveLength(36);
 expect(paths.filter(path=>path.hasAttribute('data-accent'))).toHaveLength(4);
 const opacities=paths.map(path=>Number(path.getAttribute('opacity')));
 expect(Math.min(...opacities)).toBeGreaterThanOrEqual(.25);
 expect(Math.max(...opacities)-Math.min(...opacities)).toBeGreaterThan(.4);
 const again=render(<PageBackground pattern="threads"/>).container;
 expect([...again.querySelectorAll('path')].map(path=>path.getAttribute('d'))).toEqual(paths.map(path=>path.getAttribute('d')));
 cleanup();
 const grid=render(<PageBackground pattern="grid"/>).container.querySelector('[data-slot="page-background"]')!;
 expect(grid.getAttribute('data-pattern')).toBe('grid');
 expect(grid.querySelector('[data-slot="threads"]')).toBeNull();
});

it('gathers the threads on the requested focus',()=>{
 const middle=(focusX:number)=>{
  const {container}=render(<Threads focusX={focusX} focusY={.5} accents={0}/>);
  const xs=[...container.querySelectorAll('path')].map(path=>{
   const [c1x, , c2x]=path.getAttribute('d')!.split('C')[1]!.split(/\s+/).map(Number);
   return (c1x!+c2x!)/2;
  });
  cleanup();
  return xs.reduce((sum,x)=>sum+x,0)/xs.length/1600;
 };
 expect(middle(.5)).toBeCloseTo(.5,1);
 expect(middle(.7)).toBeGreaterThan(.6);
});

it('renders reactive mode with 36 unaccented base paths, matching geometry, and no ambient pulses',()=>{
 const ambient=render(<PageBackground pattern="threads"/>).container;
 const ambientPaths=[...ambient.querySelectorAll('path')].map(path=>path.getAttribute('d'));
 cleanup();

 const reactive=render(<PageBackground pattern="threads" mode="reactive"/>).container;
 const layer=reactive.querySelector('[data-slot="page-background"]')!;
 expect(layer.getAttribute('data-mode')).toBe('reactive');
 expect(layer.querySelector('[data-slot="threads"]')?.getAttribute('data-mode')).toBe('reactive');
 expect(layer.querySelector('[data-slot="threads-pulses"]')).toBeNull();
 expect(layer.querySelector('[data-slot="threads-signals"]')).not.toBeNull();
 const basePaths=[...layer.querySelectorAll('[data-slot="threads-base"] path')];
 expect(basePaths).toHaveLength(36);
 expect(basePaths.filter(path=>path.hasAttribute('data-accent'))).toHaveLength(0);
 expect(basePaths.map(path=>path.getAttribute('d'))).toEqual(ambientPaths);

 cleanup();
 const grid=render(<PageBackground pattern="grid" mode="reactive"/>).container.querySelector('[data-slot="page-background"]')!;
 expect(grid.getAttribute('data-mode')).toBeNull();
 expect(grid.querySelector('[data-slot="threads"]')).toBeNull();
});

it('fires bidirectional fiber signals on keydown and primary pointerdown and cleans up on finish',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const randomValues=[0,0.2,0.5,0,0.8,0.5];
  let cursor=0;
  vi.spyOn(Math,'random').mockImplementation(()=>randomValues[cursor++]??0);

  const {container}=render(<PageBackground pattern="threads" mode="reactive"/>);
  const signals=container.querySelector('[data-slot="threads-signals"]')!;

  window.dispatchEvent(new KeyboardEvent('keydown',{key:'a'}));
  expect(signals.children).toHaveLength(1);
  expect(signals.children[0]?.getAttribute('data-direction')).toBe('ltr');
  expect(anim.calls).toHaveLength(3);
  expect(anim.calls[0]?.keyframes).toEqual([{strokeDashoffset:'300'},{strokeDashoffset:'-1000'}]);
  expect(anim.calls[1]?.keyframes).toEqual([{strokeDashoffset:'160'},{strokeDashoffset:'-1140'}]);
  expect(anim.calls[2]?.keyframes).toEqual([{strokeDashoffset:'45'},{strokeDashoffset:'-1255'}]);

  now+=100;
  dispatchPointerDown({button:0,isPrimary:true});
  expect(signals.children).toHaveLength(2);
  expect(signals.children[1]?.getAttribute('data-direction')).toBe('rtl');
  expect(anim.calls).toHaveLength(6);
  expect(anim.calls[3]?.keyframes).toEqual([{strokeDashoffset:'-1000'},{strokeDashoffset:'300'}]);
  expect(anim.calls[4]?.keyframes).toEqual([{strokeDashoffset:'-1000'},{strokeDashoffset:'300'}]);
  expect(anim.calls[5]?.keyframes).toEqual([{strokeDashoffset:'-1000'},{strokeDashoffset:'300'}]);

  anim.calls[0]?.finish();
  expect(signals.children).toHaveLength(1);
  anim.calls[3]?.finish();
  expect(signals.children).toHaveLength(0);
 }finally{
  anim.restore();
 }
});

it('ignores repeat keys, modifier keys, secondary pointers, non-left clicks, throttle bursts, concurrency overflow, and hidden tab',()=>{
 const anim=stubAnimate();
 try{
  let now=1000;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const {container}=render(<PageBackground pattern="threads" mode="reactive"/>);
  const signals=container.querySelector('[data-slot="threads-signals"]')!;

  window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',repeat:true}));
  for(const key of ['Shift','Control','Alt','AltGraph','Meta','CapsLock']){
   window.dispatchEvent(new KeyboardEvent('keydown',{key}));
  }
  dispatchPointerDown({button:2,isPrimary:true});
  dispatchPointerDown({button:1,isPrimary:true});
  dispatchPointerDown({button:0,isPrimary:false});
  expect(signals.children).toHaveLength(0);
  expect(anim.calls).toHaveLength(0);

  now+=20;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'k'}));
  expect(signals.children).toHaveLength(1);

  now+=50;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'j'}));
  expect(signals.children).toHaveLength(1);

  for(let i=0;i<8;i+=1){
   now+=100;
   window.dispatchEvent(new KeyboardEvent('keydown',{key:'x'}));
  }
  expect(signals.children).toHaveLength(6);

  anim.calls[0]?.finish();
  expect(signals.children).toHaveLength(5);

  now+=100;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'y'}));
  expect(signals.children).toHaveLength(6);

  setDocumentHidden(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(signals.children).toHaveLength(0);

  now+=100;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'z'}));
  expect(signals.children).toHaveLength(0);
 }finally{
  anim.restore();
 }
});

it('respects prefers-reduced-motion including live changes, StrictMode double-mount, and unmount cleanup',()=>{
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

  const reduced=render(<PageBackground pattern="threads" mode="reactive"/>);
  const reducedSignals=reduced.container.querySelector('[data-slot="threads-signals"]')!;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'a'}));
  expect(reducedSignals.children).toHaveLength(0);
  expect(anim.calls).toHaveLength(0);

  setReduced(false);
  now+=100;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'d'}));
  expect(reducedSignals.children).toHaveLength(1);
  expect(anim.calls).toHaveLength(3);

  setReduced(true);
  expect(reducedSignals.children).toHaveLength(0);
  expect(anim.calls[0]?.cancel).toHaveBeenCalled();

  now+=100;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'e'}));
  dispatchPointerDown({button:0,isPrimary:true});
  expect(reducedSignals.children).toHaveLength(0);
  expect(anim.calls).toHaveLength(3);

  reduced.unmount();
  expect(listeners.size).toBe(0);

  Object.defineProperty(window,'matchMedia',{
   configurable:true,
   writable:true,
   value:originalMatchMedia,
  });

  const strict=render(<StrictMode><PageBackground pattern="threads" mode="reactive"/></StrictMode>);
  const signals=strict.container.querySelector('[data-slot="threads-signals"]')!;
  now+=100;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'b'}));
  expect(signals.children).toHaveLength(1);
  expect(anim.calls).toHaveLength(6);

  strict.unmount();
  expect(anim.calls[3]?.cancel).toHaveBeenCalled();

  now+=100;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'c'}));
  expect(anim.calls).toHaveLength(6);
 }finally{
  Object.defineProperty(window,'matchMedia',{
   configurable:true,
   writable:true,
   value:originalMatchMedia,
  });
  anim.restore();
 }
});
