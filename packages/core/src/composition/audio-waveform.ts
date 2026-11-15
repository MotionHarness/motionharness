import type {AudioBinding,VideoBinding,Composition,CompositionSchema} from '@motionharness/sdk';
import {compositionInstanceOwners,compositionTimeRanges,instanceTimeBreakpoints,projectTimeIntervals,isComputedParameter,type CompositionDocument} from './document.js';
import {createAudioSourceClock,isAudioSourceHeld} from './audio-source.js';
import {createAudioFadeReader} from './audio-fades.js';
import {createAudioGainReader} from './audio-gain.js';
import type {CompositionResources} from './resources.js';
type Level={size:number;min:Float32Array;max:Float32Array};
type Pyramid={promise:Promise<Level[]>;abort:AbortController;readers:number;settled:boolean};
const pyramids=new WeakMap<AudioBuffer,Pyramid>();
/** Computed author functions stay in their normal JS realm. Their fallback
 * waveform work yields in short slices; ordinary data runs in the Studio worker. */
async function yieldWaveform(priority='background'){
 const scheduler=(globalThis as unknown as {scheduler?:{postTask(task:()=>void,options:{priority:string}):Promise<void>}}).scheduler;
 if(scheduler?.postTask)await scheduler.postTask(()=>{},{priority});
 else await new Promise<void>(resolve=>setTimeout(resolve,0));
}
function pyramid(buffer:AudioBuffer,signal?:AbortSignal):Promise<Level[]>{
 signal?.throwIfAborted();
 let work=pyramids.get(buffer);
 if(!work){
  const abort=new AbortController(),created:Pyramid={promise:buildPyramid(buffer,abort.signal),abort,readers:0,settled:false};
  created.promise=created.promise.then(levels=>{created.settled=true;return levels;},error=>{created.settled=true;if(pyramids.get(buffer)===created)pyramids.delete(buffer);throw error;});
  pyramids.set(buffer,created);work=created;
 }
 // A cut or mapped job may be cancelled while another consumer still needs
 // the same original. Only the final reader can cancel shared peak work.
 const current=work;current.readers++;
 return new Promise((resolve,reject)=>{
  let released=false;
  const release=()=>{
   if(released)return false;released=true;signal?.removeEventListener('abort',cancel);current.readers--;
   if(!current.readers&&!current.settled){current.abort.abort();if(pyramids.get(buffer)===current)pyramids.delete(buffer);}
   return true;
  };
  const cancel=()=>{if(release())reject(signal!.reason);};
  signal?.addEventListener('abort',cancel,{once:true});
  void current.promise.then(levels=>{if(release())resolve(levels);},error=>{if(release())reject(error);});
  if(signal?.aborted)cancel();
 });
}
async function buildPyramid(buffer:AudioBuffer,signal:AbortSignal):Promise<Level[]>{
 const planes=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i)),count=Math.ceil(buffer.length/16);
 const min=new Float32Array(count),max=new Float32Array(count);
 let slice=performance.now();
 for(let bin=0;bin<count;bin++){if(bin%2048===0){signal?.throwIfAborted();if(performance.now()-slice>=4){await yieldWaveform();slice=performance.now();}}let low=0,high=0;for(let i=bin*16;i<Math.min(buffer.length,(bin+1)*16);i++)for(const channel of planes){low=Math.min(low,channel[i]);high=Math.max(high,channel[i]);}min[bin]=low;max[bin]=high;}
 const result=[{size:16,min,max}];
 while(result.at(-1)!.min.length>1){const previous=result.at(-1)!,count=Math.ceil(previous.min.length/2),min=new Float32Array(count),max=new Float32Array(count);for(let i=0;i<count;i++){if(i%4096===0){signal?.throwIfAborted();if(performance.now()-slice>=4){await yieldWaveform();slice=performance.now();}}min[i]=Math.min(previous.min[i*2],previous.min[i*2+1]??0);max[i]=Math.max(previous.max[i*2],previous.max[i*2+1]??0);}result.push({size:previous.size*2,min,max});}
 return result;
}
function bounds(buffer:AudioBuffer,levels:Level[],a:number,b:number):[number,number]{
 let start=Math.max(0,Math.floor(Math.min(a,b)*buffer.sampleRate)),end=Math.min(buffer.length,Math.ceil(Math.max(a,b)*buffer.sampleRate)+1),low=0,high=0;
 if(end<=start)return [0,0];
 // Use aligned complete bins and exact edge samples, so a transient outside
 // the displayed source interval never leaks in from a neighboring peak bin.
 while(start<end){const level=levels.findLast(level=>start%level.size===0&&start+level.size<=end);
  if(level){const i=start/level.size;low=Math.min(low,level.min[i]);high=Math.max(high,level.max[i]);start+=level.size;}
  else{for(let channel=0;channel<buffer.numberOfChannels;channel++){const value=buffer.getChannelData(channel)[start];low=Math.min(low,value);high=Math.max(high,value);}start++;}
 }
 return [low,high];
}
const stepBuffer=new ArrayBuffer(8),stepFloat=new Float64Array(stepBuffer),stepInt=new BigUint64Array(stepBuffer);
function beside(value:number,up:boolean){if(value===0)return up?Number.MIN_VALUE:-Number.MIN_VALUE;stepFloat[0]=value;stepInt[0]+=((value>0)===up)?1n:-1n;return stepFloat[0];}

