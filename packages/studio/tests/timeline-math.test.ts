import { describe, expect, it, vi } from "vitest";
import { createTimelineState, createTimelineController, zoomTimeline, resizeTimeline, timelineTimeToPixel, timelinePixelToTime, timelinePixelDeltaToSeconds, timelineTicks, stepTimelineFrame, applyTimelineOperation } from "../src/studio/timeline.js";
import { createTimelinePan } from "../src/studio/timeline-pan.js";
import { createViewportState, createViewportController, fitViewport, panViewport, projectToViewport, viewportToProject, zoomViewport } from "../src/studio/viewport.js";
import { graphValueTickLabel, panGraphValueRange, zoomGraphValueRange } from "../src/studio/value-graph-viewport.js";
import { snapKeyframeDelta, navigationKeyframes, keyframeSnapTargets } from "../src/studio/keyframe-interaction.js";
import type { DisplayKeyframe } from "../src/studio/keyframe-index.js";

describe("timeline", () => {
it('keeps a visible playhead visible when the curve pane reduces timeline width',()=>{
 const before=createTimelineState({duration:4,fps:30,width:1200,time:.35});
 const after=resizeTimeline(before,900);
 expect(timelineTimeToPixel(after,.35)).toBeGreaterThanOrEqual(0);
 expect(timelineTimeToPixel(after,.35)).toBeLessThanOrEqual(900);
 expect(after.time).toBe(.35);expect(after.pixelsPerSecond).toBe(before.pixelsPerSecond);
});
it('zooms around an anchored time and preserves the center on resize except at boundaries',()=>{
 const initial=createTimelineState({duration:4,fps:30,width:400});const zoomed=zoomTimeline(initial,200,100);expect(zoomed.scroll).toBe(100);expect(timelinePixelToTime(zoomed,100)).toBe(1);expect(timelineTimeToPixel(zoomed,2)).toBe(300);expect(timelinePixelDeltaToSeconds(zoomed,50)).toBe(.25);
 const resized=resizeTimeline(zoomed,200);expect(timelinePixelToTime(resized,100)).toBe(timelinePixelToTime(zoomed,200));expect(zoomTimeline(zoomed,1,0).pixelsPerSecond).toBe(100);
});
it('steps to adjacent grid points from on-grid and off-grid times without changing duration',()=>{
 const state=createTimelineState({duration:3,fps:30,width:300,time:.1});expect(stepTimelineFrame(state,1)).toBeCloseTo(4/30);expect(stepTimelineFrame(state,-1)).toBeCloseTo(2/30);
 expect(stepTimelineFrame({...state,time:.017},1)).toBeCloseTo(1/30);expect(stepTimelineFrame({...state,time:.017},-1)).toBe(0);
 expect(stepTimelineFrame({...state,time:3},1)).toBe(3);expect(stepTimelineFrame({...state,time:0},-1)).toBe(0);
 const fractional={...state,fps:30000/1001,time:1001/30000};expect(stepTimelineFrame(fractional,1)).toBeCloseTo(2*1001/30000);
});
it('generates visible second ticks and a frame grid at high zoom with bounded output',()=>{
 const state=createTimelineState({duration:10,fps:30,width:600,pixelsPerSecond:3000,scroll:3000});const ticks=timelineTicks(state);expect(ticks[0].time).toBe(1);expect(ticks[0].frame).toBe(30);expect(ticks[1].time).toBeCloseTo(31/30);expect(ticks.every(t=>t.pixel>=-1e-7&&t.pixel<=600+1e-7)).toBe(true);
 const coarse=timelineTicks(createTimelineState({duration:100,fps:60,width:600}));expect(coarse.every(t=>t.frame===undefined)).toBe(true);expect(new Set(coarse.map(t=>t.label)).size).toBe(coarse.length);
 expect(timelineTicks(createTimelineState({duration:10000,fps:60,width:1e6}),.01).length).toBeLessThanOrEqual(1025);
});
it('session operations preserve seconds on FPS change, reject stale writes and isolate viewers',()=>{
 const one=createTimelineController({duration:3,fps:30,width:600}),two=createTimelineController({duration:3,fps:30,width:600});one.dispatch({type:'seek',time:.123});one.dispatch({type:'configure',fps:60});expect(one.read().view.time).toBe(.123);expect(one.read().view.duration).toBe(3);expect(two.read().view.time).toBe(0);
 const saved=one.read();expect(()=>one.dispatch({type:'step',direction:1},0)).toThrow(/changed/);expect(()=>one.dispatch({type:'configure',fps:0})).toThrow();expect(one.read()).toBe(saved);one.dispatch({type:'seek',time:1/3,snap:true});expect(one.read().view.time).toBe(1/3);one.dispose();expect(()=>one.read()).toThrow(/closed/);
});
});

