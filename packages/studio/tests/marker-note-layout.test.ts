import {expect,it} from 'vitest';
import {markerNoteLayout} from '../src/components/markers/marker-note-layout.js';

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
