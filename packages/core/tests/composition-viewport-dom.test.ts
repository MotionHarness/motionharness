// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { relayViewportEvents, viewportBounds, viewportContains, viewportElements, viewportHits, viewportParent } from '../src/composition/viewport-dom.js';
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });
function fixture() {
  const frame = document.createElement('iframe'); frame.dataset.mhCompositionViewport = ''; document.body.append(frame);
  Object.defineProperties(frame, { offsetWidth: { value: 100 }, offsetHeight: { value: 50 } });
  frame.getBoundingClientRect = () => new DOMRect(10, 20, 200, 100);
  const child = frame.contentDocument!.createElement('div'); child.dataset.layer = ''; frame.contentDocument!.body.append(child);
  child.getBoundingClientRect = () => new DOMRect(5, 6, 10, 15);
  return { frame, child };
}
it('maps drawing bounds to the editor without changing child geometry or traversing hidden candidates', () => {
  const { frame, child } = fixture();
  const bounds = viewportBounds(child);
  expect([bounds.x,bounds.y,bounds.width,bounds.height]).toEqual([20,32,20,30]);
  expect(child.getBoundingClientRect().x).toBe(5);
  expect(viewportContains(document.body, child)).toBe(true);
  expect(viewportParent(frame.contentDocument!.documentElement)).toBe(frame);
  expect(viewportElements(document.body, '[data-layer]')).toEqual([child]);
  frame.style.visibility = 'hidden'; expect(viewportElements(document.body, '[data-layer]')).toEqual([]);
});
it('preserves host capture when author handlers stop propagation, using separate host coordinates', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const { frame, child } = fixture(), coordinates: number[][] = [];
  relayViewportEvents(frame);
  frame.addEventListener('pointerdown', event => { const pointer = event as MouseEvent; coordinates.push([pointer.clientX,pointer.clientY]); event.preventDefault(); });
  child.addEventListener('pointerdown', event => { const pointer = event as MouseEvent; coordinates.push([pointer.clientX,pointer.clientY]); event.stopPropagation(); });
  const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });
  child.dispatchEvent(event);
  expect(coordinates).toEqual([[20,32],[5,6]]); expect(event.defaultPrevented).toBe(true);
});
it('inverts nonuniform frame scaling for hit testing and forwards the same host point', () => {
  const { frame, child } = fixture();
  frame.getBoundingClientRect = () => new DOMRect(10, 20, 300, 100);
  const hits = vi.fn(() => [child]);
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [frame] });
  Object.defineProperty(frame.contentDocument!, 'elementsFromPoint', { value: hits });
  const bounds = viewportBounds(child);
  expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([25, 32, 30, 30]);
  expect(viewportHits(document, bounds.x, bounds.y)).toEqual([child, frame]);
  expect(hits).toHaveBeenCalledWith(5, 6);
  relayViewportEvents(frame);
  const forwarded = vi.fn();
  frame.addEventListener('click', event => forwarded((event as MouseEvent).clientX, (event as MouseEvent).clientY));
  child.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 6 }));
  expect(forwarded).toHaveBeenCalledWith(bounds.x, bounds.y);
  Reflect.deleteProperty(document, 'elementsFromPoint');
});
it('relays native pinch scale and host coordinates and cancels the browser default in the frame',()=>{
  const {frame,child}=fixture(),received:Event[]=[];relayViewportEvents(frame);
  for(const type of ['gesturestart','gesturechange','gestureend'])frame.addEventListener(type,event=>{received.push(event);event.preventDefault();});
  for(const type of ['gesturestart','gesturechange','gestureend']){
    const event=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:5,clientY:6});Object.assign(event,{scale:1.5,rotation:0});
    child.dispatchEvent(event);expect(event.defaultPrevented).toBe(true);
    expect(received.at(-1)).toMatchObject({type,clientX:20,clientY:32,scale:1.5});
  }
});
it('blocks browser zoom over author inputs while leaving their text and ordinary wheel events local',()=>{
  const {frame,child}=fixture(),input=frame.contentDocument!.createElement('input');child.append(input);relayViewportEvents(frame);
  const host=vi.fn();frame.addEventListener('wheel',host);frame.addEventListener('keydown',host);
  for(const modifier of ['ctrlKey','metaKey']){
    const zoom=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-20,[modifier]:true});input.dispatchEvent(zoom);expect(zoom.defaultPrevented).toBe(true);
  }
  const scroll=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:20});input.dispatchEvent(scroll);expect(scroll.defaultPrevented).toBe(false);
  input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'a'}));expect(host).not.toHaveBeenCalled();
});
it('keeps composing and AltGraph keys marked when forwarding them to Studio',()=>{
  const {frame,child}=fixture(),received=vi.fn();
  relayViewportEvents(frame);
  frame.addEventListener('keydown',event=>{const key=event as KeyboardEvent;received(key.isComposing,key.getModifierState('AltGraph'));});
  child.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'m',isComposing:true}));
  child.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'@',ctrlKey:true,altKey:true,modifierAltGraph:true}));
  expect(received.mock.calls).toEqual([[true,false],[false,true]]);
});