describe("timeline-pan", () => {
it('publishes accumulated horizontal input once per frame and flushes before a gesture',()=>{
 let view=createTimelineState({duration:10,fps:30,width:100,pixelsPerSecond:100});
 let callback:(()=>void)|undefined;
 const operation=vi.fn(op=>{view=applyTimelineOperation(view,op);});
 const pan=createTimelinePan(()=>({view,operation}),{request:fn=>{callback=fn;return 1;},cancel:()=>{callback=undefined;}});
 pan.delta(20);pan.delta(30);pan.delta(-5);expect(operation).not.toHaveBeenCalled();
 callback!();expect(operation).toHaveBeenCalledExactlyOnceWith({type:'scroll',delta:45});expect(view.scroll).toBe(45);
 pan.delta(25);pan.flush();expect(view.scroll).toBe(70);expect(pan.pending()).toBe(false);
 pan.delta(100);pan.cancel();expect(pan.pending()).toBe(false);expect(view.scroll).toBe(70);
});
it('reads the native scrollbar at commit time and clamps each input at the ends',()=>{
 let view=createTimelineState({duration:10,fps:30,width:100,pixelsPerSecond:100}),native=80,locked=false;
 const pan=createTimelinePan(()=>({view,locked,operation:op=>{view=applyTimelineOperation(view,op);}}),{request:()=>1,cancel:()=>{}});
 pan.offset(80,()=>native);native=130;pan.flush();expect(view.scroll).toBe(130);
 expect(pan.nativeCommit(130)).toBe(true);expect(pan.nativeCommit(80)).toBe(false);
 pan.offset(500);pan.delta(1000);pan.delta(-20);pan.flush();expect(view.scroll).toBe(880);
 expect(pan.nativeCommit(880)).toBe(false);
 pan.delta(-1000);pan.delta(15);pan.flush();expect(view.scroll).toBe(15);
 pan.delta(100);locked=true;pan.flush();expect(view.scroll).toBe(15);
});
});

describe("viewport", () => {
it('fits arbitrary content bounds, pans in CSS pixels and inverts project coordinates',()=>{
 const fit=fitViewport({x:-100,y:20,width:1600,height:900},{width:800,height:600},20);
 expect(fit.scale).toBe(.475);const corner=projectToViewport(fit,{x:-100,y:20});expect(corner.x).toBeCloseTo(20);expect(corner.y).toBeCloseTo(86.25);
 const moved=panViewport(fit,{x:35,y:-12});const point={x:400,y:200},screen=projectToViewport(moved,point);expect(viewportToProject(moved,screen).x).toBeCloseTo(point.x);expect(viewportToProject(moved,screen).y).toBeCloseTo(point.y);expect(fit.x).not.toBe(moved.x);
});
it('keeps the cursor anchored even when zoom is clamped, and fit may avoid upscaling',()=>{
 const state=createViewportState({x:30,y:-20,scale:.5}),anchor={x:230,y:80},point=viewportToProject(state,anchor);const zoomed=zoomViewport(state,99,anchor,{min:.1,max:2});expect(zoomed.scale).toBe(2);expect(projectToViewport(zoomed,point)).toEqual(anchor);
 expect(fitViewport({x:0,y:0,width:100,height:100},{width:800,height:600},0,false)).toEqual({x:350,y:250,scale:1});
});
it('isolates viewing sessions, protects versioned updates, and leaves snapshots unchanged on failure',()=>{
 const first=createViewportController(),second=createViewportController();let changes=0;first.subscribe(()=>{changes++;});first.subscribe(()=>{throw new Error('observer');});const original=first.read(), secondOriginal=second.read();
 first.dispatch({type:'pan',delta:{x:10,y:20}},0);expect(first.read().revision).toBe(1);expect(second.read()).toBe(secondOriginal);expect(second.read().view.x).toBe(0);expect(original.view.x).toBe(0);
 const current=first.read();expect(()=>first.dispatch({type:'pan',delta:{x:1,y:0}},0)).toThrow(/changed/);expect(()=>first.dispatch({type:'zoom',scale:0,anchor:{x:0,y:0}})).toThrow(/positive/);expect(first.read()).toBe(current);expect(changes).toBe(1);
 first.dispatch({type:'pan',delta:{x:0,y:0}});expect(first.read()).toBe(current);first.dispose();expect(()=>first.read()).toThrow(/closed/);
});
it('rejects invalid dimensions, padding, non-finite coordinates and reversed limits',()=>{
 expect(()=>fitViewport({x:0,y:0,width:0,height:1},{width:100,height:100})).toThrow();expect(()=>fitViewport({x:0,y:0,width:1,height:1},{width:10,height:10},5)).toThrow();expect(()=>panViewport(createViewportState(),{x:Infinity,y:0})).toThrow();expect(()=>zoomViewport(createViewportState(),2,{x:0,y:0},{min:2,max:1})).toThrow();
});
it('fits inside asymmetric floating-control insets and centres without shifting project coordinates',()=>{
 const content={x:20,y:-30,width:1920,height:1080},view={width:1200,height:800};
 const fit=fitViewport(content,view,{top:40,right:36,bottom:100,left:36});
 expect(fit.scale).toBeCloseTo(1128/1920);
 const topLeft=projectToViewport(fit,{x:content.x,y:content.y});
 expect(topLeft.x).toBeCloseTo(36);expect(topLeft.y).toBeCloseTo(52.75);
 const bottomRight=projectToViewport(fit,{x:1940,y:1050});
 expect(bottomRight.x).toBeCloseTo(1164);expect(bottomRight.y).toBeCloseTo(687.25);
 expect(()=>fitViewport(content,view,{top:40,right:36,bottom:760,left:36})).toThrow(/Padding/);
 expect(()=>fitViewport(content,view,{top:-1,right:0,bottom:0,left:0})).toThrow(/Padding/);
});
});

