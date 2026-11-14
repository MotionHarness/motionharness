// @vitest-environment jsdom
import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useViewportGestures } from "../src/studio/useViewportGestures.js";
import { createViewportGestures } from '../src/studio/viewport-gestures.js';
import { domWorkScene } from '../src/studio/work-scene-dom.js';
import {
  applyViewportOperation,
  type ViewportOperation,
} from "../src/studio/viewport.js";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function Fixture({ changed }: { changed(operation: ViewportOperation): void }) {
  const stage = useRef<HTMLDivElement>(null),
    [viewport, setViewport] = useState({ x: 0, y: 0, scale: 1 });
  const gesture = useViewportGestures({
    stage,
    viewport,
    enabled: true,
    hand: true,
    cancelEdit: () => {},
    change: (operation) => {
      changed(operation);
      setViewport((current) => applyViewportOperation(current, operation));
    },
  });
  return (
    <div ref={stage} data-testid="viewport" {...gesture.handlers}>
      {JSON.stringify(viewport)}
      <input aria-label="input" />
      <div data-studio-canvas-overlay=""><span data-testid="note-background"/></div>
    </div>
  );
}
it("ordinary wheel pans, Ctrl+wheel zooms at pointer, and input wheel remains native", () => {
  const changed = vi.fn();
  render(<Fixture changed={changed} />);
  const element = screen.getByTestId("viewport");
  fireEvent.wheel(element, { deltaX: 12, deltaY: 30 });
  expect(JSON.parse(element.textContent!)).toEqual({
    x: -12,
    y: -30,
    scale: 1,
  });
  fireEvent.wheel(element, {
    ctrlKey: true,
    deltaY: -100,
    clientX: 50,
    clientY: 50,
  });
  const state = JSON.parse(element.textContent!);
  expect(state.scale).toBeGreaterThan(1);
  expect((50 - state.x) / state.scale).toBeCloseTo(62);
  const count = changed.mock.calls.length;
  fireEvent.wheel(screen.getByRole("textbox"), { deltaY: 10 });
  expect(changed).toHaveBeenCalledTimes(count);
});
it("hand drag is a view-only operation and Escape restores the original offset", () => {
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId = 1;
    },
  );
  const changed = vi.fn();
  render(<Fixture changed={changed} />);
  const element = screen.getByTestId("viewport");
  Object.assign(element, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => false,
  });
  fireEvent.pointerDown(element, { button: 0, clientX: 10, clientY: 20 });
  fireEvent.pointerMove(element, { clientX: 60, clientY: 80 });
  expect(JSON.parse(element.textContent!)).toEqual({ x: 50, y: 60, scale: 1 });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(JSON.parse(element.textContent!)).toEqual({ x: 0, y: 0, scale: 1 });
  expect(
    changed.mock.calls.every(([operation]) => operation.type === "pan"),
  ).toBe(true);
});
it('native pinch uses gesture-start scale without also applying synthetic wheel',()=>{
 const changed=vi.fn();render(<Fixture changed={changed}/>);const element=screen.getByTestId('viewport');fireEvent(element,new Event('gesturestart',{bubbles:true,cancelable:true}));const pinch=new Event('gesturechange',{bubbles:true,cancelable:true});Object.assign(pinch,{scale:2,clientX:50,clientY:50});fireEvent(element,pinch);expect(JSON.parse(element.textContent!).scale).toBe(2);const count=changed.mock.calls.length;fireEvent.wheel(element,{ctrlKey:true,deltaY:-30});expect(changed).toHaveBeenCalledTimes(count);fireEvent(element,new Event('gestureend'));fireEvent.wheel(element,{deltaY:10});expect(changed).toHaveBeenCalledTimes(count+1);
});
it('Cmd+wheel uses the same zoom and line units as Ctrl+wheel',()=>{
 const changed=vi.fn();render(<Fixture changed={changed}/>);
 fireEvent.wheel(screen.getByTestId('viewport'),{metaKey:true,deltaY:-3,deltaMode:1,clientX:50,clientY:50});
 expect(changed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({type:'zoom',scale:Math.exp(48*.0024)}));
});

it('leaves scrolling and pinching over the whole note to its own controls',()=>{
 vi.stubGlobal('PointerEvent',class extends MouseEvent {pointerId=1;});
 const changed=vi.fn();render(<Fixture changed={changed}/>);const note=screen.getByTestId('note-background');
 expect(fireEvent.wheel(note,{deltaX:40,deltaY:80})).toBe(true);
 expect(fireEvent.wheel(note,{ctrlKey:true,deltaY:-80})).toBe(true);
 expect(fireEvent(note,new Event('gesturestart',{bubbles:true,cancelable:true}))).toBe(true);
 expect(fireEvent.pointerDown(note,{button:1,clientX:20,clientY:20})).toBe(true);
 expect(changed).not.toHaveBeenCalled();
});

it('the DOM controller preserves CSS coordinates under independent horizontal and vertical scaling',()=>{
 const element=document.createElement('div');document.body.append(element);
 Object.defineProperties(element,{clientWidth:{value:400},clientHeight:{value:200}});
 element.getBoundingClientRect=()=>new DOMRect(50,100,800,600);
 let viewport={x:0,y:0,scale:1};
 const gestures=createViewportGestures(element,{read:()=>({viewport,enabled:true,hand:false}),change:operation=>{viewport=applyViewportOperation(viewport,operation);},cancelEdit:()=>{},scene:domWorkScene});
 try{
  fireEvent.wheel(element,{deltaX:40,deltaY:60});expect(viewport).toEqual({x:-20,y:-20,scale:1});
  fireEvent.wheel(element,{ctrlKey:true,deltaY:-100,clientX:450,clientY:400});
  expect((200-viewport.x)/viewport.scale).toBeCloseTo(220);
  expect((100-viewport.y)/viewport.scale).toBeCloseTo(120);
 }finally{gestures.dispose();element.remove();}
});

it('a lock or lost focus rolls back a drag, releases capture, and disposal removes browser listeners',()=>{
 const element=document.createElement('div');document.body.append(element);
 const release=vi.fn();let captured=false,enabled=true,viewport={x:5,y:8,scale:1};
 Object.assign(element,{setPointerCapture:()=>{captured=true;},hasPointerCapture:()=>captured,releasePointerCapture:()=>{captured=false;release();}});
 const gestures=createViewportGestures(element,{read:()=>({viewport,enabled,hand:true}),change:operation=>{viewport=applyViewportOperation(viewport,operation);},cancelEdit:()=>{},scene:domWorkScene});
 const pointer=(clientX:number,clientY:number)=>Object.assign(new MouseEvent('pointerdown',{button:0,clientX,clientY}),{pointerId:2,pointerType:'mouse'});
 try{
  gestures.pointerDown(pointer(10,20));gestures.pointerMove(pointer(50,80));expect(viewport).toEqual({x:45,y:68,scale:1});
  enabled=false;gestures.update();expect(viewport).toEqual({x:5,y:8,scale:1});expect(release).toHaveBeenCalledTimes(1);
  enabled=true;gestures.pointerDown(pointer(10,20));gestures.pointerMove(pointer(30,40));fireEvent(window,new Event('blur'));
  expect(viewport).toEqual({x:5,y:8,scale:1});expect(release).toHaveBeenCalledTimes(2);
  gestures.dispose();fireEvent.wheel(element,{deltaY:100});expect(viewport).toEqual({x:5,y:8,scale:1});
 }finally{gestures.dispose();element.remove();}
});
