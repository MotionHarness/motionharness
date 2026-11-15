import {expect,it} from 'vitest';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import {canvasMarkerPresentation} from '../src/studio/canvas-marker-presentation.js';
import {createCanvasMarkerPicker} from '../src/studio/canvas-marker-picker.js';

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
