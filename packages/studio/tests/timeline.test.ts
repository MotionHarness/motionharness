import { expect, it } from 'vitest';
import { createTimelineState, createTimelineController, zoomTimeline, resizeTimeline, timelineTimeToPixel, timelinePixelToTime, timelinePixelDeltaToSeconds, timelineTicks, stepTimelineFrame } from '../src/studio/timeline.js';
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
