import {expect,it,vi} from 'vitest';
import {createTimelinePan} from '../src/studio/timeline-pan.js';
import {applyTimelineOperation,createTimelineState} from '../src/studio/timeline.js';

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