/** Original-media peaks, shared by every cut and constant gain/rate edit. The
 * original samples are consulted only at bin edges, preserving transients at
 * arbitrarily high zoom without a second project-time sample array. */
export interface AudioSourceWaveform {sampleRate:number;length:number;duration:number;levels:Level[]}
export async function audioSourceWaveform(buffer:AudioBuffer,signal?:AbortSignal):Promise<AudioSourceWaveform>{
 signal?.throwIfAborted();const levels=await pyramid(buffer,signal);signal?.throwIfAborted();
 return {sampleRate:buffer.sampleRate,length:buffer.length,duration:buffer.duration,levels};
}
export function canReadAudioSourceWaveform(document:CompositionDocument,schema:CompositionSchema,id:string):boolean{
 const instance=document.instances[id],binding=schema.components[instance.componentId].audio;if(!binding)return false;
 const owners=compositionInstanceOwners(document,schema),mediaId=instance.linkedVideo?owners.get(id)!:id,media=document.instances[mediaId];
 const mediaBinding=instance.linkedVideo?schema.components[media.componentId].video!:binding;
 const dynamic=(item:typeof instance,roles:AudioBinding|VideoBinding)=>Object.entries(roles).some(([role,field])=>field&&!['pan','pitchMode'].includes(role)&&(item.tracks[field]||isComputedParameter(item,schema,field)));
 if(dynamic(instance,binding)||dynamic(media,mediaBinding))return false;
 if([binding.fadeIn,binding.fadeOut].some(field=>field&&Number(instance.values[field])>0))return false;
 for(let at:string|undefined=id;at;at=owners.get(at))if(document.instances[at].timeRemap)return false;
 return true;
}
type PeakContext={source:ReturnType<typeof createAudioSourceClock>;buffer:AudioBuffer;levels:Level[];mediaDuration:number;gain:ReturnType<typeof createAudioGainReader>;constantGain?:number};
function sourceIntervalPeaks(buffer:AudioBuffer,levels:Level[],from:number,to:number,mediaDuration:number,loop:boolean,amplitude:number):[number,number]{
 const ranges:[number,number][]=[];
 if(loop){const ar=from%mediaDuration,br=to%mediaDuration,a=ar<0?ar+mediaDuration:ar,b=br<0?br+mediaDuration:br;
  if(Math.abs(to-from)>=mediaDuration)ranges.push([0,mediaDuration]);
  else if(Math.floor(from/mediaDuration)!==Math.floor(to/mediaDuration))ranges.push(from<to?[a,mediaDuration]:[0,a],from<to?[0,b]:[b,mediaDuration]);
  else ranges.push([a,b]);
 }else ranges.push([from,to]);
 let low=0,high=0;for(const [a,b] of ranges){const peak=bounds(buffer,levels,a,b);low=Math.min(low,peak[0]*amplitude);high=Math.max(high,peak[1]*amplitude);}
 return [low,high];
}
function intervalPeaks({source,buffer,levels,mediaDuration,gain,constantGain}:PeakContext,points:number[]):[number,number]{
 let low=0,high=0;
 for(let i=1;i<points.length;i++){
  const x=beside(points[i-1],true),y=beside(points[i],false),clock=source.clock((x+y)/2);if(!clock.active)continue;
  const amplitude=constantGain??gain(clock);if(amplitude===0)continue;
  const from=source.unloopedSourceTime(x),to=source.unloopedSourceTime(y);if(from===to)continue;
  const peak=sourceIntervalPeaks(buffer,levels,from,to,mediaDuration,source.parametersAt((x+y)/2).loop,amplitude);
  low=Math.min(low,peak[0]);high=Math.max(high,peak[1]);
 }
 return [low,high];
}
/** Prepare the static playback clock once; navigation only queries cached
 * original peaks. Complex automation retains mappedAudioPeaks' exact path. */
