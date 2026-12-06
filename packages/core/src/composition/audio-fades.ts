import type {CompositionSchema} from '@motionharness/sdk';
import {instanceTimeInputRange,type CompositionDocument} from './document.js';

export interface AudioFadeWindow {start:number;end?:number}
/** Clip cuts restrict audibility without restarting their inherited fade envelope. */
export function createAudioFadeReader(document:CompositionDocument,schema:CompositionSchema){
 const original={...document,instances:Object.fromEntries(Object.entries(document.instances).map(([id,instance])=>{
  const window=instance.fadeWindow;if(!window)return [id,instance];
  return [id,{...instance,timing:{start:instance.timing.start+window.start,offset:(instance.timing.offset??0)+window.start,...(window.end===undefined?{}:{duration:window.end-window.start})}}];
 }))};
 return (id:string,mediaId=id):AudioFadeWindow=>{
  const instance=document.instances[id],clock=document.instances[mediaId];
  const inputEnd=instanceTimeInputRange(original,schema,mediaId)?.end;
  return {start:instance.fadeWindow?.start??0,end:instance.fadeWindow?.end??clock.fadeWindow?.end??(!clock.fadeWindow?clock.timing.duration:undefined)??(inputEnd===undefined?undefined:inputEnd-(clock.timing.offset??0))};
 };
}
export function audioFadeGain(elapsed:number,fadeIn:number,fadeOut:number,window:AudioFadeWindow):number{
 const incoming=fadeIn>0?Math.min(1,Math.max(0,(elapsed-window.start)/fadeIn)):1;
 const outgoing=fadeOut>0&&window.end!==undefined?Math.min(1,Math.max(0,(window.end-elapsed)/fadeOut)):1;
 return incoming*outgoing;
}
