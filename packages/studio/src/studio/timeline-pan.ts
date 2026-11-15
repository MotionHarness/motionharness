import type {TimelineState,TimelineOperation} from './timeline.js';

/** Wheel deltas accumulate; native scrollbar input keeps its latest absolute
 * position. Publish once per display frame, with no idle/debounce delay. */
export function createTimelinePan(read:()=>{view:TimelineState;operation?:((operation:TimelineOperation)=>void);locked?:boolean},frames={request:(callback:()=>void)=>requestAnimationFrame(callback),cancel:(id:number)=>cancelAnimationFrame(id)}){
 let frame:number|undefined,target:number|undefined,native:(()=>number)|undefined,last:{scroll:number;native:boolean}|undefined;
 const clamp=(value:number)=>{const {view}=read();return Math.max(0,Math.min(value,Math.max(0,view.duration*view.pixelsPerSecond-view.width)));};
 const cancel=()=>{if(frame!==undefined)frames.cancel(frame);frame=undefined;target=undefined;native=undefined;last=undefined;};
 const flush=()=>{
  if(frame!==undefined)frames.cancel(frame);frame=undefined;
  const fromNative=Boolean(native),offset=native?clamp(native()):target;target=undefined;native=undefined;
  const {view,operation,locked}=read();if(offset!==undefined&&!locked&&operation&&Math.abs(offset-view.scroll)>.01){last={scroll:offset,native:fromNative};operation({type:'scroll',delta:offset-view.scroll});}
 };
 const schedule=()=>{if(frame===undefined)frame=frames.request(flush);};
 return {
  delta(delta:number){if(read().locked)return;target=clamp((native?native():target??read().view.scroll)+delta);native=undefined;schedule();},
  offset(offset:number,readNative?:()=>number){if(read().locked)return;target=clamp(offset);native=readNative;schedule();},
  flush,cancel,pending:()=>frame!==undefined,nativeCommit:(scroll:number)=>Boolean(last?.native&&Math.abs(last.scroll-scroll)<.01),
 };
}
