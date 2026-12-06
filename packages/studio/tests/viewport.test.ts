import { expect, it } from 'vitest';
import { createViewportState, createViewportController, fitViewport, panViewport, projectToViewport, viewportToProject, zoomViewport } from '../src/studio/viewport.js';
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