describe("value-graph-viewport", () => {
it('zooms around a chosen value and pans without changing the scale',()=>{
 const range={min:-100,max:300},zoomed=zoomGraphValueRange(range,4,0);
 expect(zoomed).toEqual({min:-25,max:75});
 expect(panGraphValueRange(zoomed,.5)).toEqual({min:25,max:125});
 expect(zoomGraphValueRange(zoomed,.25,0)).toEqual(range);
});
it('keeps repeated zooms and large wheel inputs finite with a nonzero range',()=>{
 let range={min:1e9-1,max:1e9+1};
 for(let i=0;i<1000;i++)range=zoomGraphValueRange(range,1.5,1e9);
 expect(range.max).toBeGreaterThan(range.min);
 expect(Number.isFinite(range.max-range.min)).toBe(true);
 for(const factor of [0,-1,Infinity,NaN])expect(zoomGraphValueRange(range,factor)).toEqual(range);
 expect(panGraphValueRange(range,Infinity)).toEqual(range);
});
it('keeps small value ticks and close values distinct after zooming',()=>{
 expect(graphValueTickLabel(.00000125,.000001)).toBe('0.00000125');
 const ticks=[1e6,1e6+.0001,1e6+.0002,1e6+.0003,1e6+.0004].map(value=>graphValueTickLabel(value,.0004));
 expect(new Set(ticks).size).toBe(5);
});
});

describe("keyframe-interaction", () => {
const key = (parameter: string, time: number, instanceId = 'layer'): DisplayKeyframe => ({ instanceId, parameter, channel:'parameter', keyframeId: `${instanceId}:${parameter}:${time}`, occurrenceId: `${parameter}:${time}`, localTime: time, time, value: time, easing:'linear' });
it('snaps every selected member by one delta and preserves spacing at boundaries', () => {
  expect(snapKeyframeDelta(.96, [1, 2], [3], 100, 5)).toBe(1);
  expect(snapKeyframeDelta(-1.98, [1, 2], [0], 100, 5)).toBe(-1);
  expect(snapKeyframeDelta(10, [1, 2], [5], 100, 5)).toBe(3);
  expect(snapKeyframeDelta(.96, [1, 2], [3], 100, 5, {bypass:true})).toBe(.96);
  expect(snapKeyframeDelta(.96, [1, 2], [3], 200, 5)).toBe(.96);
});
it('snaps to exact seconds before using the optional frame grid', () => {
  expect(snapKeyframeDelta(.951, [1], [1.953], 100, 5, {frames:30})).toBeCloseTo(.953);
  expect(snapKeyframeDelta(.951, [1], [], 100, 5, {frames:30})).toBeCloseTo(29/30);
  expect(snapKeyframeDelta(.951, [1], [1.953], 100, 5, {frames:30,bypass:true})).toBe(.951);
});
it('excludes every projection of the moved source from snap targets', () => {
  const selected = key('x', 1), repeat = {...selected,time:3,occurrenceId:'repeat'};
  const targets = keyframeSnapTargets([selected,repeat,key('y',2)], [selected], [], 4, 5);
  expect(targets).not.toContain(1);expect(targets).not.toContain(3);expect(targets).toEqual(expect.arrayContaining([0,2,4,5]));
});
it('navigation requires a selected track or layer and ignores out-of-project keys', () => {
  const keys = [key('x',3),key('y',2),key('x',1),key('x',4,'other'),key('x',6)];
  expect(navigationKeyframes(keys,[{instanceId:'layer',parameter:'x'}],[],5).map(k=>k.time)).toEqual([1,3]);
  expect(navigationKeyframes(keys,[],[],5)).toEqual([]);
  expect(navigationKeyframes(keys,[],['other'],5).map(k=>k.time)).toEqual([4]);
});
});
