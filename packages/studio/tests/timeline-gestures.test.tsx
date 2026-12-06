// @vitest-environment jsdom
import { useMemo, useRef, useState } from 'react';
import {createStandardAudioLayout} from '../src/standard/audio-layout.js';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import type { StandardState } from '@motionharness/core/standard-viewport';
import { CompositionTimeline } from '../src/studio/CompositionTimeline.js';
import { SceneTimeline } from '../src/standard/scene-timeline.js';
import { useStandardAudioEditor } from '../src/standard/useAudioEditor.js';
import { StudioScopeProvider } from '../src/studio/scope.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { applyTimelineOperation, createTimelineState, type TimelineState, type TimelineOperation } from '../src/studio/timeline.js';

const schema = discoverComposition(defineComposition({ id:'navigation', width:400, height:200, duration:10, fps:30,
  component:defineComponent({id:'root',parameters:{},component:()=>null}) }));
const document = createCompositionDocument(schema);
const standard = {generation:'1',document:{revision:0,settings:document.settings,audio:[]}} as unknown as StandardState;
const audio = {cache:undefined,tracks:[],durations:new Map<number,number>(),failed:0};
function Fixture({kind,locked=false}:{kind:'standard'|'pro';locked?:boolean}) {
  const root = useRef<HTMLDivElement>(null);
  const [view,setView] = useState(()=>createTimelineState({...document.settings,width:400,pixelsPerSecond:100,scroll:100}));
  const editor = useStandardAudioEditor({state:standard,locked});
  const audioLayout=useMemo(()=>createStandardAudioLayout(),[]);
  const operation = (operation:TimelineOperation) => setView(view=>applyTimelineOperation(view,operation));
  return <><div data-testid="outside"/><div ref={root} data-mh-studio=""><StudioScopeProvider root={root}><StudioThemeProvider persist={false}>
    <button data-testid="control" onWheel={event=>event.stopPropagation()}>Control</button><input aria-label="Text"/>
    <output data-testid="view">{JSON.stringify(view)}</output>
    {kind==='standard'?<SceneTimeline audioLayout={audioLayout} state={standard} view={view} locked={locked} seek={()=>{}} operation={operation} markers={null} editor={editor} audio={audio}/>
      :<CompositionTimeline document={document} schema={schema} view={view} time={view.time} locked={locked} seek={()=>{}} move={async()=>{}} operation={operation}/>}
  </StudioThemeProvider></StudioScopeProvider></div></>;
}
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(20,0,200,100));
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
const wheel = (target:Element,init:WheelEventInit) => { const event=new WheelEvent('wheel',{bubbles:true,cancelable:true,...init});fireEvent(target,event);return event; };
const gesture = (target:Element|Window,type:string,scale=1) => {const event=new Event(type,{bubbles:true,cancelable:true});Object.assign(event,{scale,clientX:70,clientY:50});fireEvent(target,event);return event;};

it.each(['standard','pro'] as const)('%s zooms at the pointer in local coordinates, keeps ordinary scroll, and pans with Shift',async kind=>{
  const ui=render(<Fixture kind={kind}/>),read=()=>JSON.parse(ui.getByTestId('view').textContent!) as TimelineState;
  const target=ui.container.querySelector('[data-timeline-position]')!;
  const before=read(),anchorTime=(before.scroll+100)/before.pixelsPerSecond;
  expect(wheel(target,{deltaY:30}).defaultPrevented).toBe(false);expect(read()).toEqual(before);
  for(const modifier of ['ctrlKey','metaKey','altKey']){
    const previous=read();expect(wheel(target,{[modifier]:true,deltaY:-3,deltaMode:1,clientX:70}).defaultPrevented).toBe(true);
    expect(read().pixelsPerSecond).toBeCloseTo(previous.pixelsPerSecond*Math.exp(48*.002));
    expect((read().scroll+100)/read().pixelsPerSecond).toBeCloseTo(anchorTime);
  }
  const scroll=read().scroll;expect(wheel(target,{shiftKey:true,deltaY:2,deltaMode:1}).defaultPrevented).toBe(true);
  await waitFor(()=>expect(read().scroll).toBeCloseTo(scroll+32));
});

it.each(['standard','pro'] as const)('%s uses cumulative native pinch once and recovers when it ends outside the timeline',kind=>{
  const ui=render(<Fixture kind={kind}/>),read=()=>JSON.parse(ui.getByTestId('view').textContent!) as TimelineState;
  const target=ui.container.querySelector('[data-timeline-position]')!;
  expect(gesture(target,'gesturestart').defaultPrevented).toBe(true);
  gesture(target,'gesturechange',1.5);gesture(target,'gesturechange',2);
  expect(read().pixelsPerSecond).toBe(200);expect((read().scroll+100)/200).toBe(2);
  wheel(target,{ctrlKey:true,deltaY:-30});expect(read().pixelsPerSecond).toBe(200);
  gesture(window,'gestureend');wheel(target,{metaKey:true,deltaY:-30,clientX:70});expect(read().pixelsPerSecond).toBeGreaterThan(200);
  gesture(target,'gesturestart');fireEvent.blur(window);wheel(target,{ctrlKey:true,deltaY:-30,clientX:70});expect(read().pixelsPerSecond).toBeGreaterThan(200*Math.exp(.06));
});

it('blocks page zoom over chrome, portals and locked surfaces without intercepting ordinary scrolling or neighboring apps',()=>{
  const ui=render(<Fixture kind="standard" locked/>),read=()=>ui.getByTestId('view').textContent;
  const portal=ui.container.querySelector('[data-studio-portal]')!,target=ui.container.querySelector('[data-timeline-position]')!,before=read();
  for(const node of [target,ui.getByTestId('control'),ui.getByLabelText('Text'),portal]){
    expect(wheel(node,{ctrlKey:true,deltaY:-10}).defaultPrevented).toBe(true);
    expect(wheel(node,{metaKey:true,deltaY:-10}).defaultPrevented).toBe(true);
    for(const type of ['gesturestart','gesturechange','gestureend'])expect(gesture(node,type,2).defaultPrevented).toBe(true);
    expect(wheel(node,{deltaY:30}).defaultPrevented).toBe(false);
  }
  expect(read()).toBe(before);
  expect(wheel(ui.getByTestId('outside'),{ctrlKey:true,deltaY:-10}).defaultPrevented).toBe(false);
  const root=ui.container.querySelector('[data-mh-studio]')!;ui.unmount();
  expect(wheel(root,{ctrlKey:true,deltaY:-10}).defaultPrevented).toBe(false);
});