export function createAudioWaveformReader(document:CompositionDocument,schema:CompositionSchema,id:string,waveform:AudioSourceWaveform,buffer:AudioBuffer,composition?:Composition<any>,mediaDuration=waveform.duration){
 const source=createAudioSourceClock(document,schema,id,composition),gain=createAudioGainReader(source.binding,source.value,createAudioFadeReader(document,schema)(id,source.mediaId));
 const range=compositionTimeRanges(document,schema).get(source.mediaId)!,params=source.parametersAt(0),amplitude=gain(source.clock(0));
 const map=(time:number)=>{const position=params.startFrom+(time+params.local)*params.playbackRate;return source.reference.kind==='video'?Math.max(0,position):position;};
 return (start:number,end:number,width:number):Float32Array=>{
  const count=Math.max(1,Math.ceil(width)),result=new Float32Array(count*2);if(end<=start||amplitude===0||params.holdAt!==undefined||params.playbackRate===0)return result;
  for(let pixel=0;pixel<count;pixel++){
   const a=Math.max(range.visibleStart,start+(end-start)*pixel/count),b=Math.min(range.visibleEnd,start+(end-start)*(pixel+1)/count);if(b<=a)continue;
   const from=map(beside(a,true)),to=map(beside(b,false));if(from===to)continue;
   const peak=sourceIntervalPeaks(buffer,waveform.levels,from,to,mediaDuration,params.loop,amplitude);
   result[pixel*2]=peak[0];result[pixel*2+1]=peak[1];
  }
  return result;
 };
}
/** Peaks follow playback's time map and clip gain, including fades and volume
 * automation. Source peak pyramids stay cached when only the gain changes. */
export async function mappedAudioPeaks(document:CompositionDocument,schema:CompositionSchema,id:string,resources:Pick<CompositionResources,'audio'|'prepare'>&Partial<Pick<CompositionResources,'mediaDuration'>>,start:number,end:number,width:number,composition?:Composition<any>,signal?:AbortSignal,options?:{feedback?:boolean}){
 signal?.throwIfAborted();const source=createAudioSourceClock(document,schema,id,composition);
 await resources.prepare([source.reference]);const buffer=await resources.audio(source.reference,source.stream);signal?.throwIfAborted();
 const mediaDuration=source.reference.kind==='video'?resources.mediaDuration?.(source.reference)??buffer.duration:buffer.duration;
 const levels=await pyramid(buffer,signal);signal?.throwIfAborted();const breaks=instanceTimeBreakpoints(document,schema,id),result=new Float32Array(Math.max(1,Math.ceil(width))*2),count=result.length/2;
 const instance=document.instances[id],gain=createAudioGainReader(source.binding,source.value,createAudioFadeReader(document,schema)(id,source.mediaId));
 const gainFields=[source.binding.volume,source.binding.fadeIn,source.binding.fadeOut,source.binding.muted].filter((field):field is string=>Boolean(field));
 const dynamicGain=gainFields.some(field=>instance.tracks[field]||isComputedParameter(instance,schema,field))||[source.binding.fadeIn,source.binding.fadeOut].some(field=>field&&Number(instance.values[field])>0);
 for(const [role,field] of Object.entries(source.mediaBinding)){if(role==='asset')continue;for(const key of source.mediaInstance.tracks[field]?.keyframes??[])for(const hit of projectTimeIntervals(document,schema,source.mediaId,key.time,key.time,false,true))breaks.push(hit.start,hit.end);}
 const dynamic=Object.entries(source.mediaBinding).some(([role,field])=>['startFrom','playbackRate','holdAt','hold','loop'].includes(role)&&(source.mediaInstance.tracks[field]||isComputedParameter(source.mediaInstance,schema,field)));
 if((dynamic||dynamicGain)&&!options?.feedback){
  // Arbitrary authored media parameters need sample-domain evaluation: a
  // sparse endpoint grid cannot detect an internal reversal or transient.
  const outputRate=48000,planes=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
  const first=Math.ceil(start*outputRate),last=Math.ceil(end*outputRate);
  let slice=performance.now();
  for(let frame=first;frame<last;frame++){
   if((frame-first)%256===0){signal?.throwIfAborted();if(performance.now()-slice>=4){await yieldWaveform();slice=performance.now();}}
   const time=frame/outputRate,clock=source.clock(time);if(!clock.active||isAudioSourceHeld(source.unloopedSourceTime,time,outputRate))continue;
   const amplitude=gain(clock);if(amplitude===0)continue;
   const position=source.sourceTime(time,mediaDuration)*buffer.sampleRate,index=Math.floor(position);if(index<0||index>=buffer.length)continue;
   const fraction=position-index,pixel=Math.min(count-1,Math.max(0,Math.floor((time-start)/(end-start)*count)));
   for(const samples of planes){const value=(samples[index]*(1-fraction)+(samples[index+1]??0)*fraction)*amplitude;result[pixel*2]=Math.min(result[pixel*2],value);result[pixel*2+1]=Math.max(result[pixel*2+1],value);}
  }
  return result;
 }
 const constantGain=dynamicGain?undefined:gain(source.clock(start));
 if(constantGain===0)return result;
 let slice=performance.now();
 for(let pixel=0;pixel<count;pixel++){
  if(pixel%128===0){signal?.throwIfAborted();if(performance.now()-slice>=4){await yieldWaveform(options?.feedback?'user-visible':'background');slice=performance.now();}}const a=start+(end-start)*pixel/count,b=start+(end-start)*(pixel+1)/count;
  // A provisional display follows edits at screen resolution while the exact
  // sample-domain cache is being built. It is never used for audible PCM or
  // retained as the completed waveform. Extra subdivisions show reversals.
  const points=[a,...breaks.filter(point=>point>a&&point<b),...(options?.feedback&&(dynamic||dynamicGain)?Array.from({length:7},(_,i)=>a+(b-a)*(i+1)/8):[]),b];
  points.sort((a,b)=>a-b);
  const peak=intervalPeaks({source,buffer,levels,mediaDuration,gain,constantGain},points);
  result[pixel*2]=peak[0];result[pixel*2+1]=peak[1];
 }
 return result;
}

