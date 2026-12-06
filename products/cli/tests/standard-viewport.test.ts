// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {createStandardViewport, type StandardState} from '../../../packages/core/src/standard/viewport.js';

const state = {generation:'1',styles:[],document:{settings:{width:320,height:180,duration:4,fps:30}}} as unknown as StandardState;
afterEach(()=>{document.body.replaceChildren();vi.useRealTimers();});
it('lowers preview drawing density while retaining logical viewport dimensions and output overrides',async()=>{
 const container=document.createElement('div');document.body.append(container);
 const viewport=createStandardViewport(container,'http://localhost/session',state,undefined,false,.25);
 const preparing=viewport.prepareFrame(0),element=container.querySelector('iframe')!;
 expect(element.style.width).toBe('320px');expect(element.style.height).toBe('180px');
 expect(element.srcdoc).toContain('name="mh-pixel-ratio" content="0.25"');
 Object.assign(element.contentWindow!,{__mhStandard:{prepareFrame:async()=>{},dispose:async()=>{}}});element.dispatchEvent(new Event('load'));await preparing;await viewport.dispose();
 const output=createStandardViewport(container,'http://localhost/session',state,{width:640,height:360},false,.25);
 const rendered=output.prepareFrame(0),frame=container.querySelector('iframe')!;
 expect(frame.srcdoc).toContain('name="mh-pixel-ratio" content="2"');
 Object.assign(frame.contentWindow!,{__mhStandard:{prepareFrame:async()=>{},dispose:async()=>{}}});frame.dispatchEvent(new Event('load'));await rendered;await output.dispose();
});

it('keeps the last complete picture and replaces a timed-out scene before the next seek', async()=>{
  vi.useFakeTimers();
  const container=document.createElement('div');document.body.append(container);
  const viewport=createStandardViewport(container,'http://localhost/session',state,undefined,true);
  const initialize=(prepareFrame:(time:number)=>Promise<void>)=>{
    const element=container.querySelectorAll('iframe')[container.querySelectorAll('iframe').length-1];
    Object.assign(element.contentWindow!,{__mhStandard:{prepareFrame,dispose:async()=>{}}});
    element.dispatchEvent(new Event('load'));
    return element;
  };
  const first=viewport.prepareFrame(0),front=initialize(async()=>{});await first;
  const stuck=viewport.prepareFrame(1.125),failed=initialize(()=>new Promise(()=>{}));
  const rejection=expect(stuck).rejects.toThrow('Scene frame preparation timed out');
  await vi.advanceTimersByTimeAsync(20000);await rejection;
  expect(front.isConnected).toBe(true);expect(front.style.opacity).toBe('1');
  expect(failed.isConnected).toBe(false);
  const seek=viewport.prepareFrame(2.5),next=initialize(async()=>{});await expect(seek).resolves.toBe(true);
  expect(next).not.toBe(failed);expect(next.style.opacity).toBe('1');expect(front.style.opacity).toBe('0');
  await viewport.dispose();expect(container.children).toHaveLength(0);
});

it('settles a pending module initialization when its viewport is disposed',async()=>{
  vi.useFakeTimers();
  const container=document.createElement('div');document.body.append(container);
  const viewport=createStandardViewport(container,'http://localhost/session',state);
  const preparing=viewport.prepareFrame(0);
  const rejected=expect(preparing).rejects.toThrow('Viewport was disposed');
  const element=container.querySelector('iframe')!;
  Object.assign(element.contentWindow!,{__mhMount:new Promise(()=>{})});
  element.dispatchEvent(new Event('load'));
  await viewport.dispose();await rejected;
  expect(container.children).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('uses one persistent visible scene by default and acknowledges only completed work',async()=>{
 const container=document.createElement('div');document.body.append(container);
 const viewport=createStandardViewport(container,'http://localhost/session',state);
 const first=viewport.prepareFrame(0),element=container.querySelector('iframe')!;
 const prepare=vi.fn().mockResolvedValue(undefined),dispose=vi.fn().mockResolvedValue(undefined);
 Object.assign(element.contentWindow!,{__mhStandard:{prepareFrame:prepare,dispose}});element.dispatchEvent(new Event('load'));await first;
 let complete!:()=>void;prepare.mockImplementationOnce(()=>new Promise<void>(resolve=>complete=resolve));
 const next=viewport.prepareFrame(2.5);await Promise.resolve();
 expect(element.style.opacity).toBe('1');expect(container.querySelectorAll('iframe')).toHaveLength(1);
 expect(prepare).toHaveBeenLastCalledWith(2.5,false);complete();await expect(next).resolves.toBe(true);
 await expect(viewport.prepareFrame(1,()=>false)).resolves.toBe(false);
 expect(container.querySelector('iframe')).toBe(element);expect(prepare).toHaveBeenCalledTimes(2);
 let stillCurrent=true;prepare.mockImplementationOnce(()=>new Promise<void>(resolve=>complete=resolve));
 const stale=viewport.prepareFrame(1.5,()=>stillCurrent);await Promise.resolve();
 stillCurrent=false;complete();await expect(stale).resolves.toBe(false);
 expect(container.querySelector('iframe')).toBe(element);expect(prepare).toHaveBeenCalledTimes(3);
 await viewport.dispose();expect(dispose).toHaveBeenCalledOnce();expect(container.children).toHaveLength(0);
});

it('retires a failed single scene before a later request creates its replacement',async()=>{
 const container=document.createElement('div');document.body.append(container);
 const viewport=createStandardViewport(container,'http://localhost/session',state);
 const first=viewport.prepareFrame(0),old=container.querySelector('iframe')!;
 const dispose=vi.fn().mockResolvedValue(undefined),prepare=vi.fn().mockResolvedValue(undefined);
 Object.assign(old.contentWindow!,{__mhStandard:{prepareFrame:prepare,dispose}});old.dispatchEvent(new Event('load'));await first;
 prepare.mockRejectedValueOnce(new Error('drawing failed'));await expect(viewport.prepareFrame(1)).rejects.toThrow('drawing failed');
 expect(old.isConnected).toBe(false);expect(dispose).toHaveBeenCalledOnce();
 const next=viewport.prepareFrame(2),replacement=container.querySelector('iframe')!;
 Object.assign(replacement.contentWindow!,{__mhStandard:{prepareFrame:async()=>{},dispose:async()=>{}}});replacement.dispatchEvent(new Event('load'));
 await expect(next).resolves.toBe(true);expect(container.querySelectorAll('iframe')).toHaveLength(1);expect(replacement.style.opacity).toBe('1');await viewport.dispose();
});
