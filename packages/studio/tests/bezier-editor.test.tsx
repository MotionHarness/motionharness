// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cubicBezier} from '@motionharness/sdk/easing';
import {BezierEditor} from '../src/components/timeline/BezierEditor.js';
beforeEach(()=>{vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId=1;});Object.defineProperty(SVGElement.prototype,'focus',{configurable:true,value:vi.fn()});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();delete (SVGElement.prototype as any).focus;});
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