export interface AudioWaveformLevel {size:number;peaks:Float32Array}
/** Sample-resolution data in project seconds, independent of the editor view.
 * Coarser levels accelerate display queries without discarding edge samples. */
export interface MappedAudioWaveform {start:number;end:number;levels:AudioWaveformLevel[]}
export async function audioWaveformLevels(peaks:Float32Array,start:number,end:number):Promise<MappedAudioWaveform> {
 const levels:AudioWaveformLevel[]=[{size:1,peaks}];
 if(peaks.length>32){
  const count=Math.ceil(peaks.length/2/16),bins=new Float32Array(count*2);let slice=performance.now();
  for(let i=0;i<peaks.length/2;i++){if(i%4096===0&&performance.now()-slice>=4){await yieldWaveform();slice=performance.now();}const bin=Math.floor(i/16)*2;bins[bin]=Math.min(bins[bin],peaks[i*2]);bins[bin+1]=Math.max(bins[bin+1],peaks[i*2+1]);}
  levels.push({size:16,peaks:bins});
  while(levels.at(-1)!.peaks.length>2){const previous=levels.at(-1)!,next=new Float32Array(Math.ceil(previous.peaks.length/4)*2);
   for(let i=0;i<next.length/2;i++){next[i*2]=Math.min(previous.peaks[i*4],previous.peaks[i*4+2]??0);next[i*2+1]=Math.max(previous.peaks[i*4+1],previous.peaks[i*4+3]??0);}
   levels.push({size:previous.size*2,peaks:next});
  }
 }
 return {start,end,levels};
}
/** Display-only aggregation of a completed waveform. Never reads original
 * audio, evaluates media clocks, or re-applies authored gain during scrolling. */
export function readAudioWaveform(waveform:MappedAudioWaveform,start:number,end:number,width:number):Float32Array {
 const output=new Float32Array(Math.max(1,Math.ceil(width))*2),count=output.length/2,base=waveform.levels[0],length=base.peaks.length/2;
 if(waveform.end<=waveform.start||end<=start)return output;
 const scale=length/(waveform.end-waveform.start);
 for(let pixel=0;pixel<count;pixel++){
  const a=start+(end-start)*pixel/count,b=start+(end-start)*(pixel+1)/count;
  if(b<=waveform.start||a>=waveform.end)continue;
  let from=Math.max(0,Math.floor((a-waveform.start)*scale)),to=Math.min(length,Math.ceil((b-waveform.start)*scale));
  let low=0,high=0;
  while(from<to){const level=waveform.levels.findLast(level=>from%level.size===0&&from+level.size<=to)!;
   const index=from/level.size*2;low=Math.min(low,level.peaks[index]);high=Math.max(high,level.peaks[index+1]);from+=level.size;
  }
  output[pixel*2]=low;output[pixel*2+1]=high;
 }
 return output;
}
