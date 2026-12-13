import { describe, expect, it } from "vitest";
import type { ListedTimeMarker } from "@motionharness/core/composition-markers";
import { canvasMarkerPresentation } from "../src/studio/canvas-marker-presentation.js";
import { createCanvasMarkerPicker } from "../src/studio/canvas-marker-picker.js";
import { markerNoteLayout } from "../src/components/markers/marker-note-layout.js";

describe("canvas-marker-presentation", () => {
const marker:ListedTimeMarker={id:'point',timeSpace:'project',start:2,label:'Point',anchor:{x:30,y:20},stale:false,occurrences:[{start:2,end:2}]};
it('anticipates a playing marker and animates its dot, line and glass independently around the exact time',()=>{
 expect(canvasMarkerPresentation(marker,1.7,30,true)).toBeUndefined();
 const entry=canvasMarkerPresentation(marker,1.82,30,true)!;
 expect(entry.phase).toBe('enter');expect(entry.dot).not.toBe(entry.stem);expect(entry.stem).not.toBe(entry.glass);expect(entry.interactive).toBe(false);
 expect(canvasMarkerPresentation(marker,2,30,true)).toMatchObject({glass:1,stem:1,dot:1,phase:'hold',interactive:true});
 const exit=canvasMarkerPresentation(marker,2.14,30,true)!;expect(exit.phase).toBe('exit');expect(exit.glass).toBeGreaterThan(exit.dot);
 expect(canvasMarkerPresentation(marker,2.4,30,true)).toBeUndefined();
 expect(marker.start).toBe(2);expect(marker.end).toBeUndefined();
});
it('keeps paused/reduced-motion visibility tied to the real frame and is independent of seek order',()=>{
 expect(canvasMarkerPresentation(marker,1.9,30,false)).toBeUndefined();
 expect(canvasMarkerPresentation(marker,2.01,30,false)?.phase).toBe('still');
 expect(canvasMarkerPresentation(marker,1.9,30,true,true)).toBeUndefined();
 const at=canvasMarkerPresentation(marker,1.86,30,true);
 for(const time of [3,0,2.2])canvasMarkerPresentation(marker,time,30,true);
 expect(canvasMarkerPresentation(marker,1.86,30,true)).toEqual(at);
 expect(canvasMarkerPresentation({...marker,end:4},3,30,true)?.phase).toBe('hold');
});
it('normalizes a reverse drag, keeps a click a point, and cancels without committing a region',()=>{
 const selections:unknown[]=[],capture={hasPointerCapture:()=>false,setPointerCapture(){},releasePointerCapture(){}},picker=createCanvasMarkerPicker(value=>selections.push(value));
 const down={pointerId:1,clientX:200,clientY:100};
 picker.begin(down,capture,{time:2,anchor:{x:100,y:50}});
 picker.move({...down,clientX:100,clientY:50},{x:50,y:25});
 expect(selections.at(-1)).toEqual({x:50,y:25,width:50,height:25});
 expect(picker.finish({...down,clientX:100,clientY:50},{x:50,y:25})?.anchor).toEqual({x:50,y:25,width:50,height:25});
 picker.begin(down,capture,{time:2,anchor:{x:100,y:50}});
 expect(picker.finish({...down,clientX:201,clientY:100},{x:100.5,y:50})?.anchor).toEqual({x:100,y:50});
 picker.begin(down,capture,{time:2,anchor:{x:100,y:50}});picker.cancel();expect(picker.active).toBe(false);expect(selections.at(-1)).toBeUndefined();
});
});

describe("marker-note-layout", () => {
it('keeps notes inside the monitor and their visible leaders on the picked point',()=>{
 for(const areaWidth of [390,1000])for(const x of [8,areaWidth/2,areaWidth-8])for(const y of [8,350,680]){
  const width=Math.min(520,areaWidth-32),height=180;
  const layout=markerNoteLayout({x,y,width,height,areaWidth,areaHeight:700,top:100});
  const left=x+layout.shift-width/2,top=layout.below?y+layout.leader:y-layout.leader-height;
  expect(left).toBeGreaterThanOrEqual(16);expect(left+width).toBeLessThanOrEqual(areaWidth-16);
  expect(top).toBeGreaterThanOrEqual(100);expect(top+height).toBeLessThanOrEqual(684);
  if(!layout.tipHidden)expect(layout.leader).toBeGreaterThanOrEqual(0);
 }
});
it('moves below the point when the growing editor no longer fits above it',()=>{
 const point={x:320,y:240,width:520,areaWidth:640,areaHeight:720,top:100};
 expect(markerNoteLayout({...point,height:100}).below).toBe(false);
 const expanded=markerNoteLayout({...point,height:260});expect(expanded.below).toBe(true);expect(expanded.leader).toBe(12);
});
it('keeps a hovered plate centre when there is room and clamps it at a narrow edge',()=>{
 const point={x:400,y:400,width:520,height:180,areaWidth:1000,areaHeight:700};
 expect(markerNoteLayout({...point,centre:450}).shift).toBe(50);
 const edge=markerNoteLayout({...point,x:8,areaWidth:390,width:358,centre:8});
 expect(8+edge.shift-358/2).toBe(16);
});
it('aligns the timeline note with the toolbar and keeps its leader on the marker',()=>{
 const point={x:400,y:520,width:520,height:100,areaWidth:1000,areaHeight:600,alignBottom:488};
 expect(markerNoteLayout(point)).toEqual({below:false,shift:0,leader:32,tipHidden:false});
 expect(markerNoteLayout({...point,height:180}).leader).toBe(32);
});
});
