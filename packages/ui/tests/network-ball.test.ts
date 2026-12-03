// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createNetworkBall} from '../src/lib/network-ball.js';

let frames:FrameRequestCallback[]=[],reduce=false;
const box=(left:number,top:number,width:number,height:number)=>({left,top,width,height,right:left+width,bottom:top+height,x:left,y:top,toJSON(){}}) as DOMRect;
beforeEach(()=>{
 frames=[];reduce=false;
 const context=new Proxy({},{get:(_,key)=>key==='canvas'?undefined:()=>{},set:()=>true});
 vi.stubGlobal('CanvasRenderingContext2D',class{});
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(context as never);
 vi.spyOn(window,'requestAnimationFrame').mockImplementation(callback=>{frames.push(callback);return frames.length;});
 vi.spyOn(window,'cancelAnimationFrame').mockImplementation(()=>{});
 window.matchMedia=(()=>({matches:reduce,addEventListener(){},removeEventListener(){}})) as never;
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();document.body.replaceChildren();});
const flush=(at:number)=>{const pending=frames;frames=[];pending.forEach(frame=>frame(at));};

function mount(){
 const host=document.createElement('div'),canvas=document.createElement('canvas'),glyph=document.createElement('span'),caret=document.createElement('i'),flight=document.createElement('i');
 host.append(canvas,glyph,caret,flight);document.body.append(host);
 Object.defineProperty(host,'clientWidth',{value:136});Object.defineProperty(host,'clientHeight',{value:136});
 canvas.getBoundingClientRect=()=>box(0,0,136,136);glyph.getBoundingClientRect=()=>box(66,60,4,15);caret.getBoundingClientRect=()=>box(67,53,2,30);
 const ball=createNetworkBall(canvas,{flight,target:kind=>kind==='opening'?caret:glyph});
 return {ball,canvas,glyph,caret,flight};
}

it('waits as a turning ball and folds into the warning glyph, which it hides only while folding',()=>{
 const {ball,canvas,glyph}=mount();
 ball.update('loading',false,false);flush(16);
 expect(canvas.getAttribute('data-motion')).toBe('waiting');expect(canvas.width).toBeGreaterThan(1);
 ball.update('error',false,false);
 expect(glyph.hasAttribute('data-morphing')).toBe(true);
 flush(performance.now()+100);expect(canvas.getAttribute('data-motion')).toBe('error');
 flush(performance.now()+400);
 expect(glyph.hasAttribute('data-morphing')).toBe(false);expect(canvas.getAttribute('data-motion')).toBe('idle');expect(canvas.width).toBe(1);
 ball.destroy();
});

it('opens once into the caret, carrying the flight element, and shows no fold when motion is reduced',()=>{
 const first=mount();
 first.ball.update('loading',false,false);flush(16);
 first.ball.update('normal',true,true);
 expect(first.caret.hasAttribute('data-morphing')).toBe(true);
 flush(performance.now()+700);expect(first.flight.hidden).toBe(false);
 flush(performance.now()+1200);expect(first.flight.hidden).toBe(true);expect(first.caret.hasAttribute('data-morphing')).toBe(false);
 first.ball.update('normal',true,true);expect(first.caret.hasAttribute('data-morphing')).toBe(false);
 first.ball.destroy();document.body.replaceChildren();
 reduce=true;
 const still=mount();
 still.ball.update('loading',false,false);flush(16);still.ball.update('error',false,false);
 expect(still.glyph.hasAttribute('data-morphing')).toBe(false);
 still.ball.destroy();
});
